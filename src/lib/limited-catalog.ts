import { defaultSmallLimiteds, LIMITED_SLUG } from "@/data/limiteds";
import { GAMEPASS_IMAGE_FILE, gamepassImageUrl, PRODUCT_TAGS } from "@/lib/gamepass-catalog";
import type { Product } from "@/types";

/**
 * Roblox Limited items sold by trade (/limited), edited in /admin/limited (owner). Two lists: the items
 * for sale and the small limiteds a buyer can give back ("item tumbal": a Roblox trade needs an item from
 * both sides). Saved together as one row in `settings` (key below); parsed again on every read.
 *
 * Stock: `stock` counts every copy ever offered under an item's id, and each open or finished order
 * (`orders.option_id`) takes one; a failed or expired order gives it back. What is left = stock - taken
 * (`limitedLeft`), checked under a lock when an order is created. The admin only sees and types what is
 * left, so selling never rewrites the catalog.
 */

export const LIMITED_CATALOG_KEY = "catalog.limiteds";

export const LIMITED_LIMITS = {
  items: 100,
  small: 24,
  name: 80,
  /** Orders store whole rupiah in a 32-bit integer. */
  price: 1_000_000_000,
  robux: 1_000_000_000,
  /** Copies left, as typed by the owner. */
  left: 999,
  /** Copies ever offered under one id (left + ordered). */
  stock: 1_000_000,
} as const;

/** Labels for items for sale: the shop's, plus "PO 2-4 Hari" (sent 2-4 days after the order). */
export const LIMITED_TAGS = [...PRODUCT_TAGS, "po-2-4"] as const;
export type LimitedTag = (typeof LIMITED_TAGS)[number];

export const SMALL_TAGS = ["popular", "cheapest", "event"] as const;
export type SmallTag = (typeof SMALL_TAGS)[number];

export interface LimitedItem {
  /** `limited-<Roblox asset ID>-<random>`: new when the Roblox item changes. */
  id: string;
  assetId: number;
  name: string;
  /** Value in Robux, as the owner wants it shown. */
  robux: number;
  /** Selling price in IDR. */
  price: number;
  /** Copies ever offered, ordered ones included. Shown to people: `limitedLeft()`. */
  stock: number;
  image?: string;
  tag?: LimitedTag;
  /** Switched off by the owner (stays visible, can't be bought). */
  soldOut?: true;
}

export interface SmallLimited {
  assetId: number;
  name: string;
  /** Recent average price in Robux. */
  rap: number;
  image?: string;
  tag?: SmallTag;
}

export interface LimitedCatalog {
  items: LimitedItem[];
  small: SmallLimited[];
}

export const defaultLimitedCatalog: LimitedCatalog = {
  items: [],
  small: defaultSmallLimiteds.map((item) => ({ ...item })),
};

/** Nothing left: held = the last copy is in an unpaid order, sold = all paid or delivered. soldOut = switched off or no stock. */
export type LimitedState = "available" | "held" | "sold" | "soldOut";

/** Copies taken by orders, by item id (server/limiteds.ts): held = unpaid, sold = paid or delivered. */
export type LimitedHolds = Record<string, { held: number; sold: number }>;

export const limitedTaken = (id: string, holds: LimitedHolds) => (holds[id]?.held ?? 0) + (holds[id]?.sold ?? 0);

/** Copies a buyer can still order. */
export const limitedLeft = (item: LimitedItem, holds: LimitedHolds) =>
  Math.max(0, item.stock - limitedTaken(item.id, holds));

export function limitedState(item: LimitedItem, holds: LimitedHolds): LimitedState {
  if (item.soldOut) return "soldOut";
  if (limitedLeft(item, holds) > 0) return "available";
  const taken = holds[item.id];
  return taken?.held ? "held" : taken?.sold ? "sold" : "soldOut";
}

/** What a buyer has to have ready before a trade; every one must be ticked (checked on the server too). */
export const TRADE_TERMS = ["plus", "small", "settings"] as const;
export type TradeTerm = (typeof TRADE_TERMS)[number];

export const acceptsTradeTerms = (value: unknown) =>
  Array.isArray(value) && TRADE_TERMS.every((term) => value.includes(term));

export const LIMITED_NOTE_MAX = 300;

/** Buyer's note to the admin: plain text on a few lines. */
export const cleanLimitedNote = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/\r\n?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, LIMITED_NOTE_MAX)
    : "";

/** Roblox item ID from a catalog link (any language prefix) or a bare number. null = neither. */
export function parseRobloxAssetId(input: unknown): number | null {
  const value = String(input ?? "").trim();
  const match =
    /^(\d{1,16})$/.exec(value) ??
    /^(?:https?:\/\/)?(?:www\.|web\.)?roblox\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:catalog|library)\/(\d{1,16})(?:[/?#]|$)/i.exec(
      value,
    );
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** The buyer's own trades on Roblox; also shows how many free trades are left this month. */
export const ROBLOX_TRADES_URL = "https://www.roblox.com/trades";

export const robloxCatalogUrl = (assetId: number) => `https://www.roblox.com/catalog/${assetId}`;

/** Which Roblox item an order's option id is about (still known after the item left the catalog). */
export function assetIdFromLimitedId(id: string | null): number | null {
  const match = /^limited-(\d+)-[0-9a-f]+$/.exec(id ?? "");
  return match ? Number(match[1]) : null;
}

/** Pictures that ship with the site (public/limiteds) next to uploaded ones. */
const BUILTIN_IMAGES: ReadonlySet<string> = new Set(defaultSmallLimiteds.map((item) => item.image));

export const limitedImageUrl = (file: string) =>
  BUILTIN_IMAGES.has(file) ? `/limiteds/${file}` : gamepassImageUrl(file);

export type LimitedError = "tooMany" | "asset" | "name" | "price" | "robux" | "stock" | "duplicate";

export interface LimitedIssue {
  list: "items" | "small";
  /** -1 = the list as a whole. */
  index: number;
  error: LimitedError;
}

const whole = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : NaN;
const inRange = (value: number, max: number) => value >= 1 && value <= max;
const cleanName = (value: unknown) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, LIMITED_LIMITS.name) : "";
const picture = (value: unknown) =>
  typeof value === "string" && (GAMEPASS_IMAGE_FILE.test(value) || BUILTIN_IMAGES.has(value)) ? value : undefined;
const list = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);

/** Checks and cleans both lists (admin form or database). Returns them, or every problem found. */
export function parseLimitedCatalog(
  raw: unknown,
): { ok: true; catalog: LimitedCatalog } | { ok: false; issues: LimitedIssue[] } {
  const value = (raw ?? {}) as Record<string, unknown>;
  const issues: LimitedIssue[] = [];
  const rawItems = list(value.items);
  const rawSmall = list(value.small);
  if (rawItems.length > LIMITED_LIMITS.items) issues.push({ list: "items", index: -1, error: "tooMany" });
  if (rawSmall.length > LIMITED_LIMITS.small) issues.push({ list: "small", index: -1, error: "tooMany" });

  const ids = new Set<string>();
  const items = rawItems.slice(0, LIMITED_LIMITS.items).map((entry, index): LimitedItem => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const add = (error: LimitedError) => issues.push({ list: "items", index, error });
    const assetId = parseRobloxAssetId(row.assetId);
    const name = cleanName(row.name);
    const robux = whole(row.robux);
    const price = whole(row.price);
    // Lists saved before there was a quantity: one copy per row.
    const stock = row.stock === undefined ? 1 : whole(row.stock);
    if (assetId === null) add("asset");
    if (!name) add("name");
    if (!inRange(robux, LIMITED_LIMITS.robux)) add("robux");
    if (!inRange(price, LIMITED_LIMITS.price)) add("price");
    if (!(stock >= 0 && stock <= LIMITED_LIMITS.stock)) add("stock");
    let id = typeof row.id === "string" ? row.id : "";
    // Another Roblox item in the same row is another product: old orders must not block or describe it.
    if (assetIdFromLimitedId(id) !== assetId || ids.has(id)) id = `limited-${assetId ?? 0}-${randomHex()}`;
    ids.add(id);
    const image = picture(row.image);
    const tag = LIMITED_TAGS.find((item) => item === row.tag);
    return {
      id,
      assetId: assetId ?? 0,
      name,
      robux,
      price,
      stock,
      ...(image ? { image } : {}),
      ...(tag ? { tag } : {}),
      ...(row.soldOut === true ? { soldOut: true as const } : {}),
    };
  });

  const seen = new Set<number>();
  const small = rawSmall.slice(0, LIMITED_LIMITS.small).map((entry, index): SmallLimited => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const add = (error: LimitedError) => issues.push({ list: "small", index, error });
    const assetId = parseRobloxAssetId(row.assetId);
    const name = cleanName(row.name);
    const rap = whole(row.rap);
    if (assetId === null) add("asset");
    else if (seen.has(assetId)) add("duplicate");
    else seen.add(assetId);
    if (!name) add("name");
    if (!inRange(rap, LIMITED_LIMITS.robux)) add("robux");
    const image = picture(row.image);
    const tag = SMALL_TAGS.find((item) => item === row.tag);
    return { assetId: assetId ?? 0, name, rap, ...(image ? { image } : {}), ...(tag ? { tag } : {}) };
  });

  return issues.length > 0 ? { ok: false, issues } : { ok: true, catalog: { items, small } };
}

/** The items for sale as one checkout product, so orders go through the same quote and create code. */
export function limitedProduct(items: readonly LimitedItem[]): Product {
  return {
    slug: LIMITED_SLUG,
    name: "Limited Item",
    subtitle: { id: "Dikirim lewat trade Roblox", en: "Delivered by Roblox trade" },
    category: "items",
    icon: "gem",
    accent: ["#d9f6a6", "#86c92b"],
    delivery: "trade",
    options: items.map((item) => ({
      id: item.id,
      label: { id: item.name, en: item.name },
      amount: 1,
      price: item.price,
    })),
  };
}

function randomHex() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
