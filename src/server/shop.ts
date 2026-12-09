import "server-only";
import { eq } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { defaultShopProducts, parseShopCatalog, SHOP_CATALOG_KEY, type ShopProduct } from "@/lib/shop-catalog";
import { getDb, schema } from "@/server/db";
import type { CatalogMeta } from "@/server/gamepasses";

/**
 * Shop products (/admin/shop) over the defaults in src/data/products.ts.
 * - getShopCatalog(): cached, for pages (refreshed instantly after a save via `updateTag`).
 * - getFreshShopCatalog(): straight from the database, for pricing an order and the editor.
 * Nothing saved yet, or a database problem → the defaults, so the shop never breaks.
 */

export const SHOP_TAG = "shop";

async function readFromDb(): Promise<{ products: readonly ShopProduct[]; meta: CatalogMeta | null }> {
  const [row] = await getDb()
    .select({ value: schema.settings.value, updatedAt: schema.settings.updatedAt, by: schema.admins.name })
    .from(schema.settings)
    .leftJoin(schema.admins, eq(schema.admins.id, schema.settings.updatedBy))
    .where(eq(schema.settings.key, SHOP_CATALOG_KEY))
    .limit(1);
  if (!row) return { products: defaultShopProducts, meta: null };
  const parsed = parseShopCatalog(row.value);
  if (!parsed.ok) {
    console.error("[shop] stored catalog is invalid, using defaults", parsed.issues.slice(0, 5));
    return { products: defaultShopProducts, meta: null };
  }
  return { products: parsed.products, meta: { updatedAt: row.updatedAt.toISOString(), updatedBy: row.by } };
}

export async function getShopCatalog(): Promise<readonly ShopProduct[]> {
  "use cache";
  cacheTag(SHOP_TAG);
  cacheLife("minutes");
  try {
    return (await readFromDb()).products;
  } catch (error) {
    console.warn("[shop] using defaults:", error instanceof Error ? error.message : error);
    return defaultShopProducts;
  }
}

/** For pricing orders (never the cached copy). Falls back to the defaults if the database is down. */
export async function getFreshShopCatalog(): Promise<readonly ShopProduct[]> {
  try {
    return (await readFromDb()).products;
  } catch (error) {
    console.error("[shop] read failed, using defaults", error);
    return defaultShopProducts;
  }
}

/** For the editor: throws when the database can't be read, so a save never writes defaults over real data. */
export const getShopCatalogForEditor = readFromDb;

export async function saveShopCatalog(products: ShopProduct[], adminId: string) {
  await getDb()
    .insert(schema.settings)
    .values({ key: SHOP_CATALOG_KEY, value: products, updatedBy: adminId })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { value: products, updatedBy: adminId, updatedAt: new Date() },
    });
}
