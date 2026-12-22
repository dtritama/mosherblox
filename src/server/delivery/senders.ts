import "server-only";
import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, ne, or, sql, sum } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { SenderAccountRow } from "@/server/db/schema";
import {
  MIN_PART,
  SENT_WINDOW_MONTH_MS,
  limitDayStart,
  nextDailyReset,
  sureCapacity,
  type SenderRefusal,
  type SenderState,
} from "@/lib/delivery/senders";
import { checkSenderCookie, openCookie, sealCookie } from "@/server/delivery/sender-cookie";

/**
 * Sender accounts (the Roblox accounts that send) — database side of lib/delivery/senders.ts:
 * what each sent recently, cookie checks (login + balance), and marking an account after Roblox
 * refused it.
 */

const { deliveries, deliveryAgents, deliveryParts, senderAccounts } = schema;

/** The database, or a transaction (then every read stays on its connection). */
export type DbReader = Pick<ReturnType<typeof getDb>, "select" | "execute">;

/** A cookie-checked balance older than this is refreshed by the worker. */
export const BALANCE_FRESH_MS = 3 * 60_000;

/**
 * Robux each account sent this Roblox day (since 07:00 WIB) and in the last 30 days. Counts proven
 * sends and, to be safe, what may have been sent (still `sending`, or `needs_check` after Send).
 */
export async function sentTotals(ids: string[], now = new Date(), db: DbReader = getDb()) {
  const totals = new Map<string, { day: number; month: number }>();
  if (ids.length === 0) return totals;
  const dayStart = limitDayStart(now);
  const monthStart = new Date(now.getTime() - SENT_WINDOW_MONTH_MS);
  // Raw SQL has no column type to convert a Date with: pass it as ISO text.
  const day = sql`${dayStart.toISOString()}::timestamptz`;
  const maybe = sql<number>`coalesce(${deliveries.partAmount}, ${deliveries.amount})`;
  const [sent, maybeSent] = await Promise.all([
    db
      .select({
        id: deliveryParts.senderAccountId,
        day: sum(sql`case when ${deliveryParts.sentAt} >= ${day} then ${deliveryParts.amount} else 0 end`).mapWith(
          Number,
        ),
        month: sum(deliveryParts.amount).mapWith(Number),
      })
      .from(deliveryParts)
      .where(and(inArray(deliveryParts.senderAccountId, ids), gte(deliveryParts.sentAt, monthStart)))
      .groupBy(deliveryParts.senderAccountId),
    db
      .select({
        id: deliveries.senderAccountId,
        day: sum(sql`case when ${deliveries.sendingAt} >= ${day} then ${maybe} else 0 end`).mapWith(Number),
        month: sum(maybe).mapWith(Number),
      })
      .from(deliveries)
      .where(
        and(
          inArray(deliveries.senderAccountId, ids),
          inArray(deliveries.status, ["sending", "needs_check"]),
          eq(deliveries.dryRun, false),
          gte(deliveries.sendingAt, monthStart),
        ),
      )
      .groupBy(deliveries.senderAccountId),
  ]);
  for (const row of [...sent, ...maybeSent]) {
    if (!row.id) continue;
    const before = totals.get(row.id) ?? { day: 0, month: 0 };
    totals.set(row.id, { day: before.day + (row.day ?? 0), month: before.month + (row.month ?? 0) });
  }
  return totals;
}

/**
 * Robux the OTHER online phones can add to a split order right now: all their accounts (every phone
 * script switches accounts), minus what it is already sending and what earlier split orders still wait for.
 */
export async function otherPhonesRoom(agentId: string, onlineSince: Date, now = new Date()): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ sender: senderAccounts })
    .from(senderAccounts)
    .innerJoin(deliveryAgents, eq(deliveryAgents.id, senderAccounts.agentId))
    .where(
      and(
        ne(deliveryAgents.id, agentId),
        eq(deliveryAgents.enabled, true),
        isNull(deliveryAgents.pausedAt),
        gte(deliveryAgents.lastSeenAt, onlineSince),
      ),
    );
  if (rows.length === 0) return 0;
  const [states, busy, [promised]] = await Promise.all([
    withTotals(
      rows.map((row) => row.sender),
      now,
    ),
    db
      .select({ id: deliveries.senderAccountId, robux: sum(deliveries.partAmount).mapWith(Number) })
      .from(deliveries)
      .where(inArray(deliveries.status, ["claimed", "sending"]))
      .groupBy(deliveries.senderAccountId),
    db
      .select({ robux: sum(sql`${deliveries.amount} - ${deliveries.sentAmount}`).mapWith(Number) })
      .from(deliveries)
      .where(and(eq(deliveries.status, "queued"), gt(deliveries.sentAmount, 0))),
  ]);
  const inUse = new Map(busy.map((row) => [row.id, row.robux ?? 0]));
  const room = states.reduce((total, sender) => {
    const free = sureCapacity(sender, now) - (inUse.get(sender.id) ?? 0);
    return free >= MIN_PART ? total + free : total;
  }, 0);
  return Math.max(0, room - (promised?.robux ?? 0));
}

/** The accounts logged in on this agent's phone, with what they sent recently. */
export async function sendersForAgent(agentId: string, now = new Date()): Promise<SenderState[]> {
  const rows = await getDb().select().from(senderAccounts).where(eq(senderAccounts.agentId, agentId));
  return withTotals(rows, now);
}

export async function withTotals(
  rows: SenderAccountRow[],
  now = new Date(),
  db: DbReader = getDb(),
): Promise<SenderState[]> {
  const totals = await sentTotals(
    rows.map((row) => row.id),
    now,
    db,
  );
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    robloxUserId: row.robloxUserId,
    enabled: row.enabled,
    balance: row.balance,
    dailyLimit: row.dailyLimit,
    monthlyLimit: row.monthlyLimit,
    sentDay: totals.get(row.id)?.day ?? 0,
    sentMonth: totals.get(row.id)?.month ?? 0,
    limitedUntil: row.limitedUntil,
    cookieStatus: row.cookieStatus,
    signedOut: row.signedOutAt !== null,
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

/**
 * The phone looked at Roblox's "Switch accounts" list: these of its accounts can't be used, the
 * others can (again). Skipped until the phone reports otherwise.
 */
export async function noteSignedOut(agentId: string, usernames: string[]) {
  const names = usernames.map((name) => name.toLowerCase());
  const listed = names.length > 0 ? inArray(sql`lower(${senderAccounts.username})`, names) : sql`false`;
  await getDb()
    .update(senderAccounts)
    .set({ signedOutAt: sql`case when ${listed} then now() else null end` })
    .where(
      and(
        eq(senderAccounts.agentId, agentId),
        sql`(${listed}) is distinct from (${senderAccounts.signedOutAt} is not null)`,
      ),
    );
}

/** Sent without a balance read afterwards: count it off until the next cookie check. */
export async function spendSenderBalance(id: string, amount: number) {
  await getDb()
    .update(senderAccounts)
    .set({ balance: sql`greatest(${senderAccounts.balance} - ${amount}, 0)` })
    .where(and(eq(senderAccounts.id, id), isNotNull(senderAccounts.balance)));
}

/** The account's balance from Roblox right now (needs a working cookie), or null. */
export async function liveSenderBalance(id: string): Promise<number | null> {
  const db = getDb();
  const [row] = await db.select().from(senderAccounts).where(eq(senderAccounts.id, id)).limit(1);
  if (!row?.cookie) return null;
  const startedAt = new Date();
  if ((await refreshSender(row)) !== "ok") return null;
  const [fresh] = await db
    .select({ balance: senderAccounts.balance, balanceAt: senderAccounts.balanceAt })
    .from(senderAccounts)
    .where(eq(senderAccounts.id, id))
    .limit(1);
  // Roblox answered the login check but not the balance: the stored one is old.
  return fresh?.balanceAt && fresh.balanceAt >= startedAt ? fresh.balance : null;
}

/** Roblox refused because of this account: rest it (limit) or remember its balance (too low). */
export async function markSenderRefusal(id: string, refusal: SenderRefusal, balance: number | null) {
  const now = new Date();
  // Until the next daily reset. (A monthly limit is simply refused again then and rests another day.)
  await getDb()
    .update(senderAccounts)
    .set(
      refusal === "SENDER_LIMIT"
        ? {
            limitedUntil: nextDailyReset(now),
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
