"use server";

import { updateTag } from "next/cache";
import { parseGamepassCatalog, type CatalogIssue } from "@/lib/gamepass-catalog";
import { requireAdmin } from "@/server/auth/admin";
import { GAMEPASSES_TAG, getGamepassCatalogForEditor, saveGamepassCatalog } from "@/server/gamepasses";
import { SETTINGS_TAG } from "@/server/settings";

/** /admin/gamepasses: saves the whole list at once. Owner only (prices buyers pay). */

export type GamepassSaveResult =
  | { ok: true; updatedAt: string }
  | { ok: false; error: "forbidden" | "invalid" | "stale" | "unavailable"; issues?: CatalogIssue[] };

/**
 * `baseUpdatedAt`: when the list the editor started from was saved (null = defaults). If someone
 * saved in between, nothing is written ("stale"), so two admins never overwrite each other.
 */
export async function saveGamepassCatalogAction(
  games: unknown,
  baseUpdatedAt: string | null,
): Promise<GamepassSaveResult> {
  const admin = await requireAdmin();
  if (admin.role !== "owner") return { ok: false, error: "forbidden" };
  const parsed = parseGamepassCatalog(games);
  if (!parsed.ok) return { ok: false, error: "invalid", issues: parsed.issues.slice(0, 100) };
  try {
    const current = await getGamepassCatalogForEditor();
    if ((current.meta?.updatedAt ?? null) !== (typeof baseUpdatedAt === "string" ? baseUpdatedAt : null)) {
      return { ok: false, error: "stale" };
    }
    await saveGamepassCatalog(parsed.games, admin.id);
    updateTag(GAMEPASSES_TAG);
    // Stock switches of deleted games disappear from the settings too.
    updateTag(SETTINGS_TAG);
    const saved = await getGamepassCatalogForEditor();
    return { ok: true, updatedAt: saved.meta?.updatedAt ?? new Date().toISOString() };
  } catch (error) {
    console.error("[admin] gamepass catalog save failed", error);
    return { ok: false, error: "unavailable" };
  }
}
