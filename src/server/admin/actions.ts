"use server";

import { updateTag } from "next/cache";
import { BULK_PAID_MAX, orderConfig } from "@/data/orders";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { STATS_TAG } from "@/server/stats";
import { LIMITEDS_TAG } from "@/server/limiteds";
import { moderateReview, REVIEWS_TAG } from "@/server/reviews";
import { checkCredentials, endSession, requireAdmin, startSession } from "@/server/auth/admin";
import { notifyTeam } from "@/server/jobs/queue";
import { hit, rateLimit } from "@/server/rate-limit";
import { canTransition } from "@/lib/orders/status";
import type { OrderStatus } from "@/lib/orders/types";
import { normalizeOrderId } from "@/lib/orders/order-id";
import { OrderTransitionError, transitionGroupSiblings, transitionOrder } from "@/server/orders/service";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { deleteDeliveryProof, saveDeliveryProof } from "@/server/payments/proof-storage";
import { queueDeliveries } from "@/server/delivery/service";

/** Admin server actions. Each one checks the session itself — never trust that the UI hid a button. */

const str = (value: FormDataEntryValue | null, max: number) => (typeof value === "string" ? value.slice(0, max) : "");

export type LoginState = { error?: "invalid" | "rateLimited" | "unavailable"; email?: string };

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = str(formData.get("email"), 254).trim().toLowerCase();
  const password = str(formData.get("password"), 200);
  // Per connection and per account, so neither one IP nor a botnet on one email gets far.
  if (!(await rateLimit("adminLogin")) || !hit(`adminLoginEmail:${email}`, 5, 15 * 60_000)) {
    return { error: "rateLimited", email };
  }
  let ok = false;
  try {
    const admin = email && password ? await checkCredentials(email, password) : null;
    if (admin) {
      await startSession(admin.id);
      ok = true;
    }
  } catch (error) {
    console.error("[admin] login failed", error);
    return { error: "unavailable", email };
  }
  if (!ok) return { error: "invalid", email };
  redirect("/admin");
}

export async function logoutAction() {
  await endSession();
  redirect("/admin/login");
}

const STATUSES: readonly OrderStatus[] = ["pending", "paid", "processing", "completed", "failed", "expired"];

/** notAllowed also covers "someone changed this order meanwhile" — the page reloads to show the new state. */
export type StatusState = { ok?: boolean; error?: "notAllowed" | "unavailable" | "noteRequired" };

/** Move an order to another status (only moves the status machine allows), with an optional note. */
export async function setOrderStatusAction(_prev: StatusState, formData: FormData): Promise<StatusState> {
  const admin = await requireAdmin();
  const orderId = normalizeOrderId(str(formData.get("orderId"), 32));
  const from = str(formData.get("from"), 16) as OrderStatus;
  const to = str(formData.get("to"), 16) as OrderStatus;
  const note = str(formData.get("note"), 500).trim();
  if (!orderId || !STATUSES.includes(to) || !STATUSES.includes(from) || !canTransition(from, to)) {
    return { error: "notAllowed" };
  }
  // Failing an order is what the buyer asks support about: always say why.
  if (to === "failed" && !note) return { error: "noteRequired" };
  try {
    const { siblings } = await changeStatus(admin.id, orderId, from, to, {
      note,
      // Only when the form said so: an outdated admin page still promises "admin only".
      buyerNote: to === "failed" || (to === "completed" && formData.get("buyerNote") === "1"),
    });
    if (to === "paid") queueAfterPaid([orderId, ...siblings], admin.id);
    return { ok: true };
  } catch (error) {
    if (error instanceof OrderTransitionError) return { error: "notAllowed" };
    console.error("[admin] status change failed", error);
    return { error: "unavailable" };
  }
}

/** One status change, exactly as the order page does it (group siblings, stock, stats, vouch). */
async function changeStatus(
  adminId: string,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  { note, buyerNote }: { note: string; buyerNote: boolean },
) {
  await transitionOrder(orderId, to, {
    actor: "admin",
    adminId,
    note: note || undefined,
    buyerNote,
    expectedFrom: from,
  });
  // A group is one payment: confirming or rejecting it moves the group's other unpaid orders too.
  const siblings =
    from === "pending" && (to === "paid" || to === "failed")
      ? await transitionGroupSiblings(orderId, to, {
          adminId,
          note: to === "failed" ? note : undefined,
          buyerNote: to === "failed",
        })
      : [];
  // A failed order frees its Limited item, a paid one sells it.
  updateTag(LIMITEDS_TAG);
  // A completed order changes the Robux stock, the success counter and the leaderboard.
  if (to === "completed") {
    updateTag("settings");
    updateTag(STATS_TAG);
    // Vouch in the public Discord channel; after the response, so Discord never slows the admin down.
    after(() => notifyTeam({ kind: "orderCompleted", orderId }));
  }
  return { siblings };
}

/**
 * Paid Send Username orders go to the delivery bot (if auto-send is on), in this order. After the
 * response: the admin's click never waits on the queue, and a queue problem never fails it.
 */
function queueAfterPaid(orderIds: string[], adminId: string) {
  after(async () => {
    try {
      const results = await queueDeliveries(orderIds, { adminId });
      for (const result of results) if (result.queued) console.log(`[delivery] queued ${result.orderId}`);
    } catch (error) {
      console.error("[delivery] queueing failed", orderIds[0], error);
    }
  });
}

export type BulkPaidState = { ok?: boolean; paid?: number; failed?: number; error?: "invalid" | "unavailable" };

/**
 * "Tandai dibayar" for several orders the buyer said they paid ("Perlu dicek"). Each goes through the
 * same path as the order page (pending → paid, group siblings too, then the bot queue), oldest
 * first. An order that moved meanwhile (or was a sibling already marked) is skipped and counted.
 */
export async function markPaidBulkAction(orderIds: string[]): Promise<BulkPaidState> {
  const admin = await requireAdmin();
  if (!Array.isArray(orderIds) || orderIds.length === 0 || orderIds.length > BULK_PAID_MAX) return { error: "invalid" };
  const ids = [...new Set(orderIds.map((id) => normalizeOrderId(str(typeof id === "string" ? id : "", 32))))];
  if (ids.some((id) => !id)) return { error: "invalid" };
  const queued: string[] = [];
  let paid = 0;
  let failed = 0;
  for (const orderId of ids) {
    if (queued.includes(orderId)) continue; // already paid as part of an earlier group
    try {
      const { siblings } = await changeStatus(admin.id, orderId, "pending", "paid", { note: "", buyerNote: false });
      queued.push(orderId, ...siblings);
      paid += 1 + siblings.length;
    } catch (error) {
      if (!(error instanceof OrderTransitionError)) console.error("[admin] bulk paid failed", orderId, error);
      failed += 1;
    }
  }
  if (queued.length) queueAfterPaid(queued, admin.id);
  return { ok: true, paid, failed };
}

export type ReviewModerationState = { ok?: boolean; error?: "notFound" | "unavailable" };

/** Approve (show on the site) or reject a buyer review. */
export async function moderateReviewAction(
  _prev: ReviewModerationState,
  formData: FormData,
): Promise<ReviewModerationState> {
  const admin = await requireAdmin();
  const id = str(formData.get("reviewId"), 40);
  const decision = str(formData.get("decision"), 10);
  if (decision !== "approved" && decision !== "rejected") return { error: "notFound" };
  try {
    const result = await moderateReview(id, decision, admin.id);
    if (!result.found) return { error: "notFound" };
    updateTag(REVIEWS_TAG);
    // Newly approved: post it to the public review channel (silent; skipped if not configured).
    if (result.newlyApproved) after(() => notifyTeam({ kind: "reviewApproved", reviewId: id }));
    return { ok: true };
  } catch (error) {
    console.error("[admin] review moderation failed", error);
    return { error: "unavailable" };
  }
}

export type DeliveryProofState = {
  ok?: boolean;
  error?: "notAllowed" | "tooMany" | "noImage" | "badImage" | "tooBig" | "unavailable";
};

/** A delivery proof only makes sense once the buyer has paid. */
const DELIVERY_PROOF_STATUSES: readonly OrderStatus[] = ["paid", "processing", "completed"];

/**
 * "Bukti pengiriman": add one screenshot showing the Robux / item was sent (one image per call, up to
 * `deliveryProofMax` per order), or remove one. The buyer sees them on Check Order.
 */
export async function deliveryProofAction(formData: FormData): Promise<DeliveryProofState> {
  await requireAdmin();
  const orderId = normalizeOrderId(str(formData.get("orderId"), 32));
  const intent = str(formData.get("intent"), 10);
  const { orders } = schema;
  try {
    const db = getDb();

    if (intent === "remove") {
      const file = str(formData.get("file"), 64);
      const removed = await db
        .update(orders)
        .set({
          deliveryProofs: sql`array_remove(${orders.deliveryProofs}, ${file})`,
          deliveryProof: sql`nullif(${orders.deliveryProof}, ${file})`,
        })
        // Only a file that belongs to this order is deleted from disk.
        .where(and(eq(orders.id, orderId), sql`${file} = any(${orders.deliveryProofs})`))
        .returning({ id: orders.id });
      if (removed.length > 0) await deleteDeliveryProof(file).catch(() => undefined);
      return { ok: true };
    }

    if (intent !== "upload") return { error: "notAllowed" };
    const [order] = await db
      .select({ status: orders.status, proofs: orders.deliveryProofs })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!order || !DELIVERY_PROOF_STATUSES.includes(order.status)) return { error: "notAllowed" };
    if (order.proofs.length >= orderConfig.deliveryProofMax) return { error: "tooMany" };
    const image = formData.get("image");
    if (!(image instanceof File) || image.size === 0) return { error: "noImage" };
    const saved = await saveDeliveryProof(image);
    if (!saved.ok) return { error: saved.error === "tooBig" ? "tooBig" : "badImage" };
    let added = 0;
    try {
      // Append in one statement, with the limit checked again: two uploads at once both count.
      const rows = await db
        .update(orders)
        .set({
          deliveryProofs: sql`array_append(${orders.deliveryProofs}, ${saved.file})`,
          deliveryProofAt: new Date(),
        })
        .where(
          and(eq(orders.id, orderId), sql`cardinality(${orders.deliveryProofs}) < ${orderConfig.deliveryProofMax}`),
        )
        .returning({ id: orders.id });
      added = rows.length;
    } finally {
      if (added === 0) await deleteDeliveryProof(saved.file).catch(() => undefined);
    }
    return added > 0 ? { ok: true } : { error: "tooMany" };
  } catch (error) {
    console.error("[admin] delivery proof failed", error);
    return { error: "unavailable" };
  }
}
