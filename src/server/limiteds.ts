import "server-only";
import { and, count, desc, eq, notInArray } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { LIMITED_SLUG } from "@/data/limiteds";
import {
  defaultLimitedCatalog,
  LIMITED_CATALOG_KEY,
  parseLimitedCatalog,
  type LimitedCatalog,
  type LimitedHolds,
} from "@/lib/limited-catalog";
import { getDb, schema } from "@/server/db";
import type { CatalogMeta } from "@/server/gamepasses";

/**
 * Limited items (/admin/limited) over the defaults in src/data/limiteds.ts, and which ones an order holds.
 * - getLimitedCatalog() / getLimitedHolds(): cached, for the page (refreshed after a save, an order or a status change).
 * - getFreshLimitedCatalog(): straight from the database, for pricing an order. Throws when it can't be read:
 *   these items cost up to millions, so no order is ever made from a guess.
 */

export const LIMITEDS_TAG = "limiteds";

const { orders, settings, admins } = schema;

async function readFromDb(): Promise<{ catalog: LimitedCatalog; meta: CatalogMeta | null }> {
  const [row] = await getDb()
    .select({ value: settings.value, updatedAt: settings.updatedAt, by: admins.name })
    .from(settings)
    .leftJoin(admins, eq(admins.id, settings.updatedBy))
    .where(eq(settings.key, LIMITED_CATALOG_KEY))
    .limit(1);
  if (!row) return { catalog: defaultLimitedCatalog, meta: null };
  const parsed = parseLimitedCatalog(row.value);
  if (!parsed.ok) throw new Error(`Stored limited catalog is invalid: ${JSON.stringify(parsed.issues.slice(0, 5))}`);
  return { catalog: parsed.catalog, meta: { updatedAt: row.updatedAt.toISOString(), updatedBy: row.by } };
}

export async function getLimitedCatalog(): Promise<LimitedCatalog> {
  "use cache";
  cacheTag(LIMITEDS_TAG);
  cacheLife("minutes");
  try {
    return (await readFromDb()).catalog;
  } catch (error) {
    console.warn("[limiteds] using defaults:", error instanceof Error ? error.message : error);
    return defaultLimitedCatalog;
  }
}

export const getFreshLimitedCatalog = async () => (await readFromDb()).catalog;

/** For the editor: throws when the database can't be read, so a save never writes defaults over real data. */
export const getLimitedCatalogForEditor = readFromDb;

export async function saveLimitedCatalog(catalog: LimitedCatalog, adminId: string) {
  await getDb()
    .insert(settings)
    .values({ key: LIMITED_CATALOG_KEY, value: catalog, updatedBy: adminId })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: catalog, updatedBy: adminId, updatedAt: new Date() },
    });
}

export interface LimitedOrderRef {
  orderId: string;
  state: "held" | "sold";
}

/** The orders that have a copy of each item, newest first (failed and expired ones gave it back). For the admin page. */
export async function getLimitedOrders(): Promise<Record<string, LimitedOrderRef[]>> {
  const rows = await getDb()
    .select({ optionId: orders.optionId, orderId: orders.id, status: orders.status })
    .from(orders)
    .where(and(eq(orders.productSlug, LIMITED_SLUG), notInArray(orders.status, ["failed", "expired"])))
    .orderBy(desc(orders.createdAt));
  const byItem: Record<string, LimitedOrderRef[]> = {};
  for (const { optionId, orderId, status } of rows) {
    if (optionId) (byItem[optionId] ??= []).push({ orderId, state: status === "pending" ? "held" : "sold" });
  }
  return byItem;
}

/** How many copies orders have, for buyers. The worker expires orders on its own, hence the short life. */
export async function getLimitedHolds(): Promise<LimitedHolds> {
  "use cache";
  cacheTag(LIMITEDS_TAG);
  cacheLife({ stale: 300, revalidate: 30, expire: 300 });
  try {
    const rows = await getDb()
      .select({ optionId: orders.optionId, status: orders.status, copies: count() })
      .from(orders)
      .where(and(eq(orders.productSlug, LIMITED_SLUG), notInArray(orders.status, ["failed", "expired"])))
      .groupBy(orders.optionId, orders.status);
    const holds: LimitedHolds = {};
    for (const { optionId, status, copies } of rows) {
      if (optionId) (holds[optionId] ??= { held: 0, sold: 0 })[status === "pending" ? "held" : "sold"] += copies;
    }
    return holds;
  } catch (error) {
    console.warn("[limiteds] holds unknown:", error instanceof Error ? error.message : error);
    return {};
  }
}
