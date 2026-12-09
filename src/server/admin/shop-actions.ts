"use server";

import { updateTag } from "next/cache";
import { parseShopCatalog, type ShopIssue } from "@/lib/shop-catalog";
import { requireAdmin } from "@/server/auth/admin";
import { SETTINGS_TAG } from "@/server/settings";
import { getShopCatalogForEditor, saveShopCatalog, SHOP_TAG } from "@/server/shop";

/** /admin/shop: saves the whole list at once. Owner only (prices buyers pay). Pictures: uploadGamepassImageAction. */

export type ShopSaveResult =
  | { ok: true; updatedAt: string }
  | { ok: false; error: "forbidden" | "invalid" | "stale" | "unavailable"; issues?: ShopIssue[] };

/**
 * `baseUpdatedAt`: when the list the editor started from was saved (null = defaults). If someone
 * saved in between, nothing is written ("stale"), so two admins never overwrite each other.
 */
export async function saveShopCatalogAction(products: unknown, baseUpdatedAt: string | null): Promise<ShopSaveResult> {
  const admin = await requireAdmin();
  if (admin.role !== "owner") return { ok: false, error: "forbidden" };
  const parsed = parseShopCatalog(products);
  if (!parsed.ok) return { ok: false, error: "invalid", issues: parsed.issues.slice(0, 100) };
  try {
    const current = await getShopCatalogForEditor();
    if ((current.meta?.updatedAt ?? null) !== (typeof baseUpdatedAt === "string" ? baseUpdatedAt : null)) {
      return { ok: false, error: "stale" };
    }
    await saveShopCatalog(parsed.products, admin.id);
    updateTag(SHOP_TAG);
    // Stock switches of deleted products disappear from the settings too.
    updateTag(SETTINGS_TAG);
    const saved = await getShopCatalogForEditor();
    return { ok: true, updatedAt: saved.meta?.updatedAt ?? new Date().toISOString() };
  } catch (error) {
    console.error("[admin] shop catalog save failed", error);
    return { ok: false, error: "unavailable" };
  }
}
