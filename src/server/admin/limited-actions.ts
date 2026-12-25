"use server";

import { updateTag } from "next/cache";
import { parseLimitedCatalog, parseRobloxAssetId, type LimitedCatalog, type LimitedIssue } from "@/lib/limited-catalog";
import { requireAdmin } from "@/server/auth/admin";
import {
  getLimitedCatalogForEditor,
  getLimitedOrders,
  LIMITEDS_TAG,
  saveLimitedCatalog,
  type LimitedOrderRef,
} from "@/server/limiteds";
import { saveGamepassImage } from "@/server/payments/proof-storage";
import { downloadRobloxPicture, fetchRobloxLimited, type RobloxLimited } from "@/server/roblox/limiteds";

/** /admin/limited: saves both lists at once. Owner only (prices buyers pay). Pictures: uploadGamepassImageAction. */

export type LimitedSaveResult =
  | { ok: true; updatedAt: string; catalog: LimitedCatalog; orders: Record<string, LimitedOrderRef[]> }
  | { ok: false; error: "forbidden" | "invalid" | "stale" | "unavailable"; issues?: LimitedIssue[] };

/** `baseUpdatedAt`: when the lists the editor started from were saved. Saved in between by someone else → "stale". */
export async function saveLimitedCatalogAction(
  catalog: unknown,
  baseUpdatedAt: string | null,
): Promise<LimitedSaveResult> {
  const admin = await requireAdmin();
  if (admin.role !== "owner") return { ok: false, error: "forbidden" };
  const parsed = parseLimitedCatalog(catalog);
  if (!parsed.ok) return { ok: false, error: "invalid", issues: parsed.issues.slice(0, 100) };
  try {
    const current = await getLimitedCatalogForEditor();
    if ((current.meta?.updatedAt ?? null) !== (typeof baseUpdatedAt === "string" ? baseUpdatedAt : null)) {
      return { ok: false, error: "stale" };
    }
    await saveLimitedCatalog(parsed.catalog, admin.id);
    updateTag(LIMITEDS_TAG);
    const [saved, orders] = await Promise.all([getLimitedCatalogForEditor(), getLimitedOrders()]);
    return { ok: true, updatedAt: saved.meta?.updatedAt ?? new Date().toISOString(), catalog: saved.catalog, orders };
  } catch (error) {
    console.error("[admin] limited catalog save failed", error);
    return { ok: false, error: "unavailable" };
  }
}

export type LimitedLookupResult =
  | { ok: true; item: Omit<RobloxLimited, "imageUrl">; image: string | null }
  | { ok: false; error: "forbidden" | "badLink" | "notFound" | "unavailable" };

/**
 * Name, RAP and picture of a Roblox item from its link or ID. The picture is copied to our own uploads
 * (`withImage`), used once the list is saved.
 */
export async function lookupLimitedAction(link: string, withImage: boolean): Promise<LimitedLookupResult> {
  const admin = await requireAdmin();
  if (admin.role !== "owner") return { ok: false, error: "forbidden" };
  const assetId = parseRobloxAssetId(typeof link === "string" ? link.slice(0, 300) : "");
  if (assetId === null) return { ok: false, error: "badLink" };
  try {
    const found = await fetchRobloxLimited(assetId);
    if (!found) return { ok: false, error: "notFound" };
    const { imageUrl, ...item } = found;
    let image: string | null = null;
    if (withImage && imageUrl) {
      // No picture is not a reason to fail: the owner can upload one.
      const file = await downloadRobloxPicture(imageUrl).catch(() => null);
      const saved = file ? await saveGamepassImage(file) : null;
      image = saved?.ok ? saved.file : null;
    }
    return { ok: true, item, image };
  } catch (error) {
    console.warn("[admin] Roblox item lookup failed:", error instanceof Error ? error.message : error);
    return { ok: false, error: "unavailable" };
  }
}
