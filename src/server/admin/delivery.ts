import "server-only";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, min, sql, sum } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { senderBlock, senderCapacity } from "@/lib/delivery/senders";
import type { DeliveryConfig } from "@/lib/delivery/config";
import type { DeliveryRun } from "@/lib/delivery/timings";
import type { DeliveryStatus } from "@/lib/delivery/status";
import { cookieVaultReady } from "@/server/delivery/sender-cookie";
import { sendableNow } from "@/server/delivery/stock";
import { withTotals } from "@/server/delivery/senders";
import { AGENT_ONLINE_SECONDS, getDeliveryConfig } from "@/server/delivery/service";

/** Read model for /admin/delivery ("Auto-kirim"). Fresh on every visit: it is a live control panel. */

const { deliveries, deliveryAgents, deliveryParts, senderAccounts, senderGroups } = schema;

export interface AdminAgent {
  id: string;
  name: string;
  enabled: boolean;
  online: boolean;
  lastSeenAt: string | null;
  pausedAt: string | null;
  pauseReason: string | null;
  failStreak: number;
  /** Account the phone said it is logged in on. */
  senderUsername: string | null;
  appVersion: string | null;
  sentToday: number;
  robuxToday: number;
}

export interface AdminSender {
  id: string;
  username: string;
  robloxUserId: number | null;
  agentId: string | null;
  groupId: string | null;
  enabled: boolean;
  hasCookie: boolean;
  cookieStatus: string | null;
  cookieCheckedAt: string | null;
  balance: number | null;
  balanceAt: string | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  sentDay: number;
  sentMonth: number;
  limitedUntil: string | null;
  limitReason: string | null;
  /** Biggest job it can take now (null = no known cap). */
  capacity: number | null;
  block: "disabled" | "limited" | "cookie" | "signedOut" | "noPhone" | null;
}

export interface AdminSenderGroup {
  id: string;
  name: string;
}

export interface AdminDeliveryJob {
  id: string;
  orderId: string;
  status: DeliveryStatus;
  account: string;
  amount: number;
  /** Robux already sent (several accounts can share one order). */
  sentAmount: number;
  /** What the phone holding it sends now; null = not taken. */
  partAmount: number | null;
  attempts: number;
  agentName: string | null;
  senderUsername: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  hasShot: boolean;
  /** Send was tapped at least once: the Robux may have left (check before sending again). */
  reachedSend: boolean;
  queuedAt: string;
  finishedAt: string | null;
  /** Waiting for more than all sender accounts can send now: what they can send. Null = not the case. */
  onlyCanSend: number | null;
}

export interface DeliveryOverview {
  config: DeliveryConfig;
  vaultReady: boolean;
  queue: {
    waiting: number;
    oldestWaitingAt: string | null;
    working: number;
    needsAdmin: number;
    sentToday: number;
    robuxToday: number;
    /** Robux sent in the last 3 hours, for "the balance lasts about…". */
    robuxLast3h: number;
  };
  agents: AdminAgent[];
  senders: AdminSender[];
  senderGroups: AdminSenderGroup[];
  /** failed + needs_check: an admin decides. */
  problems: AdminDeliveryJob[];
  /** Latest jobs, any status. */
  recent: AdminDeliveryJob[];
  /** Waiting orders bigger than what all sender accounts can send now (oldest first, max 20). */
  tooBig: AdminDeliveryJob[];
}

/** Midnight WIB today. */
function wibToday(now: Date) {
  const wib = 7 * 60 * 60_000;
  const local = new Date(now.getTime() + wib);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - wib);
}

const jobColumns = {
  id: deliveries.id,
  orderId: deliveries.orderId,
  status: deliveries.status,
  account: deliveries.account,
  amount: deliveries.amount,
  sentAmount: deliveries.sentAmount,
  partAmount: deliveries.partAmount,
  attempts: deliveries.attempts,
  agentName: deliveryAgents.name,
  senderUsername: senderAccounts.username,
  errorCode: deliveries.errorCode,
  errorMessage: deliveries.errorMessage,
  screenshot: deliveries.screenshot,
  sendingAt: deliveries.sendingAt,
  queuedAt: deliveries.queuedAt,
  finishedAt: deliveries.finishedAt,
};

function jobsQuery() {
  return getDb()
    .select(jobColumns)
    .from(deliveries)
    .leftJoin(deliveryAgents, eq(deliveryAgents.id, deliveries.agentId))
    .leftJoin(senderAccounts, eq(senderAccounts.id, deliveries.senderAccountId));
}

const toJob = (
  row: Awaited<ReturnType<typeof jobsQuery>>[number],
  canSend: number | null = null,
): AdminDeliveryJob => ({
  id: row.id,
  orderId: row.orderId,
  status: row.status,
  account: row.account,
  amount: row.amount,
  sentAmount: row.sentAmount,
  partAmount: row.partAmount,
  attempts: row.attempts,
  agentName: row.agentName,
  senderUsername: row.senderUsername,
  errorCode: row.errorCode,
  errorMessage: row.errorMessage,
  hasShot: Boolean(row.screenshot),
  reachedSend: row.sendingAt !== null,
  queuedAt: row.queuedAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
  onlyCanSend: canSend !== null && row.status === "queued" && row.amount - row.sentAmount > canSend ? canSend : null,
});

export async function getDeliveryOverview(): Promise<DeliveryOverview> {
  const db = getDb();
  const now = new Date();
  const today = wibToday(now);
  const threeHoursAgo = new Date(now.getTime() - 3 * 3_600_000);
  const sentToday = and(eq(deliveries.status, "sent"), gte(deliveries.finishedAt, today));

  const [
    config,
    [queued],
    [working],
    [needsAdmin],
    [doneToday],
    [robuxSent],
    agentRows,
    perAgent,
    senderRows,
    groupRows,
    problems,
    recent,
  ] = await Promise.all([
    getDeliveryConfig(),
    db
      .select({ n: count(), oldest: min(deliveries.queuedAt) })
      .from(deliveries)
      .where(eq(deliveries.status, "queued")),
    db
      .select({ n: count() })
      .from(deliveries)
      .where(inArray(deliveries.status, ["claimed", "sending"])),
    db
      .select({ n: count() })
      .from(deliveries)
      .where(inArray(deliveries.status, ["failed", "needs_check"])),
    db.select({ n: count() }).from(deliveries).where(sentToday),
    db
      .select({
        today: sum(
          sql`case when ${deliveryParts.sentAt} >= ${today.toISOString()}::timestamptz then ${deliveryParts.amount} else 0 end`,
        ).mapWith(Number),
        last3h: sum(
          sql`case when ${deliveryParts.sentAt} >= ${threeHoursAgo.toISOString()}::timestamptz then ${deliveryParts.amount} else 0 end`,
        ).mapWith(Number),
      })
      .from(deliveryParts)
      .where(gte(deliveryParts.sentAt, today < threeHoursAgo ? today : threeHoursAgo)),
    db.select().from(deliveryAgents).orderBy(asc(deliveryAgents.createdAt)),
    db
      .select({ id: deliveryParts.agentId, n: count(), robux: sum(deliveryParts.amount).mapWith(Number) })
      .from(deliveryParts)
      .where(and(gte(deliveryParts.sentAt, today), isNotNull(deliveryParts.agentId)))
      .groupBy(deliveryParts.agentId),
    db.select().from(senderAccounts).orderBy(asc(senderAccounts.createdAt)),
    // Newest first: today's accounts are the ones being switched.
    db
      .select({ id: senderGroups.id, name: senderGroups.name })
      .from(senderGroups)
      .orderBy(desc(senderGroups.createdAt)),
    jobsQuery()
      .where(inArray(deliveries.status, ["failed", "needs_check"]))
      .orderBy(asc(deliveries.queuedAt))
      .limit(100),
    jobsQuery().orderBy(desc(deliveries.updatedAt)).limit(15),
  ]);

  const onlineSince = now.getTime() - AGENT_ONLINE_SECONDS * 1000;
  const agentStats = new Map(perAgent.map((row) => [row.id, row]));
  const [states, canSend] = await Promise.all([withTotals(senderRows, now), sendableNow()]);
  const tooBig =
    canSend === null
      ? []
      : await jobsQuery()
          .where(
            and(eq(deliveries.status, "queued"), gt(sql`${deliveries.amount} - ${deliveries.sentAmount}`, canSend)),
          )
          .orderBy(asc(deliveries.queuedAt))
          .limit(20);

  return {
    config,
    vaultReady: cookieVaultReady(),
    queue: {
      waiting: queued?.n ?? 0,
      oldestWaitingAt: queued?.oldest ? new Date(queued.oldest).toISOString() : null,
      working: working?.n ?? 0,
      needsAdmin: needsAdmin?.n ?? 0,
      sentToday: doneToday?.n ?? 0,
      robuxToday: robuxSent?.today ?? 0,
      robuxLast3h: robuxSent?.last3h ?? 0,
    },
    agents: agentRows.map((agent) => ({
      id: agent.id,
      name: agent.name,
      enabled: agent.enabled,
      online: agent.enabled && !!agent.lastSeenAt && agent.lastSeenAt.getTime() >= onlineSince,
      lastSeenAt: agent.lastSeenAt?.toISOString() ?? null,
      pausedAt: agent.pausedAt?.toISOString() ?? null,
      pauseReason: agent.pauseReason,
      failStreak: agent.failStreak,
      senderUsername: agent.senderUsername,
      appVersion: agent.appVersion,
      sentToday: agentStats.get(agent.id)?.n ?? 0,
      robuxToday: agentStats.get(agent.id)?.robux ?? 0,
    })),
    senders: senderRows.map((row, index) => {
      const state = states[index];
      const capacity = senderCapacity(state, now);
      return {
        id: row.id,
        username: row.username,
        robloxUserId: row.robloxUserId,
        agentId: row.agentId,
        groupId: row.groupId,
        enabled: row.enabled,
        hasCookie: Boolean(row.cookie),
        cookieStatus: row.cookieStatus,
        cookieCheckedAt: row.cookieCheckedAt?.toISOString() ?? null,
        balance: row.balance,
        balanceAt: row.balanceAt?.toISOString() ?? null,
        dailyLimit: row.dailyLimit,
        monthlyLimit: row.monthlyLimit,
        sentDay: state.sentDay,
        sentMonth: state.sentMonth,
        limitedUntil: row.limitedUntil && row.limitedUntil > now ? row.limitedUntil.toISOString() : null,
        limitReason: row.limitReason,
        capacity: Number.isFinite(capacity) ? capacity : null,
        block: senderBlock(state, now) ?? (row.agentId ? null : "noPhone"),
      };
    }),
    senderGroups: groupRows,
    problems: problems.map((row) => toJob(row)),
    recent: recent.map((row) => toJob(row, canSend)),
    tooBig: tooBig.map((row) => toJob(row, canSend)),
  };
}

/** Agent screenshot file of a job (admin route). */
export async function getJobShot(deliveryId: string): Promise<string | null> {
  const [row] = await getDb()
    .select({ screenshot: deliveries.screenshot })
    .from(deliveries)
    .where(eq(deliveries.id, deliveryId))
    .limit(1);
  return row?.screenshot ?? null;
}

/** Sum of every account's balance (for "lasts about"), counting only accounts that can send. */
export const totalSendableBalance = (senders: AdminSender[]) =>
  senders.filter((sender) => !sender.block).reduce((total, sender) => total + (sender.balance ?? 0), 0);

export interface AdminDeliveryPart {
  id: string;
  amount: number;
  senderUsername: string | null;
  agentName: string | null;
  sentAt: string;
}

/** The bot's job for one order (order page) with every part it sent, or null. */
export async function getOrderDelivery(
  orderId: string,
): Promise<(AdminDeliveryJob & { parts: AdminDeliveryPart[]; runs: DeliveryRun[] }) | null> {
  const [row] = await jobsQuery().where(eq(deliveries.orderId, orderId)).limit(1);
  if (!row) return null;
  const [[timing], parts] = await Promise.all([
    getDb().select({ runs: deliveries.runs }).from(deliveries).where(eq(deliveries.id, row.id)),
    getDb()
      .select({
        id: deliveryParts.id,
        amount: deliveryParts.amount,
        senderUsername: senderAccounts.username,
        agentName: deliveryAgents.name,
        sentAt: deliveryParts.sentAt,
      })
      .from(deliveryParts)
      .leftJoin(senderAccounts, eq(senderAccounts.id, deliveryParts.senderAccountId))
      .leftJoin(deliveryAgents, eq(deliveryAgents.id, deliveryParts.agentId))
      .where(eq(deliveryParts.deliveryId, row.id))
      .orderBy(asc(deliveryParts.sentAt)),
  ]);
  return {
    ...toJob(row, row.status === "queued" ? await sendableNow() : null),
    runs: timing?.runs ?? [],
    parts: parts.map((part) => ({ ...part, sentAt: part.sentAt.toISOString() })),
  };
}
