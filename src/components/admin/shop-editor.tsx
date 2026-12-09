"use client";

import { ArrowDown, ArrowUp, ChevronDown, Plus, Trash2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { adminCopy } from "@/app/admin/copy";
import { ColorField, ImagePicker } from "@/components/admin/gamepass-editor";
import { Button } from "@/components/ui/button";
import { ProductArt, ProductIcon } from "@/components/ui/product-art";
import { orderConfig } from "@/data/orders";
import { interpolate } from "@/i18n/format";
import { gamepassImageUrl, PRODUCT_ICONS, PRODUCT_TAGS, slugify } from "@/lib/gamepass-catalog";
import {
  parseShopCatalog,
  SHOP_CATEGORIES,
  SHOP_DELIVERIES,
  SHOP_LIMITS,
  type ShopDelivery,
  type ShopError,
  type ShopIssue,
  type ShopProduct,
  type ShopProductCategory,
} from "@/lib/shop-catalog";
import { cn } from "@/lib/utils";
import { uploadGamepassImageAction } from "@/server/admin/gamepass-actions";
import { saveShopCatalogAction } from "@/server/admin/shop-actions";
import type { ProductIcon as IconName, ProductTag } from "@/types";

const t = adminCopy.shop;
const g = adminCopy.gamepasses;
const control =
  "h-11 w-full min-w-0 rounded-xl border-2 bg-white px-3 text-base text-ink-900 outline-none placeholder:text-ink-300 focus:border-brand-500 disabled:bg-brand-50/60 sm:text-sm";
const iconButton =
  "grid size-10 shrink-0 place-items-center rounded-xl text-ink-500 transition-colors enabled:hover:bg-brand-50 enabled:hover:text-ink-900 disabled:opacity-30";
const removeImageButton =
  "inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors hover:bg-blush-50 hover:text-blush-800 active:scale-[0.97]";

interface OptionDraft {
  key: string;
  id: string;
  nameId: string;
  nameEn: string;
  amount: number;
  price: string;
  originalPrice: string;
  image: string;
}

interface ProductDraft {
  key: string;
  /** Not saved yet: its internal slug is made from the name on save. */
  isNew: boolean;
  slug: string;
  name: string;
  subtitleId: string;
  subtitleEn: string;
  category: ShopProductCategory;
  delivery: ShopDelivery;
  icon: IconName;
  image: string;
  from: string;
  to: string;
  tag: ProductTag | "";
  options: OptionDraft[];
}

let nextKey = 0;
const newKey = () => `k${++nextKey}`;

// Saved products/options get keys from their slug / id, so the server and browser render the same DOM ids.
const toDraft = (product: ShopProduct): ProductDraft => ({
  key: `s-${product.slug}`,
  isNew: false,
  slug: product.slug,
  name: product.name,
  subtitleId: product.subtitle.id,
  subtitleEn: product.subtitle.en === product.subtitle.id ? "" : product.subtitle.en,
  category: product.category,
  delivery: product.delivery,
  icon: product.icon,
  image: product.image ?? "",
  from: product.accent[0],
  to: product.accent[1],
  tag: product.tag ?? "",
  options: product.options.map((option) => ({
    key: `o-${option.id}`,
    id: option.id,
    nameId: option.label.id,
    nameEn: option.label.en === option.label.id ? "" : option.label.en,
    amount: option.amount,
    price: String(option.price),
    originalPrice: option.originalPrice ? String(option.originalPrice) : "",
    image: option.image ?? "",
  })),
});

const newOption = (): OptionDraft => ({
  key: newKey(),
  id: "",
  nameId: "",
  nameEn: "",
  amount: 1,
  price: "",
  originalPrice: "",
  image: "",
});

/** A new product's internal slug: from its name, made unique (buyers never see it). */
function slugFor(draft: ProductDraft, taken: Set<string>) {
  if (!draft.isNew) return draft.slug;
  const base = slugify(draft.name) || "produk";
  let slug = base;
  for (let n = 2; taken.has(slug) || slug === "roblox-plus" || slug.startsWith("gamepass-"); n++) slug = `${base}-${n}`;
  return slug;
}

const toPayload = (drafts: ProductDraft[]) => {
  const taken = new Set(drafts.filter((draft) => !draft.isNew).map((draft) => draft.slug));
  return drafts.map((product) => {
    const slug = slugFor(product, taken);
    taken.add(slug);
    return {
      slug,
      name: product.name,
      subtitle: { id: product.subtitleId, en: product.subtitleEn },
      category: product.category,
      delivery: product.delivery,
      icon: product.icon,
      image: product.image || undefined,
      accent: [product.from, product.to],
      tag: product.tag || undefined,
      options: product.options.map((option) => ({
        id: option.id,
        label: { id: option.nameId, en: option.nameEn },
        amount: option.amount,
        price: option.price,
        originalPrice: option.originalPrice || undefined,
        image: option.image || undefined,
      })),
    };
  });
};

const digits = (value: string) => value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 9);
const IMAGE_MAX_BYTES = orderConfig.proofMaxBytes;

/** /admin/shop: every shop product (game items, gift cards) and its items, saved together. */
export function ShopEditor({
  products,
  updatedAt,
  owner,
}: {
  products: readonly ShopProduct[];
  updatedAt: string | null;
  owner: boolean;
}) {
  const router = useRouter();
  const rootRef = useRef<HTMLDivElement>(null);
  const [initial, setInitial] = useState(() => products.map(toDraft));
  const [drafts, setDrafts] = useState(initial);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [base, setBase] = useState(updatedAt);
  const [issues, setIssues] = useState<ShopIssue[] | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  /** Product or item whose picture is uploading, and an upload problem shown under that picture. */
  const [uploading, setUploading] = useState<string | null>(null);
  const [imageError, setImageError] = useState<{ key: string; text: string } | null>(null);

  const dirty = JSON.stringify(toPayload(drafts)) !== JSON.stringify(toPayload(initial));
  // After a failed save, errors follow the edits (fixed fields clear at once).
  const live = issues
    ? (() => {
        const parsed = parseShopCatalog(toPayload(drafts));
        return parsed.ok ? [] : parsed.issues;
      })()
    : [];
  const issueOf = (product: number, errors: ShopError[], option?: number) =>
    live.find((issue) => issue.product === product && issue.option === option && errors.includes(issue.error))?.error;

  const editProduct = (key: string, patch: Partial<ProductDraft>) =>
    setDrafts((list) => list.map((product) => (product.key === key ? { ...product, ...patch } : product)));
  const editOption = (productKey: string, optionKey: string, patch: Partial<OptionDraft>) =>
    setDrafts((list) =>
      list.map((product) =>
        product.key === productKey
          ? {
              ...product,
              options: product.options.map((option) => (option.key === optionKey ? { ...option, ...patch } : option)),
            }
          : product,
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

  const addProduct = () => {
    const product: ProductDraft = {
      key: newKey(),
      isNew: true,
      slug: "",
      name: "",
      subtitleId: "",
      subtitleEn: "",
      category: "items",
      delivery: "trade",
      icon: "sparkles",
      image: "",
      from: "#d9f6a6",
      to: "#86c92b",
      tag: "",
      options: [newOption()],
    };
    setDrafts((list) => [...list, product]);
    toggle(product.key, true);
    setMessage(null);
    requestAnimationFrame(() =>
      document.getElementById(`product-${product.key}`)?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  /** `key`: the product or item the picture is for (busy state + error placement); `apply` stores the file name. */
  const uploadImage = async (key: string, file: File | undefined, apply: (image: string) => void) => {
    if (!file) return;
    setImageError(null);
    if (file.size > IMAGE_MAX_BYTES || !(orderConfig.proofTypes as readonly string[]).includes(file.type)) {
      setImageError({ key, text: g.badImage });
      return;
    }
    setUploading(key);
    const formData = new FormData();
    formData.set("image", file);
    const result = await uploadGamepassImageAction(formData).catch(() => null);
    setUploading(null);
    if (!result?.ok) {
      setImageError({ key, text: result ? g[result.error] : g.unavailable });
      return;
    }
    apply(result.file);
  };

  const save = () => {
    setMessage(null);
    const parsed = parseShopCatalog(toPayload(drafts));
    if (!parsed.ok) {
      flushSync(() => {
        setIssues(parsed.issues);
        for (const issue of parsed.issues) if (drafts[issue.product]) toggle(drafts[issue.product].key, true);
        setMessage({ tone: "error", text: g.invalid });
      });
      const first = rootRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    startTransition(async () => {
      const result = await saveShopCatalogAction(parsed.products, base).catch(() => null);
      if (!result || !result.ok) {
        if (result?.issues) setIssues(result.issues);
        setMessage({ tone: "error", text: result ? g[result.error] : g.unavailable });
        return;
      }
      // What was saved is the new starting point (new products keep their slug from now on).
      const saved = parsed.products.map(toDraft);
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
    setImageError(null);
  };

  return (
    <div ref={rootRef} className="mt-6">
      <fieldset disabled={!owner || pending} className="grid min-w-0 gap-3">
        <legend className="sr-only">{t.title}</legend>
        {drafts.map((product, pi) => {
          const expanded = open.has(product.key);
          const label = product.name || t.newProduct;
          const hasError = live.some((issue) => issue.product === pi);
          return (
            <section
              key={product.key}
              id={`product-${product.key}`}
              aria-label={label}
              className={cn(
                "scroll-mt-24 rounded-[1.75rem] border bg-white",
                hasError ? "border-blush-400" : "border-brand-100",
              )}
            >
              <div className="flex items-center gap-2 p-3 sm:gap-3 sm:p-4">
                <button
                  type="button"
                  onClick={() => toggle(product.key)}
                  aria-expanded={expanded}
                  aria-controls={`product-body-${product.key}`}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none"
                >
                  <ProductArt
                    icon={product.icon}
                    image={product.image ? gamepassImageUrl(product.image) : undefined}
                    accent={[product.from, product.to]}
                    className="grid size-12 shrink-0 place-items-center rounded-xl"
                    iconClassName="relative size-6 text-snow drop-shadow"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-bold text-ink-900">{label}</span>
                    <span className="block truncate text-xs text-ink-500">
                      {interpolate(t.itemsCount, { count: product.options.length })} · {t.categories[product.category]}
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
                      aria-label={interpolate(g.moveUp, { name: label })}
                      disabled={pi === 0}
                      onClick={() => setDrafts((list) => move(list, pi, -1))}
                    >
                      <ArrowUp className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={cn(iconButton, "max-sm:hidden")}
                      aria-label={interpolate(g.moveDown, { name: label })}
                      disabled={pi === drafts.length - 1}
                      onClick={() => setDrafts((list) => move(list, pi, 1))}
                    >
                      <ArrowDown className="size-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={cn(iconButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-700")}
                      aria-label={interpolate(g.remove, { name: label })}
                      onClick={() => {
                        if (product.isNew || window.confirm(interpolate(t.confirmRemove, { name: label }))) {
                          setDrafts((list) => list.filter((item) => item.key !== product.key));
                        }
                      }}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </div>

              {expanded ? (
                <div id={`product-body-${product.key}`} className="grid gap-4 border-t border-brand-100 p-4 sm:p-5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={t.fields.name} error={issueOf(pi, ["name"])}>
                      {(props) => (
                        <input
                          {...props}
                          value={product.name}
                          maxLength={SHOP_LIMITS.name}
                          onChange={(e) => editProduct(product.key, { name: e.target.value })}
                          className={cn(control, props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
                        />
                      )}
                    </Field>
                    <div className="grid gap-4 lg:grid-cols-2 lg:gap-3">
                      <Field label={t.fields.category}>
                        {(props) => (
                          <select
                            {...props}
                            value={product.category}
                            onChange={(e) =>
                              editProduct(product.key, { category: e.target.value as ShopProductCategory })
                            }
                            className={cn(control, "border-brand-100")}
                          >
                            {SHOP_CATEGORIES.map((category) => (
                              <option key={category} value={category}>
                                {t.categories[category]}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                      <Field label={t.fields.delivery}>
                        {(props) => (
                          <select
                            {...props}
                            value={product.delivery}
                            onChange={(e) => editProduct(product.key, { delivery: e.target.value as ShopDelivery })}
                            className={cn(control, "border-brand-100")}
                          >
                            {SHOP_DELIVERIES.map((delivery) => (
                              <option key={delivery} value={delivery}>
                                {t.deliveries[delivery]}
                              </option>
                            ))}
                          </select>
                        )}
                      </Field>
                    </div>
                    <Field label={t.fields.subtitleId} error={issueOf(pi, ["subtitle"])} hint={t.fields.subtitleHint}>
                      {(props) => (
                        <input
                          {...props}
                          value={product.subtitleId}
                          maxLength={SHOP_LIMITS.subtitle}
                          onChange={(e) => editProduct(product.key, { subtitleId: e.target.value })}
                          className={cn(control, props["aria-invalid"] ? "border-blush-500" : "border-brand-100")}
                        />
                      )}
                    </Field>
                    <Field label={t.fields.subtitleEn} hint={g.fields.descriptionEnHint}>
                      {(props) => (
                        <input
                          {...props}
                          value={product.subtitleEn}
                          maxLength={SHOP_LIMITS.subtitle}
                          onChange={(e) => editProduct(product.key, { subtitleEn: e.target.value })}
                          className={cn(control, "border-brand-100")}
                        />
                      )}
                    </Field>
                  </div>

                  <div>
                    <p className="mb-1.5 text-sm font-medium text-ink-700">{t.fields.image}</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <ProductArt
                        icon={product.icon}
                        image={product.image ? gamepassImageUrl(product.image) : undefined}
                        accent={[product.from, product.to]}
                        className="grid size-20 shrink-0 place-items-center rounded-2xl border border-brand-100"
                        iconClassName="relative size-9 text-snow drop-shadow"
                      />
                      <div className="flex flex-wrap gap-2">
                        <ImagePicker
                          label={product.image ? g.fields.imageReplace : g.fields.imageUpload}
                          busy={uploading === product.key}
                          disabled={uploading !== null}
                          onPick={(file) =>
                            void uploadImage(product.key, file, (image) => editProduct(product.key, { image }))
                          }
                        />
                        {product.image ? (
                          <button
                            type="button"
                            onClick={() => editProduct(product.key, { image: "" })}
                            className={removeImageButton}
                          >
                            <X className="size-4" aria-hidden="true" />
                            {g.fields.imageRemove}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {imageError?.key === product.key ? (
                      <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                        {imageError.text}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-xs text-ink-500">{t.fields.imageHint}</p>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                    <fieldset className="min-w-0">
                      <legend className="mb-1.5 text-sm font-medium text-ink-700">{g.fields.icon}</legend>
                      <div className="flex flex-wrap gap-1.5">
                        {PRODUCT_ICONS.map((icon) => (
                          <label
                            key={icon}
                            title={g.icons[icon]}
                            className={cn(
                              "grid size-11 cursor-pointer place-items-center rounded-xl border-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-brand-400",
                              product.icon === icon
                                ? "border-brand-500 bg-brand-50 text-ink-900"
                                : "border-brand-100 text-ink-500 hover:border-brand-300",
                            )}
                          >
                            <input
                              type="radio"
                              name={`icon-${product.key}`}
                              value={icon}
                              checked={product.icon === icon}
                              onChange={() => editProduct(product.key, { icon })}
                              className="sr-only"
                            />
                            <span className="sr-only">{g.icons[icon]}</span>
                            <ProductIcon name={icon} className="size-5" />
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    <div className="flex gap-3">
                      <ColorField
                        label={g.fields.colorFrom}
                        value={product.from}
                        onChange={(from) => editProduct(product.key, { from })}
                      />
                      <ColorField
                        label={g.fields.colorTo}
                        value={product.to}
                        onChange={(to) => editProduct(product.key, { to })}
                      />
                    </div>
                    <Field label={g.fields.tag}>
                      {(props) => (
                        <select
                          {...props}
                          value={product.tag}
                          onChange={(e) => editProduct(product.key, { tag: e.target.value as ProductTag | "" })}
                          className={cn(control, "border-brand-100 sm:w-40")}
                        >
                          <option value="">{g.fields.noTag}</option>
                          {PRODUCT_TAGS.map((tag) => (
                            <option key={tag} value={tag}>
                              {g.tags[tag]}
                            </option>
                          ))}
                        </select>
                      )}
                    </Field>
                  </div>
                  {issueOf(pi, ["color"]) ? (
                    <p role="alert" className="-mt-2 text-xs font-medium text-blush-700">
                      {t.errors.color}
                    </p>
                  ) : null}

                  <div>
                    <h3 className="text-sm font-semibold tracking-wider text-ink-500 uppercase">{t.items}</h3>
                    {issueOf(pi, ["noOptions", "tooMany"]) ? (
                      <p role="alert" className="mt-1 text-xs font-medium text-blush-700">
                        {t.errors[issueOf(pi, ["noOptions", "tooMany"])!]}
                      </p>
                    ) : null}
                    <ol className="mt-2 grid gap-2">
                      {product.options.map((option, oi) => {
                        const optionLabel = option.nameId || `${t.fields.itemName} ${oi + 1}`;
                        return (
                          <li
                            key={option.key}
                            className="grid grid-cols-2 gap-2 rounded-2xl border border-brand-100 bg-brand-50/40 p-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start"
                          >
                            <Field label={t.fields.itemName} error={issueOf(pi, ["optionName"], oi)} compact>
                              {(props) => (
                                <input
                                  {...props}
                                  value={option.nameId}
                                  maxLength={SHOP_LIMITS.name}
                                  onChange={(e) => editOption(product.key, option.key, { nameId: e.target.value })}
                                  className={cn(
                                    control,
                                    props["aria-invalid"] ? "border-blush-500" : "border-brand-100",
                                  )}
                                />
                              )}
                            </Field>
                            <Field label={t.fields.itemNameEn} compact>
                              {(props) => (
                                <input
                                  {...props}
                                  value={option.nameEn}
                                  maxLength={SHOP_LIMITS.name}
                                  placeholder={option.nameId}
                                  onChange={(e) => editOption(product.key, option.key, { nameEn: e.target.value })}
                                  className={cn(control, "border-brand-100")}
                                />
                              )}
                            </Field>
                            <NumberField
                              label={g.fields.price}
                              value={option.price}
                              error={issueOf(pi, ["price"], oi)}
                              onChange={(price) => editOption(product.key, option.key, { price })}
                            />
                            <NumberField
                              label={g.fields.originalPrice}
                              value={option.originalPrice}
                              error={issueOf(pi, ["originalPrice"], oi)}
                              placeholder="—"
                              onChange={(originalPrice) => editOption(product.key, option.key, { originalPrice })}
                            />
                            {owner ? (
                              <div className="col-span-2 flex justify-end self-end lg:col-span-1">
                                <button
                                  type="button"
                                  className={iconButton}
                                  aria-label={interpolate(g.moveUp, { name: optionLabel })}
                                  disabled={oi === 0}
                                  onClick={() => editProduct(product.key, { options: move(product.options, oi, -1) })}
                                >
                                  <ArrowUp className="size-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={iconButton}
                                  aria-label={interpolate(g.moveDown, { name: optionLabel })}
                                  disabled={oi === product.options.length - 1}
                                  onClick={() => editProduct(product.key, { options: move(product.options, oi, 1) })}
                                >
                                  <ArrowDown className="size-4" aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={cn(iconButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-700")}
                                  aria-label={interpolate(g.remove, { name: optionLabel })}
                                  onClick={() =>
                                    editProduct(product.key, {
                                      options: product.options.filter((item) => item.key !== option.key),
                                    })
                                  }
                                >
                                  <Trash2 className="size-4" aria-hidden="true" />
                                </button>
                              </div>
                            ) : null}
                            <div className="col-span-2 lg:col-span-5">
                              <div className="flex flex-wrap items-center gap-2">
                                {option.image ? (
                                  // Admin preview: a plain <img> is enough.
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={gamepassImageUrl(option.image)}
                                    alt=""
                                    className="size-11 shrink-0 rounded-xl border border-brand-100 bg-white object-cover"
                                  />
                                ) : null}
                                <ImagePicker
                                  label={option.image ? g.fields.imageReplace : t.fields.itemImageUpload}
                                  busy={uploading === option.key}
                                  disabled={uploading !== null}
                                  onPick={(file) =>
                                    void uploadImage(option.key, file, (image) =>
                                      editOption(product.key, option.key, { image }),
                                    )
                                  }
                                />
                                {option.image ? (
                                  <button
                                    type="button"
                                    onClick={() => editOption(product.key, option.key, { image: "" })}
                                    className={removeImageButton}
                                  >
                                    <X className="size-4" aria-hidden="true" />
                                    {g.fields.imageRemove}
                                  </button>
                                ) : null}
                              </div>
                              {imageError?.key === option.key ? (
                                <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                                  {imageError.text}
                                </p>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                    {owner && product.options.length < SHOP_LIMITS.options ? (
                      <button
                        type="button"
                        onClick={() => editProduct(product.key, { options: [...product.options, newOption()] })}
                        className="mt-2 inline-flex h-11 items-center gap-1.5 rounded-xl border-2 border-dashed border-brand-200 px-4 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
                      >
                        <Plus className="size-4" aria-hidden="true" />
                        {t.addItem}
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>
          );
        })}

        {owner && drafts.length < SHOP_LIMITS.products ? (
          <button
            type="button"
            onClick={addProduct}
            className="flex h-14 items-center justify-center gap-2 rounded-[1.75rem] border-2 border-dashed border-brand-200 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-50"
          >
            <Plus className="size-4" aria-hidden="true" />
            {t.addProduct}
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
            {message && !(message.tone === "ok" && dirty) ? message.text : g.unsaved}
          </p>
          {dirty ? (
            <div className="flex gap-2 max-sm:w-full">
              <Button variant="outline" onClick={discard} disabled={pending} className="max-sm:flex-1">
                {g.discard}
              </Button>
              <Button onClick={save} disabled={pending || uploading !== null} className="max-sm:flex-1">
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
  label,
  error,
  hint,
  compact = false,
  children,
}: {
  label: string;
  error?: ShopError;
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
  error?: ShopError;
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
