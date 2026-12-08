import type { Gamepass, GamepassGame } from "@/data/gamepasses";
import type { ProductIcon, ProductTag } from "@/types";

/**
 * Gamepass games + their passes, edited in /admin/gamepasses (owner). Defaults = src/data/gamepasses.ts;
 * once saved, the whole list lives in the `settings` table (key below). Shared by the admin form and
 * the server: the same rules check every save, and anything stored is parsed again on read.
 */

export const GAMEPASS_CATALOG_KEY = "catalog.gamepasses";

export const GAMEPASS_LIMITS = {
  games: 40,
  passes: 30,
  name: 60,
  description: 200,
  slug: 40,
  price: 100_000_000,
  robux: 1_000_000,
} as const;

export const PRODUCT_ICONS = [
  "apple",
  "gem",
  "sword",
  "target",
  "house",
  "sprout",
  "egg",
  "sparkles",
  "crown",
  "gift",
  "coins",
] as const satisfies readonly ProductIcon[];

export const PRODUCT_TAGS = ["Hot", "New", "Promo", "Best value"] as const satisfies readonly ProductTag[];

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Uploaded game pictures: a random UUID + image extension (as the server names them). */
export const GAMEPASS_IMAGE_FILE = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;

/** Where the browser loads an uploaded game picture from. */
export const gamepassImageUrl = (file: string) => `/games/${file}`;
const COLOR = /^#[0-9a-f]{6}$/i;

/** "Pet Simulator 99!" → "pet-simulator-99" (for a new game's URL). */
export function slugify(name: string) {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, GAMEPASS_LIMITS.slug)
    .replace(/-+$/g, "");
}

export type CatalogError =
  | "gameName"
  | "slug"
  | "slugTaken"
  | "description"
  | "color"
  | "noPasses"
  | "tooMany"
  | "passName"
  | "price"
  | "robux"
  | "originalPrice";

/** One problem, with where it is (game index, pass index) so the form can point at it. */
export interface CatalogIssue {
  error: CatalogError;
  game: number;
  pass?: number;
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
const whole = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value)
    ? value
    : typeof value === "string" && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : NaN;

/**
 * Checks and cleans a whole catalog (from the admin form or the database). Returns the cleaned
 * list, or every problem found. Pass ids are kept (orders and stock point at them); new passes
 * without an id get one here.
 */
export function parseGamepassCatalog(
  raw: unknown,
): { ok: true; games: GamepassGame[] } | { ok: false; issues: CatalogIssue[] } {
  const issues: CatalogIssue[] = [];
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > GAMEPASS_LIMITS.games) issues.push({ error: "tooMany", game: -1 });
  const slugs = new Set<string>();
  const games: GamepassGame[] = [];

  list.slice(0, GAMEPASS_LIMITS.games).forEach((item, gi) => {
    const g = (item ?? {}) as Record<string, unknown>;
    const name = text(g.name, GAMEPASS_LIMITS.name);
    const slug = text(g.slug, GAMEPASS_LIMITS.slug);
    const description = (g.description ?? {}) as Record<string, unknown>;
    const descId = text(description.id, GAMEPASS_LIMITS.description);
    const descEn = text(description.en, GAMEPASS_LIMITS.description);
    const accent = Array.isArray(g.accent) ? g.accent : [];
    const icon = PRODUCT_ICONS.includes(g.icon as (typeof PRODUCT_ICONS)[number])
      ? (g.icon as ProductIcon)
      : "sparkles";
    const tag = PRODUCT_TAGS.includes(g.tag as ProductTag) ? (g.tag as ProductTag) : undefined;
    const image = typeof g.image === "string" && GAMEPASS_IMAGE_FILE.test(g.image) ? g.image : undefined;

    if (!name) issues.push({ error: "gameName", game: gi });
    if (!SLUG.test(slug)) issues.push({ error: "slug", game: gi });
    else if (slugs.has(slug)) issues.push({ error: "slugTaken", game: gi });
    slugs.add(slug);
    if (!descId) issues.push({ error: "description", game: gi });
    if (!COLOR.test(String(accent[0])) || !COLOR.test(String(accent[1]))) issues.push({ error: "color", game: gi });

    const rawPasses = Array.isArray(g.passes) ? g.passes : [];
    if (rawPasses.length === 0) issues.push({ error: "noPasses", game: gi });
    if (rawPasses.length > GAMEPASS_LIMITS.passes) issues.push({ error: "tooMany", game: gi });
    const ids = new Set<string>();
    const passes: Gamepass[] = rawPasses.slice(0, GAMEPASS_LIMITS.passes).map((entry, pi) => {
      const p = (entry ?? {}) as Record<string, unknown>;
      const passName = text(p.name, GAMEPASS_LIMITS.name);
      const price = whole(p.price);
      const robux = whole(p.robux);
      const original = p.originalPrice === undefined || p.originalPrice === null || p.originalPrice === "" ? null : whole(p.originalPrice);
      if (!passName) issues.push({ error: "passName", game: gi, pass: pi });
      if (!(price >= 1 && price <= GAMEPASS_LIMITS.price)) issues.push({ error: "price", game: gi, pass: pi });
      if (!(robux >= 1 && robux <= GAMEPASS_LIMITS.robux)) issues.push({ error: "robux", game: gi, pass: pi });
      if (original !== null && !(original > price && original <= GAMEPASS_LIMITS.price)) {
        issues.push({ error: "originalPrice", game: gi, pass: pi });
      }
      let id = text(p.id, 80);
      if (!/^[a-z0-9-]{3,80}$/.test(id) || ids.has(id)) id = `${slug || "game"}-${randomSuffix()}`;
      ids.add(id);
      return {
        id,
        name: passName,
        robux,
        price,
        ...(original !== null ? { originalPrice: original } : {}),
        ...(p.popular === true ? { popular: true } : {}),
        ...(typeof p.image === "string" && GAMEPASS_IMAGE_FILE.test(p.image) ? { image: p.image } : {}),
      };
    });

    games.push({
      slug,
      name,
      icon,
      ...(image ? { image } : {}),
      accent: [String(accent[0]).toLowerCase(), String(accent[1]).toLowerCase()] as const,
      ...(tag ? { tag } : {}),
      description: { id: descId, en: descEn || descId },
      passes,
    });
  });

  return issues.length > 0 ? { ok: false, issues } : { ok: true, games };
}

function randomSuffix() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
