"use client";

import { ArrowDown, ArrowUp, Download, ExternalLink, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { adminCopy } from "@/app/admin/copy";
import { ImagePicker } from "@/components/admin/gamepass-editor";
import { LimitedImage } from "@/components/limited/limited-image";
import { Button } from "@/components/ui/button";
import { SelectMenu } from "@/components/ui/select-menu";
import { orderConfig } from "@/data/orders";
import { interpolate } from "@/i18n/format";
import {
  assetIdFromLimitedId,
  LIMITED_LIMITS,
  parseLimitedCatalog,
  parseRobloxAssetId,
  robloxCatalogUrl,
  LIMITED_TAGS,
  SMALL_TAGS,
  type LimitedTag,
  type LimitedCatalog,
  type LimitedError,
  type LimitedIssue,
} from "@/lib/limited-catalog";
import { cn } from "@/lib/utils";
import { uploadGamepassImageAction } from "@/server/admin/gamepass-actions";
import { lookupLimitedAction, saveLimitedCatalogAction } from "@/server/admin/limited-actions";
import type { LimitedOrderRef } from "@/server/limiteds";

const t = adminCopy.limiteds;
const g = adminCopy.gamepasses;
const control =
  "h-11 w-full min-w-0 rounded-xl border-2 bg-white px-3 text-base text-ink-900 outline-none placeholder:text-ink-300 focus:border-brand-500 disabled:bg-brand-50/60 sm:text-sm";
const iconButton =
  "grid size-11 shrink-0 place-items-center rounded-xl text-ink-500 transition-colors enabled:hover:bg-brand-50 enabled:hover:text-ink-900 disabled:opacity-30";
const quietButton =
  "inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors enabled:hover:bg-brand-50 enabled:hover:text-ink-900 active:scale-[0.97] disabled:opacity-50";

/** Order links shown per item; the rest is a number. */
const SHOWN_ORDERS = 3;

type ListKey = "items" | "small";

/** One row of either list. `robux` = the item's value, or the small limited's RAP. */
interface Row {
  key: string;
  /** Items only; empty = gets a new one on save. */
  id: string;
  /** Link or ID as typed. */
  asset: string;
  name: string;
  robux: string;
  price: string;
  /** Copies left to sell, as typed. */
  stock: string;
  /** Copies orders had when the row was loaded: saved stock = left + taken, so an order made meanwhile still counts. */
  taken: number;
  image: string;
  tag: string;
  soldOut: boolean;
}

type Drafts = Record<ListKey, Row[]>;
type Note = { tone: "ok" | "warn" | "error"; text: string };

let nextKey = 0;
const newKey = () => `k${++nextKey}`;
const emptyRow = (): Row => ({
  key: newKey(),
  id: "",
  asset: "",
  name: "",
  robux: "",
  price: "",
  stock: "1",
  taken: 0,
  image: "",
  tag: "",
  soldOut: false,
});

// Keys from saved ids, so the server and the browser render the same DOM ids.
type ItemOrders = Record<string, LimitedOrderRef[]>;

const toDrafts = (catalog: LimitedCatalog, orders: ItemOrders): Drafts => ({
  items: catalog.items.map((item) => ({
    key: item.id,
    id: item.id,
    asset: String(item.assetId),
    name: item.name,
    robux: String(item.robux),
    price: String(item.price),
    stock: String(Math.max(0, item.stock - (orders[item.id]?.length ?? 0))),
    taken: orders[item.id]?.length ?? 0,
    image: item.image ?? "",
    tag: item.tag ?? "",
    soldOut: item.soldOut ?? false,
  })),
  small: catalog.small.map((item) => ({
    key: `small-${item.assetId}`,
    id: "",
    asset: String(item.assetId),
    name: item.name,
    robux: String(item.rap),
    price: "",
    stock: "",
    taken: 0,
    image: item.image ?? "",
    tag: item.tag ?? "",
    soldOut: false,
  })),
});

/** Another Roblox item typed in the row becomes a new product: the old orders are not about it. */
const takenOf = (row: Row) => (assetIdFromLimitedId(row.id) === parseRobloxAssetId(row.asset) ? row.taken : 0);

const toPayload = ({ items, small }: Drafts) => ({
  items: items.map((row) => ({
    id: row.id,
    assetId: row.asset,
    name: row.name,
    robux: row.robux,
    price: row.price,
    stock: row.stock === "" ? "" : Number(row.stock) + takenOf(row),
    image: row.image,
    tag: row.tag,
    soldOut: row.soldOut,
  })),
  small: small.map((row) => ({
    assetId: row.asset,
    name: row.name,
    rap: row.robux,
    image: row.image,
    tag: row.tag,
  })),
});

const digits = (value: string) => value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 10);

/** /admin/limited: items for sale and small limiteds (what buyers give back), saved together. */
export function LimitedEditor({
  catalog,
  orders,
  updatedAt,
  owner,
}: {
  catalog: LimitedCatalog;
  /** The orders that have copies of an item, by item id. */
  orders: ItemOrders;
  updatedAt: string | null;
  owner: boolean;
}) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [initial, setInitial] = useState(() => toDrafts(catalog, orders));
  const [drafts, setDrafts] = useState(initial);
  const [base, setBase] = useState(updatedAt);
  const [issues, setIssues] = useState<LimitedIssue[] | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  /** Rows with a Roblox lookup or an upload running ("row key"), and what came of it, shown in the row. */
  const [busy, setBusy] = useState<{ key: string; kind: "lookup" | "image" } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [notes, setNotes] = useState<Record<string, Note>>({});

  const locked = busy !== null || refreshing;
  const dirty = JSON.stringify(toPayload(drafts)) !== JSON.stringify(toPayload(initial));
  // After a failed save, errors follow the edits (fixed fields clear at once).
  const live = issues
    ? (() => {
        const parsed = parseLimitedCatalog(toPayload(drafts));
        return parsed.ok ? [] : parsed.issues;
      })()
    : [];

  const setRows = (list: ListKey, change: (rows: Row[]) => Row[]) =>
    setDrafts((current) => ({ ...current, [list]: change(current[list]) }));
  const edit = (list: ListKey, key: string, patch: Partial<Row>) =>
    setRows(list, (rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const note = (key: string, value: Note | null) =>
    setNotes((current) => {
      const next = { ...current };
      if (value) next[key] = value;
      else delete next[key];
      return next;
    });
  const move = (list: ListKey, index: number, by: -1 | 1) =>
    setRows(list, (rows) => {
      const next = [...rows];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });

  const add = (list: ListKey) => {
    const row = emptyRow();
    setRows(list, (rows) => [...rows, row]);
    setMessage(null);
    requestAnimationFrame(() => document.getElementById(`limited-link-${row.key}`)?.focus());
  };

  /** Name, RAP and picture from Roblox. Anything Roblox doesn't know stays as typed. */
  const lookup = async (list: ListKey, key: string, asset: string) => {
    note(key, null);
    if (parseRobloxAssetId(asset) === null) {
      note(key, { tone: "error", text: t.lookup.badLink });
      return;
    }
    setBusy({ key, kind: "lookup" });
    const result = await lookupLimitedAction(asset, true).catch(() => null);
    setBusy(null);
    if (!result?.ok) {
      note(key, { tone: "error", text: result ? t.lookup[result.error] : t.lookup.unavailable });
      return;
    }
    const { item, image } = result;
    edit(list, key, {
      asset: String(item.assetId),
      name: item.name.slice(0, LIMITED_LIMITS.name),
      ...(item.rap ? { robux: String(item.rap) } : {}),
      ...(image ? { image } : {}),
    });
    note(
      key,
      !item.limited
        ? { tone: "warn", text: t.lookup.notLimited }
        : !item.tradable
          ? { tone: "warn", text: t.lookup.notTradable }
          : !item.rap || !image
            ? { tone: "warn", text: t.lookup.partial }
            : { tone: "ok", text: t.lookup.filled },
    );
  };

  /** Today's RAP for every small limited (names and pictures stay). */
  const refreshRap = async () => {
    setRefreshing(true);
    setMessage(null);
    let failed = 0;
    for (const row of drafts.small) {
      const result = await lookupLimitedAction(row.asset, false).catch(() => null);
      if (result?.ok && result.item.rap) edit("small", row.key, { robux: String(result.item.rap) });
      else failed++;
      if (result?.ok && !result.item.tradable) note(row.key, { tone: "warn", text: t.lookup.notTradable });
    }
    setRefreshing(false);
    setMessage(
      failed > 0
        ? { tone: "error", text: interpolate(t.rapFailed, { count: failed }) }
        : { tone: "ok", text: t.rapUpdated },
    );
  };

  const upload = async (list: ListKey, key: string, file: File | undefined) => {
    if (!file) return;
    note(key, null);
    if (file.size > orderConfig.proofMaxBytes || !(orderConfig.proofTypes as readonly string[]).includes(file.type)) {
      note(key, { tone: "error", text: g.badImage });
      return;
    }
    setBusy({ key, kind: "image" });
    const formData = new FormData();
    formData.set("image", file);
    const result = await uploadGamepassImageAction(formData).catch(() => null);
    setBusy(null);
    if (result?.ok) edit(list, key, { image: result.file });
    else note(key, { tone: "error", text: result ? g[result.error] : g.unavailable });
  };

  const save = () => {
    setMessage(null);
    const parsed = parseLimitedCatalog(toPayload(drafts));
    if (!parsed.ok) {
      flushSync(() => {
        setIssues(parsed.issues);
        setMessage({ tone: "error", text: g.invalid });
      });
      const first = rootRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    startTransition(async () => {
      const result = await saveLimitedCatalogAction(parsed.catalog, base).catch(() => null);
      if (!result || !result.ok) {
        if (result?.issues) setIssues(result.issues);
        setMessage({ tone: "error", text: result ? g[result.error] : g.unavailable });
        return;
      }
      const saved = toDrafts(result.catalog, result.orders);
      setInitial(saved);
      setDrafts(saved);
      setIssues(null);
      setNotes({});
      setBase(result.updatedAt);
      setMessage({ tone: "ok", text: g.saved });
      router.refresh();
    });
  };

  const discard = () => {
    setDrafts(initial);
    setIssues(null);
    setMessage(null);
    setNotes({});
  };

  const renderList = (list: ListKey) => {
    const rows = drafts[list];
    const forSale = list === "items";
    const tags: readonly string[] = forSale ? LIMITED_TAGS : SMALL_TAGS;
    return (
      <>
        <ol className="grid gap-3">
          {rows.map((row, index) => {
            const label = row.name || (forSale ? t.newItem : t.newSmall);
            const error = (...codes: LimitedError[]) =>
              live.find((issue) => issue.list === list && issue.index === index && codes.includes(issue.error))?.error;
            const taken = forSale && takenOf(row) > 0 ? (orders[row.id] ?? []) : [];
            const off = row.soldOut || Number(row.stock) === 0;
            const rowNote = notes[row.key];
            const assetId = parseRobloxAssetId(row.asset);
            return (
              <li
                key={row.key}
                aria-label={label}
                className="rounded-[1.75rem] border border-brand-100 bg-white p-4 sm:p-5"
              >
                <div className="flex items-start gap-3">
                  <LimitedImage image={row.image || undefined} className="size-16 sm:size-20" />
                  <div className="min-w-0 flex-1">
                    <p className="font-bold break-words text-ink-900">{label}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      {forSale ? (
                        <span
                          className={cn(
                            "inline-flex min-h-6 items-center rounded-full px-2.5 font-semibold",
                            off ? "bg-blush-100 text-blush-800" : "bg-brand-100 text-brand-800",
                          )}
                        >
                          {off ? t.off : t.available}
                        </span>
                      ) : null}
                      {taken.slice(0, SHOWN_ORDERS).map((order) => (
                        <Link
                          key={order.orderId}
                          href={`/admin/orders/${order.orderId}`}
                          className={cn(
                            "inline-flex min-h-6 items-center rounded-full px-2.5 font-semibold underline-offset-2 hover:underline",
                            order.state === "held" ? "bg-blush-100 text-blush-800" : "bg-coal text-snow",
                          )}
                        >
                          {interpolate(order.state === "held" ? t.held : t.sold, { id: order.orderId })}
                        </Link>
                      ))}
                      {taken.length > SHOWN_ORDERS ? (
                        <span className="text-ink-500">
                          {interpolate(t.moreOrders, { count: taken.length - SHOWN_ORDERS })}
                        </span>
                      ) : null}
                      {assetId ? (
                        <a
                          href={robloxCatalogUrl(assetId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-6 items-center gap-1 font-semibold text-brand-700 hover:underline"
                        >
                          {t.openRoblox}
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                  </div>
                  {owner ? (
                    <div className="-mt-1 -mr-1 flex shrink-0 max-sm:flex-wrap max-sm:justify-end">
                      <button
                        type="button"
                        className={iconButton}
                        aria-label={interpolate(g.moveUp, { name: label })}
                        disabled={index === 0}
                        onClick={() => move(list, index, -1)}
                      >
                        <ArrowUp className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={iconButton}
                        aria-label={interpolate(g.moveDown, { name: label })}
                        disabled={index === rows.length - 1}
                        onClick={() => move(list, index, 1)}
                      >
                        <ArrowDown className="size-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className={cn(iconButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-700")}
                        aria-label={interpolate(g.remove, { name: label })}
                        onClick={() => {
                          if (!row.name || window.confirm(interpolate(t.confirmRemove, { name: label }))) {
                            setRows(list, (all) => all.filter((entry) => entry.key !== row.key));
                          }
                        }}
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>

                <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-12">
                  <div className={cn("col-span-2", forSale ? "lg:col-span-7" : "lg:col-span-6")}>
                    <Field id={`limited-link-${row.key}`} label={t.fields.link} error={error("asset", "duplicate")}>
                      {(props) => (
                        <span className="flex gap-2">
                          <input
                            {...props}
                            value={row.asset}
                            maxLength={300}
                            autoComplete="off"
                            spellCheck={false}
                            placeholder="https://www.roblox.com/catalog/…"
                            onChange={(event) => edit(list, row.key, { asset: event.target.value })}
                            onPaste={(event) => {
                              // A pasted link fills the row by itself.
                              const pasted = event.clipboardData.getData("text").trim();
                              if (parseRobloxAssetId(pasted) === null || locked) return;
                              event.preventDefault();
                              edit(list, row.key, { asset: pasted });
                              void lookup(list, row.key, pasted);
                            }}
                            className={cn(control, props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
                          />
                          {owner ? (
                            <button
                              type="button"
                              disabled={locked || !row.asset}
                              onClick={() => void lookup(list, row.key, row.asset)}
                              aria-label={interpolate(t.lookup.buttonLabel, { name: label })}
                              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-xl bg-brand-100 px-3 text-sm font-semibold text-brand-800 transition-colors active:scale-[0.97] enabled:hover:bg-brand-200 disabled:opacity-50"
                            >
                              {busy?.key === row.key && busy.kind === "lookup" ? (
                                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                              ) : (
                                <Download className="size-4" aria-hidden="true" />
                              )}
                              {t.lookup.button}
                            </button>
                          ) : null}
                        </span>
                      )}
                    </Field>
                  </div>
                  <div className={cn("col-span-2", forSale ? "lg:col-span-5" : "lg:col-span-6")}>
                    <Field label={t.fields.name} error={error("name")}>
                      {(props) => (
                        <input
                          {...props}
                          value={row.name}
                          maxLength={LIMITED_LIMITS.name}
                          onChange={(event) => edit(list, row.key, { name: event.target.value })}
                          className={cn(control, props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
                        />
                      )}
                    </Field>
                  </div>
                  <div className="lg:col-span-3">
                    <NumberField
                      label={forSale ? t.fields.robux : t.fields.rap}
                      value={row.robux}
                      error={error("robux")}
                      onChange={(robux) => edit(list, row.key, { robux })}
                    />
                  </div>
                  {forSale ? (
                    <div className="lg:col-span-3">
                      <NumberField
                        label={g.fields.price}
                        value={row.price}
                        error={error("price")}
                        onChange={(price) => edit(list, row.key, { price })}
                      />
                    </div>
                  ) : null}
                  {forSale ? (
                    <div className="lg:col-span-2">
                      <Field label={t.fields.stock} error={error("stock")}>
                        {(props) => (
                          <input
                            {...props}
                            type="text"
                            inputMode="numeric"
                            value={row.stock}
                            onChange={(event) =>
                              edit(list, row.key, {
                                stock: event.target.value
                                  .replace(/\D/g, "")
                                  .replace(/^0+(?=\d)/, "")
                                  .slice(0, String(LIMITED_LIMITS.left).length),
                              })
                            }
                            className={cn(
                              control,
                              "tabular-nums",
                              props["aria-invalid"] ? "border-blush-500" : "border-brand-100",
                            )}
                          />
                        )}
                      </Field>
                    </div>
                  ) : null}
                  <div className={forSale ? "lg:col-span-2" : "lg:col-span-3"}>
                    <Field label={g.fields.tag}>
                      {(props) => (
                        <SelectMenu
                          id={props.id}
                          labelId={`${props.id}-label`}
                          value={row.tag}
                          options={[
                            { value: "", label: g.fields.noTag },
                            ...tags.map((tag) => ({
                              value: tag,
                              label: forSale
                                ? { ...g.tags, ...t.tags }[tag as LimitedTag]
                                : t.smallTags[tag as keyof typeof t.smallTags],
                            })),
                          ]}
                          onChange={(tag) => edit(list, row.key, { tag })}
                        />
                      )}
                    </Field>
                  </div>
                  {forSale ? (
                    <div className="flex items-end lg:col-span-2">
                      <label className="flex h-11 cursor-pointer items-center gap-2.5 text-sm font-medium text-ink-900">
                        <input
                          type="checkbox"
                          checked={row.soldOut}
                          onChange={(event) => edit(list, row.key, { soldOut: event.target.checked })}
                          className="size-5 accent-brand-500"
                        />
                        {t.fields.soldOut}
                      </label>
                    </div>
                  ) : null}
                </div>

                {owner ? (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <ImagePicker
                      label={row.image ? g.fields.imageReplace : g.fields.imageUpload}
                      busy={busy?.key === row.key && busy.kind === "image"}
                      disabled={locked}
                      onPick={(file) => void upload(list, row.key, file)}
                    />
                    {row.image ? (
                      <button type="button" onClick={() => edit(list, row.key, { image: "" })} className={quietButton}>
                        <X className="size-4" aria-hidden="true" />
                        {g.fields.imageRemove}
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <p
                  role="status"
                  className={cn(
                    "text-sm",
                    rowNote && "mt-3",
                    rowNote?.tone === "ok" ? "text-brand-700" : "font-medium text-blush-700",
                  )}
                >
                  {rowNote?.text}
                </p>
              </li>
            );
          })}
        </ol>
        {live.some((issue) => issue.list === list && issue.index === -1) ? (
          <p role="alert" className="mt-2 text-sm font-medium text-blush-700">
            {t.errors.tooMany}
          </p>
        ) : null}
        {owner && rows.length < LIMITED_LIMITS[list] ? (
          <button
            type="button"
            onClick={() => add(list)}
            className="mt-3 flex h-14 w-full items-center justify-center gap-2 rounded-[1.75rem] border-2 border-dashed border-brand-200 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
          >
            <Plus className="size-4" aria-hidden="true" />
            {forSale ? t.addItem : t.addSmall}
          </button>
        ) : null}
      </>
    );
  };

  return (
    <div ref={rootRef} className="mt-6">
      <fieldset disabled={!owner || pending} className="grid min-w-0 gap-10">
        <legend className="sr-only">{t.title}</legend>
        <section aria-labelledby="limited-items-title">
          <h2 id="limited-items-title" className="text-lg font-bold text-ink-900">
            {t.itemsTitle}
          </h2>
          <p className="mt-1 mb-4 max-w-2xl text-sm text-ink-500">{t.itemsText}</p>
          {drafts.items.length === 0 ? <p className="mb-3 text-sm text-ink-700">{t.itemsEmpty}</p> : null}
          {renderList("items")}
        </section>
        <section aria-labelledby="limited-small-title">
          <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="limited-small-title" className="text-lg font-bold text-ink-900">
                {t.smallTitle}
              </h2>
              <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.smallText}</p>
            </div>
            {owner && drafts.small.length > 0 ? (
              <Button variant="outline" onClick={() => void refreshRap()} disabled={locked || pending}>
                <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden="true" />
                {refreshing ? t.rapUpdating : t.rapUpdate}
              </Button>
            ) : null}
          </div>
          {renderList("small")}
        </section>
      </fieldset>

      {owner && (dirty || message) ? (
        <div className="sticky bottom-3 z-20 mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-brand-200 bg-white/95 p-3 shadow-lg backdrop-blur sm:p-4">
          <p
            role="status"
            className={cn(
              "min-w-0 flex-1 text-sm",
              message?.tone === "error" ? "font-medium text-blush-700" : message ? "text-brand-700" : "text-ink-700",
            )}
          >
            {message && !(message.text === g.saved && dirty) ? message.text : g.unsaved}
          </p>
          {dirty ? (
            <div className="flex gap-2 max-sm:w-full">
              <Button variant="outline" onClick={discard} disabled={pending || locked} className="max-sm:flex-1">
                {g.discard}
              </Button>
              <Button onClick={save} disabled={pending || locked} className="max-sm:flex-1">
                {pending ? g.saving : g.save}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Field({
  id: givenId,
  label,
  error,
  children,
}: {
  id?: string;
  label: string;
  error?: LimitedError;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode;
}) {
  const ownId = useId();
  const id = givenId ?? ownId;
  return (
    <div className="min-w-0">
      <label id={`${id}-label`} htmlFor={id} className="mb-1.5 block text-xs font-medium text-ink-700">
        {label}
      </label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": error ? `${id}-msg` : undefined })}
      {error ? (
        <p id={`${id}-msg`} className="mt-1 text-xs font-medium text-blush-700">
          {t.errors[error]}
        </p>
      ) : null}
    </div>
  );
}

function NumberField({
  label,
  value,
  error,
  onChange,
}: {
  label: string;
  value: string;
  error?: LimitedError;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} error={error}>
      {(props) => (
        <input
          {...props}
          type="text"
          inputMode="numeric"
          value={value ? Number(value).toLocaleString("id-ID") : ""}
          onChange={(event) => onChange(digits(event.target.value))}
          className={cn(control, "tabular-nums", props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
        />
      )}
    </Field>
  );
}
