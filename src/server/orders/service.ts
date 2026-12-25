import "server-only";
import { and, count, desc, eq, inArray, lt, lte, notExists, notInArray, or, sql } from "drizzle-orm";
import { getPaymentMethod } from "@/data/payments";
import { orderConfig } from "@/data/orders";
import { getDb, schema } from "@/server/db";
import type { OrderRow, PaymentRow } from "@/server/db/schema";
import { createOrderId, normalizeOrderId } from "@/lib/orders/order-id";
import { canTransition } from "@/lib/orders/status";
import type { Order, OrderStatus } from "@/lib/orders/types";
import type { OrderQuote } from "@/server/orders/quote";
import { providerFor } from "@/server/payments/provider";
import { deliveryProofUrl } from "@/server/payments/proof-storage";
import { SETTING_KEYS } from "@/lib/settings";
import { wipeOrderLogin } from "@/server/orders/login-vault";
import { takeAutoStock } from "@/server/delivery/stock";
import { LIMITED_SLUG } from "@/data/limiteds";

/**
 * Order domain: create, look up and move orders through the status machine, and record the
 * buyer's "Saya sudah bayar". Server actions (./actions.ts) and later the admin panel and the
 * worker call these — never the database directly.
 */

const { orders, orderEvents, payments } = schema;

export type Actor = "system" | "buyer" | "admin" | "provider";

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export class OrderTransitionError extends Error {
  constructor(
    readonly orderId: string,
    readonly from: OrderStatus | null,
    readonly to: OrderStatus,
  ) {
    super(from ? `Order ${orderId}: ${from} → ${to} is not allowed` : `Order ${orderId} not found`);
  }
}

const graceMs = orderConfig.paymentGraceMinutes * 60_000;

/** Shape database rows for the browser (only what the UI shows). */
export function toOrder(row: OrderRow, payment?: PaymentRow | null): Order {
  return {
    id: row.id,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    claimUntil: new Date(row.expiresAt.getTime() + graceMs).toISOString(),
    isPreorder: row.isPreorder,
    isLimited: row.productSlug === LIMITED_SLUG,
    product: row.productName,
    item: row.itemLabel,
    account: row.account,
    whatsapp: row.whatsapp,
    payment: payment?.payTo?.name ?? getPaymentMethod(row.paymentMethod)?.name ?? row.paymentMethod,
    payTo: payment?.payTo ?? null,
    total: row.total,
    uniqueCode: row.uniqueCode,
    paymentStatus: payment?.status ?? null,
    hasProof: Boolean(payment?.proofPath),
    hasReview: false,
    deliveryProofUrls: row.deliveryProofs.map(deliveryProofUrl),
    adminNote: null,
    group: null,
  };
}

/** The other orders bought in the same checkout, for an order that belongs to a group. */
async function withGroup(db: Db | Tx, order: Order, row: OrderRow): Promise<Order> {
  if (!row.groupId) return order;
  const members = await db
    .select()
    .from(orders)
    .where(eq(orders.groupId, row.groupId))
    .orderBy(orders.createdAt, orders.id);
  const lead = members.find((member) => member.id === row.groupId) ?? row;
  return {
    ...order,
    group: {
      id: row.groupId,
      total: row.groupTotal ?? lead.total,
      uniqueCode: lead.uniqueCode,
      // Lead first, then the others in the order the buyer added them.
      members: [lead, ...members.filter((member) => member.id !== lead.id)].map((member) => ({
        id: member.id,
        account: member.account,
        item: member.itemLabel,
        status: member.status,
        total: member.total,
      })),
    },
  };
}

/** IDs of the other orders in this order's group (none for a normal order). */
async function groupSiblingIds(db: Db | Tx, orderId: string): Promise<string[]> {
  const [row] = await db.select({ groupId: orders.groupId }).from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!row?.groupId) return [];
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.groupId, row.groupId));
  return rows.map((member) => member.id).filter((id) => id !== orderId);
}

async function latestPayment(db: Db | Tx, orderId: string) {
  const [payment] = await db
    .select()
    .from(payments)
    .where(eq(payments.orderId, orderId))
    .orderBy(desc(payments.createdAt))
    .limit(1);
  return payment ?? null;
}

function randomUniqueCode() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return 1 + (bytes[0] % orderConfig.uniqueCodeMax);
}

/** Postgres "unique_violation" — a random order ID or pending total that is already taken. */
function isUniqueViolation(error: unknown) {
  const cause = error instanceof Error && "cause" in error ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23505";
}

/** Other orders have every copy of this Limited item. */
export class ItemTakenError extends Error {}

/** Any number, the same everywhere (with the item): one order at a time counts the copies and takes one. */
const LIMITED_LOCK = 7_426_002;

/** Inside the transaction that creates the order: two buyers can't both get the last copy. */
async function takeLimitedItem(tx: Tx, optionId: string, stock: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(${LIMITED_LOCK}, hashtext(${optionId}))`);
  const [taken] = await tx
    .select({ copies: count() })
    .from(orders)
    .where(
      and(
        eq(orders.productSlug, LIMITED_SLUG),
        eq(orders.optionId, optionId),
        notInArray(orders.status, ["failed", "expired"]),
      ),
    );
  if (taken.copies >= stock) throw new ItemTakenError();
}

/** Unpaid orders past their window must not keep a Limited item until the worker's next round. */
async function expireOverdueHolders(optionId: string) {
  const holders = await getDb()
    .select()
    .from(orders)
    .where(and(eq(orders.productSlug, LIMITED_SLUG), eq(orders.optionId, optionId), eq(orders.status, "pending")));
  for (const holder of holders) {
    if (!shouldExpire(holder, await latestPayment(getDb(), holder.id))) continue;
    try {
      await transitionOrder(holder.id, "expired", { actor: "system", note: "Tidak dibayar sampai batas waktu" });
    } catch (error) {
      if (!(error instanceof OrderTransitionError)) throw error;
    }
  }
}

export async function createOrder(
  { payTo, ...quote }: OrderQuote,
  {
    expiryMinutes = orderConfig.expiryMinutes,
    isPreorder = false,
    autoStock = false,
    login,
    note,
    itemStock = 0,
  }: {
    expiryMinutes?: number;
    isPreorder?: boolean;
    /** Automatic Robux stock: checked again in the transaction (throws NotEnoughStockError). */
    autoStock?: boolean;
    /** Roblox Plus: the encrypted login row for the new order ID (stored in the same transaction). */
    login?: (orderId: string) => typeof schema.orderLogins.$inferInsert;
    /** The buyer's note to the admin (Limited items), kept on the "created" event. */
    note?: string;
    /** Limited items: copies ever offered (throws ItemTakenError when orders have them all). */
    itemStock?: number;
  } = {},
): Promise<Order> {
  const db = getDb();
  const provider = providerFor(quote.paymentMethod, payTo);
  const limitedId = quote.productSlug === LIMITED_SLUG ? quote.optionId : null;
  if (limitedId) await expireOverdueHolders(limitedId);
  // The order ID and unique code are random; on the rare clash with another order, roll again.
  // With 99 possible codes, re-roll generously before giving up.
  for (let attempt = 0; attempt < 20; attempt++) {
    const uniqueCode = randomUniqueCode();
    const id = createOrderId();
    const total = quote.subtotal + quote.fee + uniqueCode;
    try {
      const [row, payment] = await db.transaction(async (tx) => {
        if (autoStock) await takeAutoStock(tx, quote.robuxAmount ?? 0);
        if (limitedId) await takeLimitedItem(tx, limitedId, itemStock);
        const [created] = await tx
          .insert(orders)
          .values({
            id,
            ...quote,
            uniqueCode,
            total,
            isPreorder,
            expiresAt: new Date(Date.now() + expiryMinutes * 60_000),
          })
          .returning();
        const [paymentRow] = await tx
          .insert(payments)
          .values(provider.createPayment({ id, total, uniqueCode }))
          .returning();
        await tx.insert(orderEvents).values({ orderId: id, toStatus: "pending", actor: "buyer", note: note || null });
        if (login) await tx.insert(schema.orderLogins).values(login(id));
        return [created, paymentRow] as const;
      });
      return toOrder(row, payment);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error("Could not allocate a unique order total — too many pending orders with the same price.");
}

/**
 * Several Roblox accounts in one checkout: one order per account, created together, paid with one
 * payment. The first order is the lead (its ID is the group ID, shown to the buyer); only it gets
 * the payment fee and the unique code, so the group total = every subtotal + fee + one code.
 * Every order still has its own payment row (same provider), kept in step by claimPayment and
 * the admin's status change. Returns the lead order with the group attached.
 */
export async function createOrderGroup(
  quotes: OrderQuote[],
  {
    expiryMinutes = orderConfig.expiryMinutes,
    isPreorder = false,
    autoStock = false,
  }: { expiryMinutes?: number; isPreorder?: boolean; autoStock?: boolean } = {},
): Promise<Order> {
  if (quotes.length < 2) throw new Error("A group needs at least two orders");
  const db = getDb();
  const first = quotes[0];
  const provider = providerFor(first.paymentMethod, first.payTo);
  const fee = first.fee;
  const base = quotes.reduce((sum, quote) => sum + quote.subtotal, 0) + fee;
  for (let attempt = 0; attempt < 20; attempt++) {
    const uniqueCode = randomUniqueCode();
    const groupTotal = base + uniqueCode;
    const ids = quotes.map(() => createOrderId());
    const groupId = ids[0];
    const expiresAt = new Date(Date.now() + expiryMinutes * 60_000);
    try {
      const lead = await db.transaction(async (tx) => {
        if (autoStock) {
          await takeAutoStock(
            tx,
            quotes.reduce((sum, quote) => sum + (quote.robuxAmount ?? 0), 0),
          );
        }
        let leadRow: OrderRow | null = null;
        let leadPayment: PaymentRow | null = null;
        // payTo lives on the payment row (the provider above), not on the order.
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for (const [index, { payTo: _payTo, ...quote }] of quotes.entries()) {
          const isLead = index === 0;
          const code = isLead ? uniqueCode : 0;
          const lineFee = isLead ? fee : 0;
          const total = quote.subtotal + lineFee + code;
          const [created] = await tx
            .insert(orders)
            .values({
              ...quote,
              id: ids[index],
              fee: lineFee,
              uniqueCode: code,
              total,
              groupId,
              groupTotal,
              isPreorder,
              expiresAt,
            })
            .returning();
          const [paymentRow] = await tx
            .insert(payments)
            .values(provider.createPayment({ id: ids[index], total, uniqueCode: code }))
            .returning();
          await tx.insert(orderEvents).values({
            orderId: ids[index],
            toStatus: "pending",
            actor: "buyer",
            note: isLead ? `Grup ${quotes.length} akun` : `Bagian dari grup ${groupId}`,
          });
          if (isLead) [leadRow, leadPayment] = [created, paymentRow];
        }
        if (!leadRow) throw new Error("Group without a lead");
        return withGroup(tx, toOrder(leadRow, leadPayment), leadRow);
      });
      return lead;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error("Could not allocate a unique group total — too many pending orders with the same price.");
}

/**
 * After an admin moved a group order out of "pending" (the shared payment was confirmed or
 * rejected), move the group's other pending orders the same way. Orders already moved on are
 * left alone. Returns the IDs that changed.
 */
export async function transitionGroupSiblings(
  orderId: string,
  to: "paid" | "failed",
  by: { adminId?: string; note?: string; buyerNote?: boolean },
): Promise<string[]> {
  const moved: string[] = [];
  for (const id of await groupSiblingIds(getDb(), orderId)) {
    try {
      await transitionOrder(id, to, {
        actor: "admin",
        adminId: by.adminId,
        note: by.note ?? `Ikut pesanan grup ${orderId}`,
        buyerNote: by.buyerNote,
        expectedFrom: "pending",
      });
      moved.push(id);
    } catch (error) {
      if (!(error instanceof OrderTransitionError)) throw error;
    }
  }
  return moved;
}

/**
 * Move an order to a new status, if the status machine allows it. Locks the row so two admins
 * (or the worker and an admin) can't change the same order at once, and logs an order event.
 */
export async function transitionOrder(
  orderId: string,
  to: OrderStatus,
  by: { actor: Actor; adminId?: string; note?: string; buyerNote?: boolean; expectedFrom?: OrderStatus },
): Promise<Order> {
  const [row, payment] = await getDb().transaction(async (tx) => {
    const [current] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    const stale = by.expectedFrom !== undefined && current?.status !== by.expectedFrom;
    if (!current || stale || !canTransition(current.status, to)) {
      throw new OrderTransitionError(orderId, current?.status ?? null, to);
    }
    const now = new Date();
    const [updated] = await tx
      .update(orders)
      .set({
        status: to,
        ...(to === "paid" ? { paidAt: now } : {}),
        ...(to === "completed" ? { completedAt: now, paidAt: current.paidAt ?? now } : {}),
      })
      .where(eq(orders.id, orderId))
      .returning();
    // Keep the payment in step with the order.
    const open = and(eq(payments.orderId, orderId), inArray(payments.status, ["pending", "submitted"]));
    if (to === "expired") {
      await tx.update(payments).set({ status: "expired" }).where(open);
    } else if (to === "paid" || (to === "completed" && current.status === "pending")) {
      await tx
        .update(payments)
        .set({ status: "confirmed", confirmedBy: by.adminId ?? null, confirmedAt: now })
        .where(open);
    } else if (to === "failed" && current.status === "pending") {
      await tx.update(payments).set({ status: "rejected" }).where(open);
    }
    // Delivered Robux leave the store's stock (only if the owner tracks stock; never below 0).
    if (to === "completed" && current.kind === "robux" && current.robuxAmount) {
      await tx
        .update(schema.settings)
        .set({ value: sql`to_jsonb(GREATEST((${schema.settings.value})::text::int - ${current.robuxAmount}, 0))` })
        .where(
          and(eq(schema.settings.key, SETTING_KEYS.robuxStock), sql`jsonb_typeof(${schema.settings.value}) = 'number'`),
        );
    }
    // An admin handling the order by hand stops the delivery bot for it: jobs not yet at Send, and ones the
    // bot gave back (failed, test run), so nobody can start those again after it was sent by hand.
    if (by.actor === "admin" && (to === "processing" || to === "completed" || to === "failed")) {
      await tx
        .update(schema.deliveries)
        .set({ status: "cancelled", finishedAt: now, errorCode: "HANDLED_BY_ADMIN", updatedBy: by.adminId ?? null })
        .where(
          and(
            eq(schema.deliveries.orderId, orderId),
            or(
              inArray(schema.deliveries.status, ["queued", "claimed", "failed"]),
              and(eq(schema.deliveries.status, "needs_check"), eq(schema.deliveries.dryRun, true)),
            ),
          ),
        );
    }
    await tx.insert(orderEvents).values({
      orderId,
      fromStatus: current.status,
      toStatus: to,
      actor: by.actor,
      adminId: by.adminId,
      note: by.note,
      buyerNote: Boolean(by.note && by.buyerNote),
    });
    return [updated, await latestPayment(tx, orderId)] as const;
  });
  // A finished order no longer needs the buyer's Roblox login (Roblox Plus): forget it at once.
  if (to === "completed" || to === "failed" || to === "expired") {
    await wipeOrderLogin(orderId).catch((error: unknown) => console.error("[orders] login wipe failed", orderId, error));
  }
  return toOrder(row, payment);
}

/** The delivery bot takes a paid order: "Diproses". The caller holds the order row locked (`tx`). */
export async function startBotProcessing(tx: Pick<Db, "update" | "insert">, orderId: string): Promise<boolean> {
  return botMove(tx, orderId, "paid", "processing", "Bot mengambil pesanan ini");
}

/**
 * The delivery bot gives up and nothing was sent: back to "Dibayar", so an admin sees it waiting. Keeps
 * the original `paid_at` (revenue date). False = the order moved on meanwhile.
 */
export async function returnToPaid(tx: Pick<Db, "update" | "insert">, orderId: string): Promise<boolean> {
  return botMove(tx, orderId, "processing", "paid", "Bot tidak berhasil mengirim, perlu diproses admin");
}

async function botMove(
  tx: Pick<Db, "update" | "insert">,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  note: string,
) {
  const [row] = await tx
    .update(orders)
    .set({ status: to })
    .where(and(eq(orders.id, orderId), eq(orders.status, from)))
    .returning({ id: orders.id });
  if (!row) return false;
  await tx.insert(orderEvents).values({ orderId, fromStatus: from, toStatus: to, actor: "system", note });
  return true;
}

/**
 * A pending order expires once the payment window and the grace period have passed — unless the
 * buyer already said they paid: then an admin has to check the money first (never auto-expire a
 * possibly paid order).
 */
function shouldExpire(row: OrderRow, payment: PaymentRow | null) {
  return row.status === "pending" && payment?.status !== "submitted" && row.expiresAt.getTime() + graceMs <= Date.now();
}

/**
 * Check Order lookup: the ID and the WhatsApp number must both match, so an ID alone
 * reveals nothing. An order past its window is expired on the spot (the worker in roadmap
 * step 6 also does this in the background).
 */
export async function findOrder(rawId: string, whatsapp: string): Promise<Order | null> {
  const id = normalizeOrderId(rawId);
  if (!id) return null;
  const db = getDb();
  const [row] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.whatsapp, whatsapp)))
    .limit(1);
  if (!row) return null;
  const payment = await latestPayment(db, row.id);
  if (shouldExpire(row, payment)) {
    try {
      return await transitionOrder(row.id, "expired", { actor: "system", note: "Tidak dibayar sampai batas waktu" });
    } catch (error) {
      // Someone else changed it at the same moment (e.g. admin marked it paid) — show that instead.
      if (!(error instanceof OrderTransitionError)) throw error;
      return findOrder(id, whatsapp);
    }
  }
  const order = await withGroup(db, toOrder(row, payment), row);
  if (order.status === "failed" || order.status === "completed")
    order.adminNote = await adminNote(db, row.id, order.status);
  return order;
}

/** The note an admin wrote for the buyer when failing or completing the order. Other notes stay private. */
async function adminNote(db: Db, orderId: string, status: "failed" | "completed") {
  const [event] = await db
    .select({ note: orderEvents.note })
    .from(orderEvents)
    .where(
      and(
        eq(orderEvents.orderId, orderId),
        eq(orderEvents.toStatus, status),
        eq(orderEvents.actor, "admin"),
        // Older "completed" notes were written as admin-only.
        status === "failed" ? undefined : eq(orderEvents.buyerNote, true),
      ),
    )
    .orderBy(desc(orderEvents.id))
    .limit(1);
  return event?.note?.trim() || null;
}

export type ClaimError = "notFound" | "notPending" | "tooLate";

/**
 * The buyer pressed "Saya sudah bayar" (optionally with a screenshot). The order stays pending —
 * only an admin (or later a gateway webhook) moves it to paid — but the payment becomes
 * "submitted" so the admin sees it and the order no longer auto-expires.
 * Needs the order ID and WhatsApp number, like the lookup.
 */
export async function claimPayment(
  rawId: string,
  whatsapp: string,
  proofPath: string | null,
): Promise<{ ok: true; order: Order; firstClaim: boolean } | { ok: false; error: ClaimError }> {
  const id = normalizeOrderId(rawId);
  if (!id) return { ok: false, error: "notFound" };
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.whatsapp, whatsapp)))
      .for("update");
    if (!row) return { ok: false, error: "notFound" } as const;
    const payment = await latestPayment(tx, id);
    if (row.status !== "pending" || !payment || !["pending", "submitted"].includes(payment.status)) {
      return { ok: false, error: "notPending" } as const;
    }
    if (payment.status === "pending" && row.expiresAt.getTime() + graceMs <= Date.now()) {
      return { ok: false, error: "tooLate" } as const;
    }
    const now = new Date();
    const [updated] = await tx
      .update(payments)
      .set({
        status: "submitted",
        ...(proofPath ? { proofPath, proofUploadedAt: now } : {}),
      })
      .where(eq(payments.id, payment.id))
      .returning();
    await tx.insert(orderEvents).values({
      orderId: id,
      fromStatus: "pending",
      toStatus: "pending",
      actor: "buyer",
      note: proofPath ? "Dengan bukti transfer" : "Tanpa bukti transfer",
    });
    // A group is one payment: the other orders of the group are "submitted" too (same screenshot).
    for (const siblingId of await groupSiblingIds(tx, id)) {
      const [sibling] = await tx.select().from(orders).where(eq(orders.id, siblingId)).for("update");
      const siblingPayment = sibling?.status === "pending" ? await latestPayment(tx, siblingId) : null;
      if (!siblingPayment || !["pending", "submitted"].includes(siblingPayment.status)) continue;
      await tx
        .update(payments)
        .set({ status: "submitted", ...(proofPath ? { proofPath, proofUploadedAt: now } : {}) })
        .where(eq(payments.id, siblingPayment.id));
      await tx.insert(orderEvents).values({
        orderId: siblingId,
        fromStatus: "pending",
        toStatus: "pending",
        actor: "buyer",
        note: `Sudah bayar lewat grup ${row.groupId ?? id}`,
      });
    }
    // firstClaim: only the first "Saya sudah bayar" pings the team (adding a screenshot later doesn't).
    return {
      ok: true,
      order: await withGroup(tx, toOrder(row, updated), row),
      firstClaim: payment.status === "pending",
    } as const;
  });
}

/**
 * Worker job: expire every unpaid order past its window + grace, except those whose buyer said
 * they paid (an admin must check those). Returns how many were expired.
 */
export async function expireOverdueOrders(limit = 200): Promise<number> {
  const cutoff = new Date(Date.now() - graceMs);
  const candidates = await getDb()
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.status, "pending"),
        lt(orders.expiresAt, cutoff),
        notExists(
          getDb()
            .select({ one: sql`1` })
            .from(payments)
            .where(and(eq(payments.orderId, orders.id), eq(payments.status, "submitted"))),
        ),
      ),
    )
    .limit(limit);
  let expired = 0;
  for (const { id } of candidates) {
    try {
      await transitionOrder(id, "expired", { actor: "system", note: "Tidak dibayar sampai batas waktu" });
      expired++;
    } catch (error) {
      // Changed meanwhile (paid by an admin, or the buyer pressed "Saya sudah bayar"): leave it.
      if (!(error instanceof OrderTransitionError)) throw error;
    }
  }
  return expired;
}

/** What a team notification shows about an order (Roblox account for delivery; no WhatsApp number). */
export async function getOrderSummary(orderId: string) {
  const [row] = await getDb().select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!row) return null;
  const payment = await latestPayment(getDb(), orderId);
  return {
    id: row.id,
    status: row.status,
    isPreorder: row.isPreorder,
    kind: row.kind,
    item: row.itemLabel.id,
    productName: row.productName,
    robuxAmount: row.robuxAmount,
    robuxMethod: row.robuxMethod,
    // The buyer's Roblox account (needed by the team to deliver). No WhatsApp number.
    account: row.account,
    robloxUserId: row.robloxUserId,
    robloxDisplayName: row.robloxDisplayName,
    subtotal: row.subtotal + row.fee,
    uniqueCode: row.uniqueCode,
    total: row.total,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    hasProof: Boolean(payment?.proofPath),
    paymentStatus: payment?.status ?? null,
    paymentName: payment?.payTo?.name ?? null,
    /** Group: lead ID, number of accounts and the amount paid for all of them. */
    group: row.groupId
      ? {
          id: row.groupId,
          size: await getDb().$count(orders, eq(orders.groupId, row.groupId)),
          total: row.groupTotal ?? row.total,
        }
      : null,
  };
}

/** Which completed order of the store this is (1 = the first one ever), for the Discord vouch. */
export async function getCompletedNumber(completedAt: string): Promise<number> {
  return getDb().$count(orders, and(eq(orders.status, "completed"), lte(orders.completedAt, new Date(completedAt))));
}
