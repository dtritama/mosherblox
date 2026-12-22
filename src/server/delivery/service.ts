import "server-only";
import { and, asc, count, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, min, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { DeliveryAgentRow, DeliveryRow } from "@/server/db/schema";
import { orderConfig } from "@/data/orders";
import {
  DELIVERY_CONFIG_KEY,
  defaultDeliveryConfig,
  parseDeliveryConfig,
  type DeliveryConfig,
} from "@/lib/delivery/config";
import { MAX_RUNS, type DeliveryRun, type RunTimings } from "@/lib/delivery/timings";
import { judgeReport, PAUSE_AFTER_FAILURES, MAX_ATTEMPTS, type AgentOutcome } from "@/lib/delivery/status";
import { isSenderRefusal, largestCapacity, MIN_PART, planPart, sureCapacity } from "@/lib/delivery/senders";
import { OrderTransitionError, returnToPaid, startBotProcessing, transitionOrder } from "@/server/orders/service";
import {
  liveSenderBalance,
  markSenderRefusal,
  noteSenderBalance,
  otherPhonesRoom,
  sendersForAgent,
  spendSenderBalance,
} from "@/server/delivery/senders";
import {
  deleteAgentShot,
  deleteDeliveryProof,
  saveAgentShot,
  saveDeliveryProof,
} from "@/server/payments/proof-storage";

/**
 * Automatic Robux delivery (Send Username). MOSHERBLOX keeps the queue and decides; delivery agents
 * (phones) only send. Statuses and their rules: lib/delivery/status.ts. Order statuses still change
 * only through transitionOrder(): paid → processing when an agent starts sending, → completed when
 * the send is proven. Plan and reasons: docs/auto-delivery.md.
 */

const { deliveries, deliveryAgents, deliveryParts, orders, senderAccounts } = schema;

/** How long an agent may hold a job before tapping Send; after that it goes back to the queue. */
export const LEASE_SECONDS = 300;
/** A job still `sending` after this long goes to an admin ("Cek manual"). Never sent again by itself. */
export const SENDING_TIMEOUT_MINUTES = 5;
/**
 * After a try that failed before Send (or a phone that went silent), the other phones get this long to take
 * the job; only then may the same phone try again. So one broken phone can't use up all its tries.
 */
export const HAND_OFF_SECONDS = 120;
/** Paid orders that never reached the queue (e.g. a restart right after "paid") are picked up in this window. */
const MISSED_FROM_MINUTES = 2;
const MISSED_UNTIL_MINUTES = 60;
/** An agent counts as online when it checked in within this time. */
export const AGENT_ONLINE_SECONDS = 180;

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** Read fresh (no cache): the switches must apply at once. A database problem = everything off. */
export async function getDeliveryConfig(): Promise<DeliveryConfig> {
  try {
    const [row] = await getDb()
      .select({ value: schema.settings.value })
      .from(schema.settings)
      .where(eq(schema.settings.key, DELIVERY_CONFIG_KEY))
      .limit(1);
    return parseDeliveryConfig(row?.value);
  } catch (error) {
    console.error("[delivery] config read failed, auto-send off", error);
    return { ...defaultDeliveryConfig, enabled: false };
  }
}

// ---------------------------------------------------------------------------------------------
// Queueing
// ---------------------------------------------------------------------------------------------

export type QueueResult =
  | { orderId: string; queued: true; deliveryId: string }
  | {
      orderId: string;
      queued: false;
      reason: "off" | "notFound" | "notPaid" | "notSendUsername" | "noRobloxId" | "preorder" | "overMax" | "exists";
    };

/**
 * Put paid Send Username orders in the delivery queue (first paid, first sent). Called after an
 * admin marks orders paid; `force` = an admin's "Kirim otomatis" (skips the pre-order and maximum
 * rules, not the others). Never throws for one bad order; the caller logs the results.
 */
export async function queueDeliveries(
  orderIds: string[],
  options: { force?: boolean; adminId?: string } = {},
): Promise<QueueResult[]> {
  const config = await getDeliveryConfig();
  const db = getDb();
  const results: QueueResult[] = [];
  for (const orderId of orderIds) {
    if (!config.enabled) {
      results.push({ orderId, queued: false, reason: "off" });
      continue;
    }
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    const reason: Extract<QueueResult, { queued: false }>["reason"] | null = !order
      ? "notFound"
      : order.status !== "paid"
        ? "notPaid"
        : order.kind !== "robux" || order.robuxMethod !== "send-username" || !order.robuxAmount
          ? "notSendUsername"
          : !order.robloxUserId
            ? "noRobloxId"
            : order.isPreorder && !options.force
              ? "preorder"
              : order.robuxAmount > config.maxAmount && !options.force
                ? "overMax"
                : null;
    if (reason || !order) {
      results.push({ orderId, queued: false, reason: reason ?? "notFound" });
      continue;
    }
    const [row] = await db
      .insert(deliveries)
      .values({
        orderId,
        robloxUserId: order.robloxUserId!,
        account: order.account,
        amount: order.robuxAmount!,
        updatedBy: options.adminId ?? null,
      })
      // An admin's "Kirim otomatis" may start a cancelled job again; anything else already queued stays.
      .onConflictDoUpdate({
        target: deliveries.orderId,
        set: {
          status: "queued",
          attempts: 0,
          agentId: null,
          senderAccountId: null,
          partAmount: null,
          claimedAt: null,
          leaseUntil: null,
          finishedAt: null,
          errorCode: null,
          errorMessage: null,
          queuedAt: new Date(),
          updatedBy: options.adminId ?? null,
        },
        setWhere: and(eq(deliveries.status, "cancelled"), sql`${options.force === true}`),
      })
      .returning({ id: deliveries.id });
    results.push(row ? { orderId, queued: true, deliveryId: row.id } : { orderId, queued: false, reason: "exists" });
  }
  return results;
}

/**
 * Paid orders the bot should have but that never got a job: queueing runs after the admin's click, so a
 * restart or database hiccup at that moment would lose it. Only orders paid since the switches were last
 * saved (auto-send was on all that time): never ones an admin may be sending by hand while it was off.
 */
async function queueMissed(now: Date): Promise<string[]> {
  const db = getDb();
  const [row] = await db
    .select({ value: schema.settings.value, updatedAt: schema.settings.updatedAt })
    .from(schema.settings)
    .where(eq(schema.settings.key, DELIVERY_CONFIG_KEY))
    .limit(1);
  const config = parseDeliveryConfig(row?.value);
  if (!row || !config.enabled) return [];
  const windowStart = new Date(now.getTime() - MISSED_UNTIL_MINUTES * 60_000);
  const missed = await db
    .select({ id: orders.id })
    .from(orders)
    .leftJoin(deliveries, eq(deliveries.orderId, orders.id))
    .where(
      and(
        isNull(deliveries.id),
        eq(orders.status, "paid"),
        eq(orders.kind, "robux"),
        eq(orders.robuxMethod, "send-username"),
        isNotNull(orders.robloxUserId),
        eq(orders.isPreorder, false),
        lte(orders.robuxAmount, config.maxAmount),
        gt(orders.paidAt, row.updatedAt > windowStart ? row.updatedAt : windowStart),
        lt(orders.paidAt, new Date(now.getTime() - MISSED_FROM_MINUTES * 60_000)),
      ),
    )
    .orderBy(asc(orders.paidAt))
    .limit(50);
  if (missed.length === 0) return [];
  const results = await queueDeliveries(missed.map((order) => order.id));
  return results.filter((result) => result.queued).map((result) => result.orderId);
}

// ---------------------------------------------------------------------------------------------
// Agent side: heartbeat, claim, "sending now", result
// ---------------------------------------------------------------------------------------------

export interface AgentReportInfo {
  balance?: number | null;
  senderUsername?: string | null;
  appVersion?: string | null;
  /** The phone doesn't know (any more) which account it is logged in on. */
  senderUnknown?: boolean;
}

/** Remember that the agent is alive (and its balance), on every call it makes. */
export async function touchAgent(agentId: string, info: AgentReportInfo = {}) {
  await getDb()
    .update(deliveryAgents)
    .set({
      lastSeenAt: new Date(),
      ...(typeof info.balance === "number" ? { balance: info.balance } : {}),
      ...(info.senderUsername || info.senderUnknown ? { senderUsername: info.senderUsername ?? null } : {}),
      ...(info.appVersion ? { appVersion: info.appVersion } : {}),
    })
    .where(eq(deliveryAgents.id, agentId));
  // The balance belongs to the account the phone is logged in on.
  if (typeof info.balance === "number" && info.senderUsername) {
    await noteSenderBalance({ agentId, username: info.senderUsername }, info.balance);
  }
}

/** What an agent receives: only who gets how much. No order details, prices or contact data. */
export interface AgentJob {
  id: string;
  robloxUserId: number;
  username: string;
  amount: number;
  dryRun: boolean;
  /** Report "sending" before this time, or the job may be given to another agent. */
  leaseUntil: string;
  /**
   * The Roblox account to send from. The agent switches to it in the Roblox app first when it is
   * logged in on another one. null = no sender accounts set up for this agent: use the current one.
   */
  sender: { id: string; username: string } | null;
}

/** Is another phone, with a sender account, online to take over? */
async function otherPhoneOnline(agentId: string, now: Date): Promise<boolean> {
  const [other] = await getDb()
    .select({ id: deliveryAgents.id })
    .from(deliveryAgents)
    .innerJoin(senderAccounts, and(eq(senderAccounts.agentId, deliveryAgents.id), eq(senderAccounts.enabled, true)))
    .where(
      and(
        ne(deliveryAgents.id, agentId),
        eq(deliveryAgents.enabled, true),
        isNull(deliveryAgents.pausedAt),
        gte(deliveryAgents.lastSeenAt, new Date(now.getTime() - AGENT_ONLINE_SECONDS * 1000)),
      ),
    )
    .limit(1);
  return Boolean(other);
}

export type ClaimResult = { job: AgentJob | null; reason?: "off" | "paused" | "empty" | "noSender" };

/**
 * Hand the oldest waiting job to this agent. Rows are locked with SKIP LOCKED, so two agents asking
 * at the same moment never get the same job. With sender accounts set up (the switcher), the job
 * must fit one of the phone's accounts — balance, and what is left of its day / 30-day limit — and
 * comes with the account to send from. Without them, the agent's own balance decides.
 *
 * Split orders: an account that can't pay the whole order gets only its part (`partAmount`) when the
 * other phones' accounts can pay the rest; the job then goes back to the queue, still first in line.
 */
export async function claimJob(
  agent: DeliveryAgentRow,
  balance: number | null,
  currentSender: string | null = null,
  /** False: the phone can't switch Roblox accounts, so only jobs for `currentSender` fit it. */
  canSwitch = true,
): Promise<ClaimResult> {
  const config = await getDeliveryConfig();
  if (!config.enabled) return { job: null, reason: "off" };
  if (agent.pausedAt || !agent.enabled) return { job: null, reason: "paused" };
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + LEASE_SECONDS * 1000);
  const assigned = await sendersForAgent(agent.id, now);
  const usesSenders = assigned.length > 0;
  const current = currentSender?.toLowerCase();
  const senders = canSwitch ? assigned : assigned.filter((sender) => sender.username.toLowerCase() === current);
  const capacity = usesSenders ? largestCapacity(senders, now) : null;
  if (capacity === 0) return { job: null, reason: "noSender" };
  const funds = usesSenders ? (Number.isFinite(capacity) ? capacity : null) : (balance ?? agent.balance);
  const left = sql<number>`(${deliveries.amount} - ${deliveries.sentAmount})`;
  // A split needs accounts that can surely pay the rest, so nobody waits with half an order.
  let room = 0;
  if (usesSenders && funds !== null && funds >= MIN_PART) {
    const onlineSince = new Date(now.getTime() - AGENT_ONLINE_SECONDS * 1000);
    room =
      // Less than the smallest part can't be sent, so it doesn't help.
      senders
        .map((sender) => sureCapacity(sender, now))
        .filter((robux) => robux >= MIN_PART)
        .reduce((total, robux) => total + robux, 0) + (await otherPhonesRoom(agent.id, onlineSince, now));
  }
  const splitFits =
    funds !== null && usesSenders && funds >= MIN_PART
      ? // The rest of an order that already started may always be split further.
        and(gte(left, 2 * MIN_PART), or(lte(left, room), gt(deliveries.sentAmount, 0)))
      : undefined;

  // A waiting job still names the phone that gave it up last: the others go first for a while.
  const handOff = (await otherPhoneOnline(agent.id, now))
    ? or(
        isNull(deliveries.agentId),
        ne(deliveries.agentId, agent.id),
        lt(deliveries.updatedAt, new Date(now.getTime() - HAND_OFF_SECONDS * 1000)),
      )
    : undefined;

  const job = await getDb().transaction(async (tx) => {
    const [next] = await tx
      .select({
        id: deliveries.id,
        orderId: deliveries.orderId,
        amount: deliveries.amount,
        sentAmount: deliveries.sentAmount,
      })
      .from(deliveries)
      .innerJoin(orders, eq(orders.id, deliveries.orderId))
      .where(
        and(
          eq(deliveries.status, "queued"),
          // "processing" = the bot had it before (another try, or the next part). An admin taking an order
          // over cancels its waiting job (transitionOrder), so those never show up here.
          inArray(orders.status, ["paid", "processing"]),
          funds === null ? undefined : or(lte(left, funds), splitFits),
          handOff,
        ),
      )
      .orderBy(asc(deliveries.queuedAt), asc(deliveries.id))
      .limit(1)
      .for("update", { skipLocked: true, of: [deliveries, orders] });
    if (!next) return null;
    const rest = next.amount - next.sentAmount;
    const plan = usesSenders
      ? planPart(senders, rest, now, currentSender, next.sentAmount > 0 || rest <= room)
      : { sender: null, amount: rest };
    if (!plan) return null;
    const { sender } = plan;
    const [claimed] = await tx
      .update(deliveries)
      .set({
        status: "claimed",
        agentId: agent.id,
        attempts: sql`${deliveries.attempts} + 1`,
        claimedAt: now,
        leaseUntil,
        // The switch in effect when it is taken, so turning dry run off also applies to waiting jobs.
        dryRun: config.dryRun,
        senderAccountId: sender?.id ?? null,
        partAmount: plan.amount,
      })
      .where(and(eq(deliveries.id, next.id), eq(deliveries.status, "queued")))
      .returning();
    if (!claimed) return null;
    await startBotProcessing(tx, next.orderId);
    return { row: claimed, sender };
  });
  if (!job) return { job: null, reason: "empty" };
  const { row, sender } = job;
  return {
    job: {
      id: row.id,
      robloxUserId: row.robloxUserId,
      username: row.account,
      amount: row.partAmount ?? row.amount,
      dryRun: row.dryRun,
      leaseUntil: leaseUntil.toISOString(),
      sender: sender ? { id: sender.id, username: sender.username } : null,
    },
  };
}

export type SendingResult =
  | { ok: true }
  | { ok: false; error: "notFound" | "notClaimed" | "dryRun" | "cancelled" | "wrongSender" | "lowBalance" };

/**
 * The agent is about to tap Send. From here on the job is never sent again automatically. If the
 * order is no longer waiting (an admin handled it), the agent is told to stop: nothing was sent yet.
 */
export async function markSending(
  agentId: string,
  jobId: string,
  balanceBefore: number | null,
  /** The account the phone is logged in on right now (must be the job's sender, when it has one). */
  senderUsername: string | null = null,
): Promise<SendingResult> {
  const db = getDb();
  const [job] = await db.select().from(deliveries).where(eq(deliveries.id, jobId)).limit(1);
  if (!job || job.agentId !== agentId) return { ok: false, error: "notFound" };
  if (job.dryRun) return { ok: false, error: "dryRun" };
  if (job.status !== "claimed") return { ok: false, error: job.status === "cancelled" ? "cancelled" : "notClaimed" };
  // Never send from an account the job wasn't planned for (its limits were checked for that one).
  if (job.senderAccountId) {
    const [sender] = await db
      .select({ username: senderAccounts.username })
      .from(senderAccounts)
      .where(eq(senderAccounts.id, job.senderAccountId))
      .limit(1);
    if (!sender || sender.username.toLowerCase() !== senderUsername?.toLowerCase()) {
      return { ok: false, error: "wrongSender" };
    }
    if (balanceBefore !== null) await noteSenderBalance({ id: job.senderAccountId }, balanceBefore);
    // The phone can't always read the balance: the cookie can. It proves later that nothing was sent.
    else balanceBefore = await liveSenderBalance(job.senderAccountId);
    // Less on the account than we thought (now corrected): the next claim picks another one.
    if (balanceBefore !== null && balanceBefore < (job.partAmount ?? job.amount - job.sentAmount)) {
      return { ok: false, error: "lowBalance" };
    }
  }
  // First the job (atomic: only one "sending" ever wins), then the order.
  const [sending] = await db
    .update(deliveries)
    .set({ status: "sending", sendingAt: new Date(), balanceBefore, leaseUntil: null })
    .where(and(eq(deliveries.id, jobId), eq(deliveries.status, "claimed"), eq(deliveries.agentId, agentId)))
    .returning({ id: deliveries.id });
  if (!sending) return { ok: false, error: "notClaimed" };

  try {
    // "processing" since the claim. Locked: an admin finishing this order right now is waited for, so it
    // can't be sent twice.
    const [order] = await db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, job.orderId))
      .for("update");
    if (order?.status === "processing") return { ok: true };
    // Taken before the claim moved orders to "processing" (an update of the site in between).
    await transitionOrder(job.orderId, "processing", {
      actor: "system",
      note: "Pengiriman otomatis dimulai",
      expectedFrom: "paid",
    });
    return { ok: true };
  } catch (error) {
    // Send was not tapped yet (we haven't answered "ok"). A database problem: the phone gives the job
    // back and it is tried again. The order moved on meanwhile: stop.
    if (!(error instanceof OrderTransitionError)) {
      await db
        .update(deliveries)
        .set({ status: "claimed", leaseUntil: new Date() })
        .where(and(eq(deliveries.id, jobId), eq(deliveries.status, "sending")));
      throw error;
    }
    await db
      .update(deliveries)
      .set({ status: "cancelled", finishedAt: new Date(), errorCode: "ORDER_CHANGED" })
      .where(eq(deliveries.id, jobId));
    return { ok: false, error: "cancelled" };
  }
}

export interface AgentReport {
  outcome: AgentOutcome;
  /** The agent's own code, e.g. RECIPIENT_LIMIT, BUTTON_NOT_FOUND. */
  code?: string | null;
  message?: string | null;
  balanceAfter?: number | null;
  screenshot?: File | null;
  /** Seconds per step, for the timing log. */
  timings?: RunTimings;
}

export type ReportResult =
  | {
      ok: true;
      orderId: string;
      status: DeliveryRow["status"];
      /** Sender account Roblox refused (limit / balance): the team hears about the switch. */
      senderRefused: string | null;
      /** Something an admin should look at (for the Discord ping). */
      problem: boolean;
      /** The agent was paused by this report. */
      agentPaused: boolean;
      /** The order was completed by this report. */
      completed: boolean;
    }
  | { ok: false; error: "notFound" | "invalidReport" | "badScreenshot" | "conflict" };

/** The agent's result for a job: decide the job's status, complete the order only on proof. */
export async function reportResult(agent: DeliveryAgentRow, jobId: string, report: AgentReport): Promise<ReportResult> {
  const db = getDb();
  const [job] = await db.select().from(deliveries).where(eq(deliveries.id, jobId)).limit(1);
  if (!job || job.agentId !== agent.id) return { ok: false, error: "notFound" };
  // The phone was offline after Send and reports only now, before an admin decided: its proof still counts.
  const late = job.status === "needs_check" && job.errorCode === "STUCK_SENDING";
  // Already decided (e.g. the agent sent its report twice after a network error): same answer again.
  if (job.status !== "claimed" && job.status !== "sending" && !late) {
    // The first report may have stopped halfway: recorded as sent, but the order not completed yet.
    const completed = job.status === "sent" && (await completeDeliveredOrder(job.orderId));
    return {
      ok: true,
      orderId: job.orderId,
      status: job.status,
      senderRefused: null,
      problem: false,
      agentPaused: false,
      completed,
    };
  }

  const partAmount = job.partAmount ?? job.amount - job.sentAmount;
  let balanceAfter = report.balanceAfter ?? null;
  // Refused for the sender's limit / balance: an unchanged balance lets another account take over.
  if (
    balanceAfter === null &&
    job.status !== "claimed" &&
    job.senderAccountId &&
    report.outcome === "refused" &&
    isSenderRefusal(report.code)
  ) {
    balanceAfter = await liveSenderBalance(job.senderAccountId);
  }
  const verdict = judgeReport({
    from: late ? "sending" : job.status,
    outcome: report.outcome,
    dryRun: job.dryRun,
    attempts: job.attempts,
    amount: partAmount,
    balanceBefore: job.balanceBefore,
    balanceAfter,
    hasScreenshot: Boolean(report.screenshot && report.screenshot.size > 0),
    code: report.code,
  });
  if (!verdict) return { ok: false, error: "invalidReport" };

  // A clean send's screenshot is the buyer's "bukti pengiriman"; anything else stays admin-only.
  let proofFile: string | null = null;
  let shotFile: string | null = null;
  if (report.screenshot && report.screenshot.size > 0) {
    const saved =
      verdict.status === "sent" ? await saveDeliveryProof(report.screenshot) : await saveAgentShot(report.screenshot);
    if (!saved.ok) return { ok: false, error: "badScreenshot" };
    if (verdict.status === "sent") proofFile = saved.file;
    else shotFile = saved.file;
  }

  const now = new Date();
  const sentAmount = job.sentAmount + (verdict.status === "sent" ? partAmount : 0);
  // This part arrived, but the order isn't complete: back in the queue for the next account.
  const partial = verdict.status === "sent" && sentAmount < job.amount;
  const status = partial ? "queued" : verdict.status;
  const requeued = status === "queued";
  const run: DeliveryRun = {
    at: now.toISOString(),
    sender: agent.senderUsername,
    amount: partAmount,
    outcome: report.outcome,
    total: job.claimedAt ? Math.round((now.getTime() - job.claimedAt.getTime()) / 1000) : 0,
    steps: report.timings ?? {},
  };
  // Nothing left the account for this order: it goes back to "Dibayar" for an admin. After a part was sent,
  // or when that isn't sure, it stays "Diproses": nobody should send the full amount again.
  const givenBack = sentAmount === 0 && (status === "failed" || (status === "needs_check" && job.dryRun));
  const updated = await db.transaction(async (tx) => {
    // Order first, then its job: the same order as transitionOrder(), so the two never block each other.
    await tx.select({ id: orders.id }).from(orders).where(eq(orders.id, job.orderId)).for("update");
    const [row] = await tx
      .update(deliveries)
      .set({
        status,
        sentAmount,
        runs: [...job.runs, run].slice(-MAX_RUNS),
        finishedAt: requeued ? null : now,
        balanceAfter,
        // Our verdict's code; the agent's own code (e.g. RECIPIENT_LIMIT) goes in front of its message.
        errorCode: verdict.code ?? null,
        errorMessage: clip(
          [report.code && `[${report.code.slice(0, 60)}]`, report.message].filter(Boolean).join(" "),
          500,
        ),
        ...(shotFile ? { screenshot: shotFile } : {}),
        // Back in the queue: free for any account (a refused one is skipped from now on). After a failed
        // try agentId stays, so the other phones go first (HAND_OFF_SECONDS).
        ...(requeued
          ? {
              ...(verdict.countsAsFailure ? {} : { agentId: null }),
              senderAccountId: null,
              claimedAt: null,
              leaseUntil: null,
              partAmount: null,
            }
          : {}),
        // The next part starts clean: it has not reached Send yet.
        ...(partial ? { sendingAt: null, attempts: 0, balanceBefore: null, errorMessage: null } : {}),
      })
      .where(and(eq(deliveries.id, jobId), eq(deliveries.status, job.status)))
      .returning({ id: deliveries.id });
    if (row && verdict.status === "sent") {
      await tx.insert(deliveryParts).values({
        deliveryId: jobId,
        senderAccountId: job.senderAccountId,
        agentId: agent.id,
        amount: partAmount,
        sentAt: job.sendingAt ?? now,
      });
      if (proofFile) await attachProof(tx, job.orderId, proofFile);
    }
    if (row && givenBack) await returnToPaid(tx, job.orderId);
    return Boolean(row);
  });
  if (!updated) {
    if (proofFile) await deleteDeliveryProof(proofFile);
    if (shotFile) await deleteAgentShot(shotFile);
    return { ok: false, error: "conflict" };
  }

  // The agent's record: failures in a row pause it, so one broken phone can't fail the whole queue.
  const streak = verdict.countsAsFailure ? agent.failStreak + 1 : verdict.status === "sent" ? 0 : agent.failStreak;
  const pause = verdict.countsAsFailure && streak >= PAUSE_AFTER_FAILURES && !agent.pausedAt;
  await db
    .update(deliveryAgents)
    .set({
      failStreak: streak,
      ...(balanceAfter !== null ? { balance: balanceAfter } : {}),
      ...(pause ? { pausedAt: now, pauseReason: `${streak} pengiriman gagal berturut-turut` } : {}),
    })
    .where(eq(deliveryAgents.id, agent.id));

  // The switcher: this account rests (limit) or shows its real balance, so the next job goes elsewhere.
  if (job.senderAccountId) {
    if (verdict.senderRefusal) {
      await markSenderRefusal(job.senderAccountId, verdict.senderRefusal, balanceAfter);
    } else if (balanceAfter !== null) {
      await noteSenderBalance({ id: job.senderAccountId }, balanceAfter);
    } else if (verdict.status === "sent") {
      await spendSenderBalance(job.senderAccountId, partAmount);
    }
  }

  let completed = false;
  if (status === "sent") completed = await completeDeliveredOrder(job.orderId);
  return {
    ok: true,
    orderId: job.orderId,
    status,
    senderRefused: verdict.senderRefusal && job.senderAccountId ? job.senderAccountId : null,
    problem: verdict.status === "failed" || verdict.status === "needs_check",
    agentPaused: pause,
    completed,
  };
}

const clip = (value: string | null | undefined, max: number) => (value ? value.slice(0, max) : null);

/** A proven send's screenshot becomes the buyer's "bukti pengiriman" (one per part). */
async function attachProof(tx: Pick<ReturnType<typeof getDb>, "update">, orderId: string, proofFile: string) {
  await tx
    .update(orders)
    .set({
      deliveryProofs: sql`array_append(${orders.deliveryProofs}, ${proofFile})`,
      deliveryProofAt: new Date(),
    })
    .where(and(eq(orders.id, orderId), sql`cardinality(${orders.deliveryProofs}) < ${orderConfig.deliveryProofMax}`));
}

/** Everything was sent: the order is completed (stock, stats as usual). */
async function completeDeliveredOrder(orderId: string): Promise<boolean> {
  try {
    await transitionOrder(orderId, "completed", {
      actor: "system",
      note: "Robux kamu sudah terkirim otomatis. Makasih udah belanja di MOSHERBLOX!",
      buyerNote: true,
      expectedFrom: "processing",
    });
    return true;
  } catch (error) {
    // An admin completed (or failed) it meanwhile: the delivery stays recorded as sent.
    if (error instanceof OrderTransitionError) return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Worker: leases, stuck sends, backlog
// ---------------------------------------------------------------------------------------------

export interface WatchResult {
  requeued: number;
  /** Paid orders that had not reached the queue and were added now. */
  missed: string[];
  /** Jobs that go to an admin now (gave up too often, or stuck while sending). */
  problems: string[];
  waiting: number;
  oldestWaitingMinutes: number;
  agentsOnline: number;
}

/** Every minute (worker). Never re-sends anything that reached `sending`. */
export async function watchDeliveries(): Promise<WatchResult> {
  const db = getDb();
  const now = new Date();

  // Held too long before Send (agent crashed or lost its connection): free it again.
  const expired = and(eq(deliveries.status, "claimed"), lt(deliveries.leaseUntil, now));
  const requeued = await db
    .update(deliveries)
    // agentId stays: the other phones go first.
    .set({ status: "queued", senderAccountId: null, claimedAt: null, leaseUntil: null, partAmount: null })
    .where(and(expired, lt(deliveries.attempts, MAX_ATTEMPTS)))
    .returning({ id: deliveries.id });
  const gaveUp = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: deliveries.id, orderId: deliveries.orderId, sentAmount: deliveries.sentAmount })
      .from(deliveries)
      .innerJoin(orders, eq(orders.id, deliveries.orderId))
      .where(and(expired, gte(deliveries.attempts, MAX_ATTEMPTS)))
      .for("update", { skipLocked: true, of: [deliveries, orders] });
    for (const row of rows) {
      await tx
        .update(deliveries)
        .set({ status: "failed", finishedAt: now, errorCode: "TOO_MANY_ATTEMPTS" })
        .where(eq(deliveries.id, row.id));
      if (row.sentAmount === 0) await returnToPaid(tx, row.orderId);
    }
    return rows;
  });

  // Said "sending" but never reported back: only a person can tell whether the Robux left.
  const stuck = await db
    .update(deliveries)
    .set({ status: "needs_check", finishedAt: now, errorCode: "STUCK_SENDING" })
    .where(
      and(
        eq(deliveries.status, "sending"),
        lt(deliveries.sendingAt, new Date(now.getTime() - SENDING_TIMEOUT_MINUTES * 60_000)),
      ),
    )
    .returning({ id: deliveries.id });

  const missed = await queueMissed(now);

  const [[backlog], [online]] = await Promise.all([
    db
      .select({ waiting: count(), oldest: min(deliveries.queuedAt) })
      .from(deliveries)
      .where(eq(deliveries.status, "queued")),
    db
      .select({ n: count() })
      .from(deliveryAgents)
      .where(
        and(
          eq(deliveryAgents.enabled, true),
          isNull(deliveryAgents.pausedAt),
          gte(deliveryAgents.lastSeenAt, new Date(now.getTime() - AGENT_ONLINE_SECONDS * 1000)),
        ),
      ),
  ]);
  const oldest = backlog?.oldest ? new Date(backlog.oldest) : null;
  return {
    requeued: requeued.length,
    missed,
    problems: [...gaveUp, ...stuck].map((row) => row.id),
    waiting: backlog?.waiting ?? 0,
    oldestWaitingMinutes: oldest ? Math.floor((now.getTime() - oldest.getTime()) / 60_000) : 0,
    agentsOnline: online?.n ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------
// Read models (Discord messages; the admin panel comes in phase 2)
// ---------------------------------------------------------------------------------------------

/** A delivery with its agent, for the team's Discord ping. */
export async function getDeliveryForNotice(deliveryId: string) {
  const [row] = await getDb()
    .select({
      id: deliveries.id,
      orderId: deliveries.orderId,
      status: deliveries.status,
      account: deliveries.account,
      robloxUserId: deliveries.robloxUserId,
      amount: deliveries.amount,
      sentAmount: deliveries.sentAmount,
      dryRun: deliveries.dryRun,
      errorCode: deliveries.errorCode,
      errorMessage: deliveries.errorMessage,
      agentName: deliveryAgents.name,
    })
    .from(deliveries)
    .leftJoin(deliveryAgents, eq(deliveryAgents.id, deliveries.agentId))
    .where(eq(deliveries.id, deliveryId))
    .limit(1);
  return row ?? null;
}

export async function getSenderForNotice(senderId: string) {
  const [row] = await getDb()
    .select({
      username: senderAccounts.username,
      balance: senderAccounts.balance,
      limitedUntil: senderAccounts.limitedUntil,
      limitReason: senderAccounts.limitReason,
    })
    .from(senderAccounts)
    .where(eq(senderAccounts.id, senderId))
    .limit(1);
  return row ?? null;
}

export async function getAgentForNotice(agentId: string) {
  const [row] = await getDb()
    .select({
      id: deliveryAgents.id,
      name: deliveryAgents.name,
      pauseReason: deliveryAgents.pauseReason,
      pausedAt: deliveryAgents.pausedAt,
      balance: deliveryAgents.balance,
      senderUsername: deliveryAgents.senderUsername,
    })
    .from(deliveryAgents)
    .where(eq(deliveryAgents.id, agentId))
    .limit(1);
  return row ?? null;
}

/** For the admin order list's change check: deliveries move without order status changes. */
export async function getDeliveriesVersion(): Promise<string> {
  const [row] = await getDb()
    .select({ last: sql<string | null>`max(${deliveries.updatedAt})::text`, total: count() })
    .from(deliveries);
  return `${row?.last ?? 0}-${row?.total ?? 0}`;
}
