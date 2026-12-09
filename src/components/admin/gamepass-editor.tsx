"use client";

import { ArrowDown, ArrowUp, ChevronDown, ImageUp, Loader2, Plus, Star, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { adminCopy } from "@/app/admin/copy";
import { Button } from "@/components/ui/button";
import { ProductArt, ProductIcon } from "@/components/ui/product-art";
import type { GamepassGame } from "@/data/gamepasses";
import { orderConfig } from "@/data/orders";
import { interpolate } from "@/i18n/format";
import {
  GAMEPASS_LIMITS,
  gamepassImageUrl,
  parseGamepassCatalog,
  PRODUCT_ICONS,
  PRODUCT_TAGS,
  slugify,
  type CatalogError,
  type CatalogIssue,
} from "@/lib/gamepass-catalog";
import { cn } from "@/lib/utils";
import { saveGamepassCatalogAction, uploadGamepassImageAction } from "@/server/admin/gamepass-actions";
import type { ProductIcon as IconName, ProductTag } from "@/types";

const t = adminCopy.gamepasses;
const control =
  "h-11 w-full min-w-0 rounded-xl border-2 bg-white px-3 text-base text-ink-900 outline-none placeholder:text-ink-300 focus:border-brand-500 disabled:bg-brand-50/60 sm:text-sm";
const iconButton =
  "grid size-10 shrink-0 place-items-center rounded-xl text-ink-500 transition-colors enabled:hover:bg-brand-50 enabled:hover:text-ink-900 disabled:opacity-30";

interface PassDraft {
  key: string;
  id: string;
  name: string;
  robux: string;
  price: string;
  originalPrice: string;
  popular: boolean;
  /** Uploaded picture (file name), "" = none. */
  image: string;
}

interface GameDraft {
  key: string;
  /** Not saved yet: the page address can still change. */
  isNew: boolean;
  slug: string;
  /** The owner typed the address themself (stop following the name). */
  slugEdited: boolean;
  name: string;
  descriptionId: string;
  descriptionEn: string;
  icon: IconName;
  /** Uploaded picture (file name), "" = use the icon. */
  image: string;
  from: string;
  to: string;
  tag: ProductTag | "";
  passes: PassDraft[];
}

let nextKey = 0;
const newKey = () => `k${++nextKey}`;

// Saved games/passes get keys from their slug / id, so the server and browser render the same DOM ids.
const toDraft = (game: GamepassGame): GameDraft => ({
  key: `g-${game.slug}`,
  isNew: false,
  slug: game.slug,
  slugEdited: true,
  name: game.name,
  descriptionId: game.description.id,
  descriptionEn: game.description.en === game.description.id ? "" : game.description.en,
  icon: game.icon,
  image: game.image ?? "",
  from: game.accent[0],
  to: game.accent[1],
  tag: game.tag ?? "",
  passes: game.passes.map((pass) => ({
    key: `p-${pass.id}`,
    id: pass.id,
    name: pass.name,
    robux: String(pass.robux),
    price: String(pass.price),
    originalPrice: pass.originalPrice ? String(pass.originalPrice) : "",
    popular: Boolean(pass.popular),
    image: pass.image ?? "",
  })),
});

const newPass = (): PassDraft => ({
  key: newKey(),
  id: "",
  name: "",
  robux: "",
  price: "",
  originalPrice: "",
  popular: false,
  image: "",
});

const toPayload = (drafts: GameDraft[]) =>
  drafts.map((game) => ({
    slug: game.slug,
    name: game.name,
    icon: game.icon,
    image: game.image || undefined,
    accent: [game.from, game.to],
    tag: game.tag || undefined,
    description: { id: game.descriptionId, en: game.descriptionEn },
    passes: game.passes.map((pass) => ({
      id: pass.id,
      name: pass.name,
      robux: pass.robux,
      price: pass.price,
      originalPrice: pass.originalPrice || undefined,
      popular: pass.popular,
      image: pass.image || undefined,
    })),
  }));

const digits = (value: string) => value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 9);

/** /admin/gamepasses: every gamepass game and its passes, saved together. */
export function GamepassEditor({
  games,
  updatedAt,
  owner,
}: {
  games: readonly GamepassGame[];
  updatedAt: string | null;
  owner: boolean;
}) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [initial, setInitial] = useState(() => games.map(toDraft));
  const [drafts, setDrafts] = useState(initial);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [base, setBase] = useState(updatedAt);
  const [issues, setIssues] = useState<CatalogIssue[] | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  /** Game whose picture is uploading, and an upload problem shown under that game's picture. */
  const [uploading, setUploading] = useState<string | null>(null);
  const [imageError, setImageError] = useState<{ key: string; text: string } | null>(null);

  const dirty = JSON.stringify(toPayload(drafts)) !== JSON.stringify(toPayload(initial));
  // After a failed save, errors follow the edits (fixed fields clear at once).
  const live = issues
    ? (() => {
        const parsed = parseGamepassCatalog(toPayload(drafts));
        return parsed.ok ? [] : parsed.issues;
      })()
    : [];
  const issueOf = (game: number, errors: CatalogError[], pass?: number) =>
    live.find((issue) => issue.game === game && issue.pass === pass && errors.includes(issue.error))?.error;

  const editGame = (key: string, patch: Partial<GameDraft>) =>
    setDrafts((list) => list.map((game) => (game.key === key ? { ...game, ...patch } : game)));
  const editPass = (gameKey: string, passKey: string, patch: Partial<PassDraft>) =>
    setDrafts((list) =>
      list.map((game) =>
        game.key === gameKey
          ? { ...game, passes: game.passes.map((pass) => (pass.key === passKey ? { ...pass, ...patch } : pass)) }
          : game,
      ),
    );
  const move = <T,>(list: T[], index: number, by: -1 | 1) => {
    const next = [...list];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    return next;
  };
  const toggle = (key: string, value?: boolean) =>
    setOpen((current) => {
      const next = new Set(current);
      if (value ?? !next.has(key)) next.add(key);
      else next.delete(key);
      return next;
    });

  const addGame = () => {
    const game: GameDraft = {
      key: newKey(),
      isNew: true,
      slug: "",
      slugEdited: false,
      name: "",
      descriptionId: "",
      descriptionEn: "",
      icon: "sparkles",
      image: "",
      from: "#d9f6a6",
      to: "#86c92b",
      tag: "",
      passes: [newPass()],
    };
    setDrafts((list) => [...list, game]);
    toggle(game.key, true);
    setMessage(null);
    requestAnimationFrame(() =>
      document.getElementById(`game-${game.key}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  /** `key`: the game or pass the picture is for (busy state + error placement); `apply` stores the file name. */
  const uploadImage = async (key: string, file: File | undefined, apply: (image: string) => void) => {
    if (!file) return;
    setImageError(null);
    if (file.size > IMAGE_MAX_BYTES || !(orderConfig.proofTypes as readonly string[]).includes(file.type)) {
      setImageError({ key, text: t.badImage });
      return;
    }
    setUploading(key);
    const formData = new FormData();
    formData.set("image", file);
    const result = await uploadGamepassImageAction(formData).catch(() => null);
    setUploading(null);
    if (!result?.ok) {
      setImageError({ key, text: result ? t[result.error] : t.unavailable });
      return;
    }
    apply(result.file);
  };

  const save = () => {
    setMessage(null);
    const parsed = parseGamepassCatalog(toPayload(drafts));
    if (!parsed.ok) {
      flushSync(() => {
        setIssues(parsed.issues);
        for (const issue of parsed.issues) if (drafts[issue.game]) toggle(drafts[issue.game].key, true);
        setMessage({ tone: "error", text: t.invalid });
      });
      const first = rootRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    startTransition(async () => {
      const result = await saveGamepassCatalogAction(parsed.games, base).catch(() => null);
      if (!result || !result.ok) {
        if (result?.issues) setIssues(result.issues);
        setMessage({ tone: "error", text: result ? t[result.error] : t.unavailable });
        return;
      }
      // What was saved is the new starting point (new games keep their address from now on).
      const saved = parsed.games.map(toDraft);
      setInitial(saved);
      setDrafts(saved);
      setOpen(new Set());
      setIssues(null);
      setBase(result.updatedAt);
      setMessage({ tone: "ok", text: t.saved });
      router.refresh();
    });
  };

  const discard = () => {
    setDrafts(initial);
    setIssues(null);
    setMessage(null);
  };

  return (
    <div ref={rootRef} className="mt-6">
      <fieldset disabled={!owner || pending} className="grid min-w-0 gap-3">
        <legend className="sr-only">{t.title}</legend>
        {drafts.map((game, gi) => {
          const expanded = open.has(game.key);
          const label = game.name || t.newGame;
          const gameError = issueOf(gi, [
            "gameName",
            "slug",
            "slugTaken",
            "description",
            "color",
            "noPasses",
            "tooMany",
          ]);
          return (
            <section
              key={game.key}
              id={`game-${game.key}`}
              aria-label={label}
              className={cn(
                "scroll-mt-24 rounded-[1.75rem] border bg-white",
                gameError || live.some((issue) => issue.game === gi) ? "border-blush-400" : "border-brand-100",
              )}
            >
              <div className="flex items-center gap-2 p-3 sm:gap-3 sm:p-4">
                <button
                  type="button"
                  onClick={() => toggle(game.key)}
                  aria-expanded={expanded}
                  aria-controls={`game-body-${game.key}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none"
                >
                  <ProductArt
                    icon={game.icon}
                    image={game.image ? gamepassImageUrl(game.image) : undefined}
                    accent={[game.from, game.to]}
                    className="grid size-12 shrink-0 place-items-center rounded-xl"
                    iconClassName="relative size-6 text-snow drop-shadow"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold text-ink-900">{label}</span>
                    <span className="block truncate text-xs text-ink-500">
                      {interpolate(t.passesCount, { count: game.passes.length })}
                      {game.slug ? ` · /gamepass/${game.slug}` : ""}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn("size-5 shrink-0 text-ink-500 transition-transform", expanded && "rotate-180")}
                    aria-hidden="true"
                  />
                </button>
                {owner ? (
                  <div className="flex shrink-0 items-center">
                    <button
                      type="button"
                      className={cn(iconButton, "max-sm:hidden")}
                      aria-label={interpolate(t.moveUp, { name: label })}
                      disabled={gi === 0}
                      onClick={() => setDrafts((list) => move(list, gi, -1))}
                    >
                      <ArrowUp className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={cn(iconButton, "max-sm:hidden")}
                      aria-label={interpolate(t.moveDown, { name: label })}
                      disabled={gi === drafts.length - 1}
                      onClick={() => setDrafts((list) => move(list, gi, 1))}
                    >
                      <ArrowDown className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={cn(iconButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-700")}
                      aria-label={interpolate(t.remove, { name: label })}
                      onClick={() => {
                        if (game.isNew || window.confirm(interpolate(t.confirmRemove, { name: label }))) {
                          setDrafts((list) => list.filter((item) => item.key !== game.key));
                        }
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </div>

              {expanded ? (
                <div id={`game-body-${game.key}`} className="grid gap-4 border-t border-brand-100 p-4 sm:p-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={t.fields.name} error={issueOf(gi, ["gameName"])}>
                      {(props) => (
                        <input
                          {...props}
                          value={game.name}
                          maxLength={GAMEPASS_LIMITS.name}
                          onChange={(e) =>
                            editGame(game.key, {
                              name: e.target.value,
                              ...(game.isNew && !game.slugEdited ? { slug: slugify(e.target.value) } : {}),
                            })
                          }
                          className={cn(control, props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
                        />
                      )}
                    </Field>
                    <Field
                      label={t.fields.slug}
                      error={issueOf(gi, ["slug", "slugTaken"])}
                      hint={
                        game.isNew ? interpolate(t.fields.slugHint, { slug: game.slug || "…" }) : t.fields.slugLocked
                      }
                    >
                      {(props) => (
                        <input
                          {...props}
                          value={game.slug}
                          readOnly={!game.isNew}
                          maxLength={GAMEPASS_LIMITS.slug}
                          autoCapitalize="off"
                          spellCheck={false}
                          onChange={(e) =>
                            editGame(game.key, {
                              slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""),
                              slugEdited: true,
                            })
                          }
                          className={cn(
                            control,
                            "font-mono",
                            !game.isNew && "bg-brand-50/60 text-ink-500",
                            props["aria-invalid"] ? "border-blush-500" : "border-brand-100",
                          )}
                        />
                      )}
                    </Field>
                    <Field label={t.fields.descriptionId} error={issueOf(gi, ["description"])}>
                      {(props) => (
                        <textarea
                          {...props}
                          rows={2}
                          value={game.descriptionId}
                          maxLength={GAMEPASS_LIMITS.description}
                          onChange={(e) => editGame(game.key, { descriptionId: e.target.value })}
                          className={cn(
                            control,
                            "h-auto py-2.5",
                            props["aria-invalid"] ? "border-blush-500" : "border-brand-100",
                          )}
                        />
                      )}
                    </Field>
                    <Field label={t.fields.descriptionEn} hint={t.fields.descriptionEnHint}>
                      {(props) => (
                        <textarea
                          {...props}
                          rows={2}
                          value={game.descriptionEn}
                          maxLength={GAMEPASS_LIMITS.description}
                          onChange={(e) => editGame(game.key, { descriptionEn: e.target.value })}
                          className={cn(control, "h-auto border-brand-100 py-2.5")}
                        />
                      )}
                    </Field>
                  </div>

                  <div>
                    <p className="mb-1.5 text-sm font-medium text-ink-700">{t.fields.image}</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <ProductArt
                        icon={game.icon}
                        image={game.image ? gamepassImageUrl(game.image) : undefined}
                        accent={[game.from, game.to]}
                        className="grid size-20 shrink-0 place-items-center rounded-2xl border border-brand-100"
                        iconClassName="relative size-9 text-snow drop-shadow"
                      />
                      <div className="flex flex-wrap gap-2">
                        <ImagePicker
                          label={game.image ? t.fields.imageReplace : t.fields.imageUpload}
                          busy={uploading === game.key}
                          disabled={uploading !== null}
                          onPick={(file) => void uploadImage(game.key, file, (image) => editGame(game.key, { image }))}
                        />
                        {game.image ? (
                          <button
                            type="button"
                            onClick={() => editGame(game.key, { image: "" })}
                            className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors hover:bg-blush-50 hover:text-blush-800 active:scale-[0.97]"
                          >
                            <X className="size-4" aria-hidden="true" />
                            {t.fields.imageRemove}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {imageError?.key === game.key ? (
                      <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                        {imageError.text}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-xs text-ink-500">{t.fields.imageHint}</p>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                    <fieldset className="min-w-0">
                      <legend className="mb-1.5 text-sm font-medium text-ink-700">{t.fields.icon}</legend>
                      <div className="flex flex-wrap gap-1.5">
                        {PRODUCT_ICONS.map((icon) => (
                          <label
                            key={icon}
                            title={t.icons[icon]}
                            className={cn(
                              "grid size-11 cursor-pointer place-items-center rounded-xl border-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-brand-400",
                              game.icon === icon
                                ? "border-brand-500 bg-brand-50 text-ink-900"
                                : "border-brand-100 text-ink-500 hover:border-brand-300",
                            )}
                          >
                            <input
                              type="radio"
                              name={`icon-${game.key}`}
                              value={icon}
                              checked={game.icon === icon}
                              onChange={() => editGame(game.key, { icon })}
                              className="sr-only"
                            />
                            <span className="sr-only">{t.icons[icon]}</span>
                            <ProductIcon name={icon} className="size-5" />
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <div className="flex gap-3">
                      <ColorField
                        label={t.fields.colorFrom}
                        value={game.from}
                        onChange={(from) => editGame(game.key, { from })}
                      />
                      <ColorField
                        label={t.fields.colorTo}
                        value={game.to}
                        onChange={(to) => editGame(game.key, { to })}
                      />
                    </div>
                    <Field label={t.fields.tag}>
                      {(props) => (
                        <select
                          {...props}
                          value={game.tag}
                          onChange={(e) => editGame(game.key, { tag: e.target.value as ProductTag | "" })}
                          className={cn(control, "border-brand-100 sm:w-40")}
                        >
                          <option value="">{t.fields.noTag}</option>
                          {PRODUCT_TAGS.map((tag) => (
                            <option key={tag} value={tag}>
                              {t.tags[tag]}
                            </option>
                          ))}
                        </select>
                      )}
                    </Field>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold tracking-wider text-ink-500 uppercase">{t.passes}</h3>
                    {issueOf(gi, ["noPasses", "tooMany"]) ? (
                      <p role="alert" className="mt-1 text-xs font-medium text-blush-700">
                        {t.errors[issueOf(gi, ["noPasses", "tooMany"])!]}
                      </p>
                    ) : null}
                    <ol className="mt-2 grid gap-2">
                      {game.passes.map((pass, pi) => {
                        const passLabel = pass.name || `${t.fields.passName} ${pi + 1}`;
                        return (
                          <li
                            key={pass.key}
                            className="grid grid-cols-2 gap-2 rounded-2xl border border-brand-100 bg-brand-50/40 p-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto_auto] lg:items-start"
                          >
                            <div className="col-span-2 lg:col-span-1">
                              <Field label={t.fields.passName} error={issueOf(gi, ["passName"], pi)} compact>
                                {(props) => (
                                  <input
                                    {...props}
                                    value={pass.name}
                                    maxLength={GAMEPASS_LIMITS.name}
                                    onChange={(e) => editPass(game.key, pass.key, { name: e.target.value })}
                                    className={cn(
                                      control,
                                      props["aria-invalid"] ? "border-blush-500" : "border-brand-100",
                                    )}
                                  />
                                )}
                              </Field>
                            </div>
                            <NumberField
                              label={t.fields.robux}
                              value={pass.robux}
                              error={issueOf(gi, ["robux"], pi)}
                              onChange={(robux) => editPass(game.key, pass.key, { robux })}
                            />
                            <NumberField
                              label={t.fields.price}
                              value={pass.price}
                              error={issueOf(gi, ["price"], pi)}
                              onChange={(price) => editPass(game.key, pass.key, { price })}
                            />
                            <NumberField
                              label={t.fields.originalPrice}
                              value={pass.originalPrice}
                              error={issueOf(gi, ["originalPrice"], pi)}
                              placeholder="—"
                              onChange={(originalPrice) => editPass(game.key, pass.key, { originalPrice })}
                            />
                            <label className="flex h-11 cursor-pointer items-center gap-2 self-end rounded-xl px-2 text-sm font-medium text-ink-700 has-focus-visible:ring-2 has-focus-visible:ring-brand-400">
                              <input
                                type="checkbox"
                                checked={pass.popular}
                                onChange={(e) => editPass(game.key, pass.key, { popular: e.target.checked })}
                                className="size-4 accent-brand-500"
                              />
                              <Star className="size-4 text-brand-600" aria-hidden="true" />
                              {t.fields.popular}
                            </label>
                            {owner ? (
                              <div className="col-span-2 flex justify-end self-end lg:col-span-1">
                                <button
                                  type="button"
                                  className={iconButton}
                                  aria-label={interpolate(t.moveUp, { name: passLabel })}
                                  disabled={pi === 0}
                                  onClick={() => editGame(game.key, { passes: move(game.passes, pi, -1) })}
                                >
                                  <ArrowUp className="size-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={iconButton}
                                  aria-label={interpolate(t.moveDown, { name: passLabel })}
                                  disabled={pi === game.passes.length - 1}
                                  onClick={() => editGame(game.key, { passes: move(game.passes, pi, 1) })}
                                >
                                  <ArrowDown className="size-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={cn(iconButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-700")}
                                  aria-label={interpolate(t.remove, { name: passLabel })}
                                  onClick={() =>
                                    editGame(game.key, { passes: game.passes.filter((item) => item.key !== pass.key) })
                                  }
                                >
                                  <Trash2 className="size-4" aria-hidden="true" />
                                </button>
                              </div>
                            ) : null}
                            <div className="col-span-2 lg:col-span-6">
                              <div className="flex flex-wrap items-center gap-2">
                                {pass.image ? (
                                  // Admin preview: a plain <img> is enough.
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={gamepassImageUrl(pass.image)}
                                    alt=""
                                    className="size-11 shrink-0 rounded-xl border border-brand-100 bg-white object-cover"
                                  />
                                ) : null}
                                <ImagePicker
                                  label={pass.image ? t.fields.imageReplace : t.fields.passImageUpload}
                                  busy={uploading === pass.key}
                                  disabled={uploading !== null}
                                  onPick={(file) =>
                                    void uploadImage(pass.key, file, (image) => editPass(game.key, pass.key, { image }))
                                  }
                                />
                                {pass.image ? (
                                  <button
                                    type="button"
                                    onClick={() => editPass(game.key, pass.key, { image: "" })}
                                    className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors hover:bg-blush-50 hover:text-blush-800 active:scale-[0.97]"
                                  >
                                    <X className="size-4" aria-hidden="true" />
                                    {t.fields.imageRemove}
                                  </button>
                                ) : null}
                              </div>
                              {imageError?.key === pass.key ? (
                                <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                                  {imageError.text}
                                </p>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                    {owner && game.passes.length < GAMEPASS_LIMITS.passes ? (
                      <button
                        type="button"
                        onClick={() => editGame(game.key, { passes: [...game.passes, newPass()] })}
                        className="mt-2 inline-flex h-11 items-center gap-1.5 rounded-xl border-2 border-dashed border-brand-200 px-4 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
                      >
                        <Plus className="size-4" aria-hidden="true" />
                        {t.addPass}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>
          );
        })}

        {owner && drafts.length < GAMEPASS_LIMITS.games ? (
          <button
            type="button"
            onClick={addGame}
            className="flex h-14 items-center justify-center gap-2 rounded-[1.75rem] border-2 border-dashed border-brand-200 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
          >
            <Plus className="size-4" aria-hidden="true" />
            {t.addGame}
          </button>
        ) : null}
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
            {message && !(message.tone === "ok" && dirty) ? message.text : t.unsaved}
          </p>
          {dirty ? (
            <div className="flex gap-2 max-sm:w-full">
              <Button variant="outline" onClick={discard} disabled={pending} className="max-sm:flex-1">
                {t.discard}
              </Button>
              <Button onClick={save} disabled={pending || uploading !== null} className="max-sm:flex-1">
                {pending ? t.saving : t.save}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Field({
  label,
  error,
  hint,
  compact = false,
  children,
}: {
  label: string;
  error?: CatalogError;
  hint?: string;
  compact?: boolean;
  children: (props: { id: string; "aria-invalid": boolean; "aria-describedby"?: string }) => ReactNode;
}) {
  const id = useId();
  const message = error ? t.errors[error] : hint;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className={cn("mb-1.5 block font-medium text-ink-700", compact ? "text-xs" : "text-sm")}>
        {label}
      </label>
      {children({ id, "aria-invalid": Boolean(error), "aria-describedby": message ? `${id}-msg` : undefined })}
      {message ? (
        <p id={`${id}-msg`} className={cn("mt-1 text-xs", error ? "font-medium text-blush-700" : "text-ink-500")}>
          {message}
        </p>
      ) : null}
    </div>
  );
}

function NumberField({
  label,
  value,
  error,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  error?: CatalogError;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={label} error={error} compact>
      {(props) => (
        <input
          {...props}
          type="text"
          inputMode="numeric"
          value={value ? Number(value).toLocaleString("id-ID") : ""}
          placeholder={placeholder}
          onChange={(e) => onChange(digits(e.target.value))}
          className={cn(control, "tabular-nums", props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
        />
      )}
    </Field>
  );
}

/** Also used by the shop editor. */
export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink-700">
        {label}
      </label>
      <input
        id={id}
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-16 cursor-pointer rounded-xl border-2 border-brand-100 bg-white p-1"
      />
    </div>
  );
}

const IMAGE_MAX_BYTES = orderConfig.proofMaxBytes;

/** A real file input behind a button-looking label (keyboard focus shows on the label). Also used by the shop editor. */
export function ImagePicker({
  label,
  busy,
  disabled,
  onPick,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  onPick: (file: File | undefined) => void;
}) {
  const id = useId();
  return (
    <span className="relative inline-flex">
      <input
        id={id}
        type="file"
        accept={orderConfig.proofTypes.join(",")}
        disabled={disabled}
        onChange={(event) => {
          onPick(event.target.files?.[0]);
          event.target.value = ""; // the same file can be picked again
        }}
        className="peer sr-only"
      />
      <label
        htmlFor={id}
        className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl bg-brand-100 px-4 text-sm font-semibold text-brand-800 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-400 peer-focus-visible:ring-offset-2 peer-disabled:pointer-events-none peer-disabled:opacity-60 hover:bg-brand-200 active:scale-[0.97]"
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <ImageUp className="size-4" aria-hidden="true" />
        )}
        {busy ? t.fields.imageUploading : label}
      </label>
    </span>
  );
}
