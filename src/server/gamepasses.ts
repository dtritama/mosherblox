import "server-only";
import { eq } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { gamepassGames as defaultGames, type GamepassGame } from "@/data/gamepasses";
import { GAMEPASS_CATALOG_KEY, parseGamepassCatalog } from "@/lib/gamepass-catalog";
import { getDb, schema } from "@/server/db";

/**
 * Gamepass games (/admin/gamepasses) over the defaults in src/data/gamepasses.ts.
 * - getGamepassCatalog(): cached, for pages (refreshed instantly after a save via `updateTag`).
 * - getFreshGamepassCatalog(): straight from the database, for pricing an order and the editor.
 * Nothing saved yet, or a database problem → the defaults, so the shop never breaks.
 */

export const GAMEPASSES_TAG = "gamepasses";

export interface CatalogMeta {
  updatedAt: string;
  updatedBy: string | null;
}

async function readFromDb(): Promise<{ games: readonly GamepassGame[]; meta: CatalogMeta | null }> {
  const [row] = await getDb()
    .select({ value: schema.settings.value, updatedAt: schema.settings.updatedAt, by: schema.admins.name })
    .from(schema.settings)
    .leftJoin(schema.admins, eq(schema.admins.id, schema.settings.updatedBy))
    .where(eq(schema.settings.key, GAMEPASS_CATALOG_KEY))
    .limit(1);
  if (!row) return { games: defaultGames, meta: null };
  const parsed = parseGamepassCatalog(row.value);
  if (!parsed.ok) {
    console.error("[gamepasses] stored catalog is invalid, using defaults", parsed.issues.slice(0, 5));
    return { games: defaultGames, meta: null };
  }
  return { games: parsed.games, meta: { updatedAt: row.updatedAt.toISOString(), updatedBy: row.by } };
}

export async function getGamepassCatalog(): Promise<readonly GamepassGame[]> {
  "use cache";
  cacheTag(GAMEPASSES_TAG);
  cacheLife("minutes");
  try {
    return (await readFromDb()).games;
  } catch (error) {
    console.warn("[gamepasses] using defaults:", error instanceof Error ? error.message : error);
    return defaultGames;
  }
}

/** For pricing orders (never the cached copy). Falls back to the defaults if the database is down. */
export async function getFreshGamepassCatalog(): Promise<readonly GamepassGame[]> {
  try {
    return (await readFromDb()).games;
  } catch (error) {
    console.error("[gamepasses] read failed, using defaults", error);
    return defaultGames;
  }
}

/** For the editor: throws when the database can't be read, so a save never writes defaults over real data. */
export const getGamepassCatalogForEditor = readFromDb;

export async function saveGamepassCatalog(games: GamepassGame[], adminId: string) {
  await getDb()
    .insert(schema.settings)
    .values({ key: GAMEPASS_CATALOG_KEY, value: games, updatedBy: adminId })
    .onConflictDoUpdate({
      target: schema.settings.key,
      set: { value: games, updatedBy: adminId, updatedAt: new Date() },
    });
}
