import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { orderConfig } from "@/data/orders";
import { computeAutoStock, totalRoom, type AutoStock } from "@/lib/delivery/stock";
import { getDb, schema } from "@/server/db";
import { withTotals, type DbReader } from "@/server/delivery/senders";

/** Automatic Robux stock — database side of lib/delivery/stock.ts. */

const { deliveries, deliveryAgents, orders, payments, senderAccounts } = schema;

/** Any number, the same everywhere: one order at a time looks at the stock and takes from it. */
const STOCK_LOCK = 7_426_001;

/** Accounts on a switched-on phone. A phone that is offline for a moment still counts: its orders wait for it. */
async function usableSenders(now: Date, db: DbReader) {
  const rows = await db
    .select({ sender: senderAccounts })
    .from(senderAccounts)
    .innerJoin(deliveryAgents, eq(deliveryAgents.id, senderAccounts.agentId))
    .where(and(eq(senderAccounts.enabled, true), eq(deliveryAgents.enabled, true)));
  return withTotals(
    rows.map((row) => row.sender),
    now,
    db,
  );
}

export async function getAutoStock(db: DbReader = getDb()): Promise<AutoStock> {
  const now = new Date();
  const senders = await usableSenders(now, db);
  const rows = await db
    .select({
      amount: orders.robuxAmount,
      status: orders.status,
      expiresAt: orders.expiresAt,
      claimed: sql<boolean>`exists (select 1 from ${payments} where ${payments.orderId} = ${orders.id} and ${payments.status} = 'submitted')`,
      jobStatus: deliveries.status,
      sentAmount: deliveries.sentAmount,
      partAmount: deliveries.partAmount,
      dryRun: deliveries.dryRun,
    })
    .from(orders)
    .leftJoin(deliveries, eq(deliveries.orderId, orders.id))
    .where(
      and(
        eq(orders.kind, "robux"),
        eq(orders.robuxMethod, "send-username"),
        inArray(orders.status, ["pending", "paid", "processing"]),
      ),
    );
  const graceMs = orderConfig.paymentGraceMinutes * 60_000;
  const open = rows
    .filter((row) => {
      // Not paid yet: held for the buyer until the payment time is over.
      if (row.status === "pending") return row.claimed || row.expiresAt.getTime() + graceMs > now.getTime();
      // Processing without a job: an admin is sending it by hand.
      return row.status === "paid" || row.jobStatus !== null;
    })
    .map((row) => ({
      amount: row.amount ?? 0,
      job: row.jobStatus
        ? {
            status: row.jobStatus,
            sentAmount: row.sentAmount ?? 0,
            partAmount: row.partAmount,
            dryRun: row.dryRun ?? false,
          }
        : null,
    }));
  return computeAutoStock(senders, open, now);
}

/**
 * Robux the accounts can send in total right now, to explain why a big order waits. Null = can't say
 * (no accounts set up, or one with an unknown balance).
 */
export async function sendableNow(): Promise<number | null> {
  const now = new Date();
  const senders = await usableSenders(now, getDb());
  if (senders.length === 0 || senders.some((sender) => sender.balance === null)) return null;
  return totalRoom(senders, now);
}

export class NotEnoughStockError extends Error {}

/** Inside the transaction that creates the order(s): two buyers can't both take the last Robux. */
export async function takeAutoStock(tx: DbReader, robux: number) {
  await tx.execute(sql`select pg_advisory_xact_lock(${STOCK_LOCK})`);
  if (robux > (await getAutoStock(tx)).stock) throw new NotEnoughStockError();
}
