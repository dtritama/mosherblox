import { defaultSmallLimiteds, LIMITED_SLUG } from "@/data/limiteds";
import { GAMEPASS_IMAGE_FILE, gamepassImageUrl, PRODUCT_TAGS } from "@/lib/gamepass-catalog";
import type { Product, ProductTag } from "@/types";

/**
 * Roblox Limited items sold by trade (/limited), edited in /admin/limited (owner). Two lists: the items
 * for sale and the small limiteds a buyer can give back ("item tumbal": a Roblox trade needs an item from
 * both sides). Saved together as one row in `settings` (key below); parsed again on every read.
 *
 * One item for sale = ONE copy. Its id is what an order points at (`orders.option_id`), and the database
 * lets only one open or finished order have it (index `orders_limited_item_unique`); a failed or expired
 * order frees it. A second copy of the same item is a second row with its own id.
 */

export const LIMITED_CATALOG_KEY = "catalog.limiteds";

export const LIMITED_LIMITS = {
  items: 100,
  small: 24,
  name: 80,
  /** Orders store whole rupiah in a 32-bit integer. */
  price: 1_000_000_000,
  robux: 1_000_000_000,
} as const;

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
  image?: string;
  tag?: ProductTag;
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

/** held = in an unpaid order; sold = paid or delivered; soldOut = switched off by the owner. */
export type LimitedState = "available" | "held" | "sold" | "soldOut";

/** Items taken by an order, by item id (server/limiteds.ts). */
export type LimitedHolds = Record<string, "held" | "sold">;

export const limitedState = (item: LimitedItem, holds: LimitedHolds): LimitedState =>
  holds[item.id] ?? (item.soldOut ? "soldOut" : "available");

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

export type LimitedError = "tooMany" | "asset" | "name" | "price" | "robux" | "duplicate";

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
    if (assetId === null) add("asset");
    if (!name) add("name");
    if (!inRange(robux, LIMITED_LIMITS.robux)) add("robux");
    if (!inRange(price, LIMITED_LIMITS.price)) add("price");
    let id = typeof row.id === "string" ? row.id : "";
    // Another Roblox item in the same row is another product: old orders must not block or describe it.
    if (assetIdFromLimitedId(id) !== assetId || ids.has(id)) id = `limited-${assetId ?? 0}-${randomHex()}`;
    ids.add(id);
    const image = picture(row.image);
    const tag = PRODUCT_TAGS.find((item) => item === row.tag);
    return {
      id,
      assetId: assetId ?? 0,
      name,
      robux,
      price,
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
