import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, lt, or, sql, sum } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { SenderAccountRow } from "@/server/db/schema";
import {
  SENDER_LIMIT_REST_MS,
  SENT_WINDOW_DAY_MS,
  SENT_WINDOW_MONTH_MS,
  type SenderRefusal,
  type SenderState,
} from "@/lib/delivery/senders";
import { checkSenderCookie, openCookie, sealCookie } from "@/server/delivery/sender-cookie";

/**
 * Sender accounts (the Roblox accounts that send) — database side of lib/delivery/senders.ts:
 * what each sent recently, cookie checks (login + balance), and marking an account after Roblox
 * refused it.
 */

const { deliveries, senderAccounts } = schema;

/** A cookie-checked balance older than this is refreshed by the worker. */
export const BALANCE_FRESH_MS = 3 * 60_000;

/**
 * Robux each account sent in the last 24 hours and 30 days. Counts sent jobs and, to be safe, jobs
 * that may have been sent (still `sending`, or `needs_check` after Send was tapped).
 */
export async function sentTotals(ids: string[], now = new Date()) {
  const totals = new Map<string, { day: number; month: number }>();
  if (ids.length === 0) return totals;
  const at = sql`coalesce(${deliveries.sendingAt}, ${deliveries.finishedAt})`;
  // Raw SQL has no column type to convert a Date with: pass timestamps as ISO text.
  const dayStart = sql`${new Date(now.getTime() - SENT_WINDOW_DAY_MS).toISOString()}::timestamptz`;
  const monthStart = sql`${new Date(now.getTime() - SENT_WINDOW_MONTH_MS).toISOString()}::timestamptz`;
  const rows = await getDb()
    .select({
      id: deliveries.senderAccountId,
      day: sum(sql`case when ${at} >= ${dayStart} then ${deliveries.amount} else 0 end`).mapWith(Number),
      month: sum(deliveries.amount).mapWith(Number),
    })
    .from(deliveries)
    .where(
      and(
        inArray(deliveries.senderAccountId, ids),
        or(
          inArray(deliveries.status, ["sent", "sending"]),
          and(eq(deliveries.status, "needs_check"), isNotNull(deliveries.sendingAt)),
        ),
        gte(at, monthStart),
      ),
    )
    .groupBy(deliveries.senderAccountId);
  for (const row of rows) if (row.id) totals.set(row.id, { day: row.day ?? 0, month: row.month ?? 0 });
  return totals;
}

/** The accounts logged in on this agent's phone, with what they sent recently. */
export async function sendersForAgent(agentId: string, now = new Date()): Promise<SenderState[]> {
  const rows = await getDb().select().from(senderAccounts).where(eq(senderAccounts.agentId, agentId));
  return withTotals(rows, now);
}

export async function withTotals(rows: SenderAccountRow[], now = new Date()): Promise<SenderState[]> {
  const totals = await sentTotals(
    rows.map((row) => row.id),
    now,
  );
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    enabled: row.enabled,
    balance: row.balance,
    dailyLimit: row.dailyLimit,
    monthlyLimit: row.monthlyLimit,
    sentDay: totals.get(row.id)?.day ?? 0,
    sentMonth: totals.get(row.id)?.month ?? 0,
    limitedUntil: row.limitedUntil,
    cookieStatus: row.cookieStatus,
  }));
}

/** The agent reported the balance of the account it is logged in on. */
export async function noteSenderBalance(
  where: { id: string } | { agentId: string; username: string },
  balance: number,
) {
  await getDb()
    .update(senderAccounts)
    .set({ balance, balanceAt: new Date() })
    .where(
      "id" in where
        ? eq(senderAccounts.id, where.id)
        : and(
            eq(senderAccounts.agentId, where.agentId),
            sql`lower(${senderAccounts.username}) = lower(${where.username})`,
          ),
    );
}

/** Roblox refused because of this account: rest it (limit) or remember its balance (too low). */
export async function markSenderRefusal(id: string, refusal: SenderRefusal, balance: number | null) {
  const now = new Date();
  await getDb()
    .update(senderAccounts)
    .set(
      refusal === "SENDER_LIMIT"
        ? {
            limitedUntil: new Date(now.getTime() + SENDER_LIMIT_REST_MS),
            limitReason: "Roblox: batas kirim akun ini tercapai",
          }
        : { ...(balance !== null ? { balance, balanceAt: now } : {}) },
    )
    .where(eq(senderAccounts.id, id));
}

export type CookieRefresh = "ok" | "invalid" | "error" | "noCookie" | "noKey";

/** Logs in with the stored cookie: account, balance, cookie still valid. Keeps a rotated cookie. */
export async function refreshSender(row: SenderAccountRow): Promise<CookieRefresh> {
  if (!row.cookie) return "noCookie";
  const cookie = openCookie(row.cookie);
  const now = new Date();
  const db = getDb();
  if (!cookie) {
    await db
      .update(senderAccounts)
      .set({ cookieStatus: "invalid", cookieCheckedAt: now })
      .where(eq(senderAccounts.id, row.id));
    return "noKey";
  }
  const result = await checkSenderCookie(cookie);
  if (!result.ok) {
    await db
      .update(senderAccounts)
      .set({ cookieStatus: result.status, cookieCheckedAt: now })
      .where(eq(senderAccounts.id, row.id));
    return result.status;
  }
  await db
    .update(senderAccounts)
    .set({
      cookieStatus: "ok",
      cookieCheckedAt: now,
      robloxUserId: result.userId,
      // Roblox's spelling; a rename shows up here too.
      username: result.username,
      ...(result.balance !== null ? { balance: result.balance, balanceAt: now } : {}),
      ...(result.rotated ? { cookie: sealCookie(result.rotated) } : {}),
    })
    .where(eq(senderAccounts.id, row.id));
  return "ok";
}

/** Worker: refresh enabled accounts with a cookie whose check is older than BALANCE_FRESH_MS. */
export async function refreshDueSenders(): Promise<{ checked: number; invalid: string[] }> {
  const due = await getDb()
    .select()
    .from(senderAccounts)
    .where(
      and(
        eq(senderAccounts.enabled, true),
        isNotNull(senderAccounts.cookie),
        or(
          isNull(senderAccounts.cookieCheckedAt),
          lt(senderAccounts.cookieCheckedAt, new Date(Date.now() - BALANCE_FRESH_MS)),
        ),
      ),
    );
  const invalid: string[] = [];
  for (const row of due) {
    const result = await refreshSender(row);
    // Newly broken: worth one ping (not every minute).
    if ((result === "invalid" || result === "noKey") && row.cookieStatus !== "invalid") invalid.push(row.username);
  }
  return { checked: due.length, invalid };
}
