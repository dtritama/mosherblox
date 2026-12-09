import { PLUS_SLUG, products as builtinProducts } from "@/data/products";
import type { LocalizedText } from "@/i18n/config";
import { GAMEPASS_IMAGE_FILE, gamepassImageUrl, PRODUCT_ICONS, PRODUCT_TAGS } from "@/lib/gamepass-catalog";
import type { Product, ProductIcon, ProductTag } from "@/types";

/**
 * Shop products (game items, gift cards) edited in /admin/shop (owner). Defaults = src/data/products.ts
 * without Roblox Plus (its plans live in the settings, its page is its own). Once saved, the whole
 * list lives in the `settings` table (key below). Shared by the admin form and the server: the same
 * rules check every save, and anything stored is parsed again on read. Pictures are uploaded like
 * gamepass pictures (same folder and /games/[file] route); only the file name is stored.
 */

export const SHOP_CATALOG_KEY = "catalog.shop";

export const SHOP_LIMITS = {
  products: 40,
  options: 30,
  name: 60,
  subtitle: 120,
  slug: 40,
  price: 100_000_000,
} as const;

export const SHOP_CATEGORIES = ["items", "giftcard"] as const;
export type ShopProductCategory = (typeof SHOP_CATEGORIES)[number];

/** trade = sent in game to the buyer's Roblox username; voucher = a code sent to the buyer's email. */
export const SHOP_DELIVERIES = ["trade", "voucher"] as const;
export type ShopDelivery = (typeof SHOP_DELIVERIES)[number];

export interface ShopOption {
  id: string;
  label: LocalizedText;
  /** Quantity (kept from the built-in list; not shown or priced). */
  amount: number;
  price: number;
  originalPrice?: number;
  /** Uploaded picture: file name in UPLOAD_DIR/gamepass-images. */
  image?: string;
}

export interface ShopProduct {
  slug: string;
  name: string;
  subtitle: LocalizedText;
  category: ShopProductCategory;
  icon: ProductIcon;
  /** Uploaded picture: file name in UPLOAD_DIR/gamepass-images. Shown instead of the icon. */
  image?: string;
  accent: readonly [from: string, to: string];
  tag?: ProductTag;
  delivery: ShopDelivery;
  options: ShopOption[];
}

/** The built-in shop (src/data/products.ts) without Roblox Plus. */
export const defaultShopProducts: readonly ShopProduct[] = builtinProducts
  .filter((product) => product.slug !== PLUS_SLUG)
  .map((product) => ({
    slug: product.slug,
    name: product.name,
    subtitle: product.subtitle,
    category: product.category === "giftcard" ? "giftcard" : "items",
    icon: product.icon,
    accent: product.accent,
    ...(product.tag ? { tag: product.tag } : {}),
    delivery: product.delivery === "voucher" ? "voucher" : "trade",
    options: product.options.map((option) => ({ ...option })),
  }));

/** A saved shop product as the store and checkout use it (pictures become URLs). */
export function shopProductToProduct(product: ShopProduct): Product {
  return {
    slug: product.slug,
    name: product.name,
    subtitle: product.subtitle,
    category: product.category,
    icon: product.icon,
    ...(product.image ? { image: gamepassImageUrl(product.image) } : {}),
    accent: product.accent,
    ...(product.tag ? { tag: product.tag } : {}),
    delivery: product.delivery,
    options: product.options.map((option) => ({
      id: option.id,
      label: option.label,
      amount: option.amount,
      price: option.price,
      ...(option.originalPrice ? { originalPrice: option.originalPrice } : {}),
      ...(option.image ? { image: gamepassImageUrl(option.image) } : {}),
    })),
  };
}

export type ShopError =
  | "name"
  | "slug"
  | "slugTaken"
  | "subtitle"
  | "color"
  | "noOptions"
  | "tooMany"
  | "optionName"
  | "price"
  | "originalPrice";

/** One problem, with where it is (product index, option index) so the form can point at it. */
export interface ShopIssue {
  error: ShopError;
  product: number;
  option?: number;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const whole = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : NaN;
const picture = (value: unknown) => (typeof value === "string" && GAMEPASS_IMAGE_FILE.test(value) ? value : undefined);

/** Slugs a shop product can't use: Roblox Plus and the gamepass checkout products. */
const reservedSlug = (slug: string) => slug === PLUS_SLUG || slug.startsWith("gamepass-");

/**
 * Checks and cleans a whole shop list (from the admin form or the database). Returns the cleaned
 * list, or every problem found. Option ids are kept (orders and stock point at them); new options
 * without an id get one here.
 */
export function parseShopCatalog(
  raw: unknown,
): { ok: true; products: ShopProduct[] } | { ok: false; issues: ShopIssue[] } {
  const issues: ShopIssue[] = [];
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > SHOP_LIMITS.products) issues.push({ error: "tooMany", product: -1 });
  const slugs = new Set<string>();
  const products: ShopProduct[] = [];

  list.slice(0, SHOP_LIMITS.products).forEach((item, pi) => {
    const p = (item ?? {}) as Record<string, unknown>;
    const name = text(p.name, SHOP_LIMITS.name);
    const slug = text(p.slug, SHOP_LIMITS.slug);
    const subtitle = (p.subtitle ?? {}) as Record<string, unknown>;
    const subId = text(subtitle.id, SHOP_LIMITS.subtitle);
    const subEn = text(subtitle.en, SHOP_LIMITS.subtitle);
    const accent = Array.isArray(p.accent) ? p.accent : [];
    const icon = PRODUCT_ICONS.includes(p.icon as (typeof PRODUCT_ICONS)[number])
      ? (p.icon as ProductIcon)
      : "sparkles";
    const tag = PRODUCT_TAGS.includes(p.tag as ProductTag) ? (p.tag as ProductTag) : undefined;
    const category: ShopProductCategory = p.category === "giftcard" ? "giftcard" : "items";
    const delivery: ShopDelivery = p.delivery === "voucher" ? "voucher" : "trade";
    const image = picture(p.image);

    if (!name) issues.push({ error: "name", product: pi });
    if (!SLUG.test(slug) || reservedSlug(slug)) issues.push({ error: "slug", product: pi });
    else if (slugs.has(slug)) issues.push({ error: "slugTaken", product: pi });
    slugs.add(slug);
    if (!subId) issues.push({ error: "subtitle", product: pi });
    if (!COLOR.test(String(accent[0])) || !COLOR.test(String(accent[1]))) issues.push({ error: "color", product: pi });

    const rawOptions = Array.isArray(p.options) ? p.options : [];
    if (rawOptions.length === 0) issues.push({ error: "noOptions", product: pi });
    if (rawOptions.length > SHOP_LIMITS.options) issues.push({ error: "tooMany", product: pi });
    const ids = new Set<string>();
    const options: ShopOption[] = rawOptions.slice(0, SHOP_LIMITS.options).map((entry, oi) => {
      const o = (entry ?? {}) as Record<string, unknown>;
      const label = (o.label ?? {}) as Record<string, unknown>;
      const labelId = text(label.id, SHOP_LIMITS.name);
      const labelEn = text(label.en, SHOP_LIMITS.name);
      const price = whole(o.price);
      const amount = whole(o.amount);
      const original =
        o.originalPrice === undefined || o.originalPrice === null || o.originalPrice === ""
          ? null
          : whole(o.originalPrice);
      if (!labelId) issues.push({ error: "optionName", product: pi, option: oi });
      if (!(price >= 1 && price <= SHOP_LIMITS.price)) issues.push({ error: "price", product: pi, option: oi });
      if (original !== null && !(original > price && original <= SHOP_LIMITS.price)) {
        issues.push({ error: "originalPrice", product: pi, option: oi });
      }
      let id = text(o.id, 80);
      if (!/^[a-z0-9-]{3,80}$/.test(id) || ids.has(id)) id = `${slug || "item"}-${randomSuffix()}`;
      ids.add(id);
      const optionImage = picture(o.image);
      return {
        id,
        label: { id: labelId, en: labelEn || labelId },
        amount: amount >= 1 && amount <= 1_000_000 ? amount : 1,
        price,
        ...(original !== null ? { originalPrice: original } : {}),
        ...(optionImage ? { image: optionImage } : {}),
      };
    });

    products.push({
      slug,
      name,
      subtitle: { id: subId, en: subEn || subId },
      category,
      icon,
      ...(image ? { image } : {}),
      accent: [String(accent[0]).toLowerCase(), String(accent[1]).toLowerCase()] as const,
      ...(tag ? { tag } : {}),
      delivery,
      options,
    });
  });

  return issues.length > 0 ? { ok: false, issues } : { ok: true, products };
}

function randomSuffix() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
