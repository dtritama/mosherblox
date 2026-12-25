"use server";

import { randomBytes } from "node:crypto";
import { and, count, eq, inArray, ne, notInArray } from "drizzle-orm";
import { after } from "next/server";
import { updateTag } from "next/cache";
import { requireAdmin } from "@/server/auth/admin";
import { getDb, schema } from "@/server/db";
import { DELIVERY_CONFIG_KEY, parseDeliveryConfig } from "@/lib/delivery/config";
import { SENDER_GROUP_MAX } from "@/lib/delivery/senders";
import { markSentSplit } from "@/lib/delivery/status";
import { hashAgentToken } from "@/server/delivery/agent-api";
import {
  checkSenderCookie,
  cookieVaultReady,
  normalizeCookie,
  sealCookie,
  type CookieCheck,
} from "@/server/delivery/sender-cookie";
import { refreshSender, spendSenderBalance } from "@/server/delivery/senders";
import { lookupRobloxUser } from "@/server/roblox/users";
import { queueDeliveries } from "@/server/delivery/service";
import { notifyTeam } from "@/server/jobs/queue";
import { OrderTransitionError, returnToPaid, transitionOrder } from "@/server/orders/service";
import { STATS_TAG } from "@/server/stats";

/**
 * /admin/delivery ("Auto-kirim") actions. Switches, phones and sender accounts: owner only (they
 * decide where Robux go out from). Handling problem jobs: any admin, like orders.
 */

const { deliveries, deliveryAgents, senderAccounts, senderGroups } = schema;

export type DeliveryActionError =
  | "forbidden"
  | "invalid"
  | "notFound"
  | "duplicate"
  | "badCookie"
  | "cookieRejected"
  | "noKey"
  | "notAllowed"
  | "unknownUser"
  | "confirmRequired"
  | "autoOff"
  | "groupFull"
  | "unavailable";

export interface DeliveryActionState {
  ok?: boolean;
  error?: DeliveryActionError;
  /** New agent token, shown once. */
  token?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const str = (value: unknown, max = 100) => (typeof value === "string" ? value.trim().slice(0, max) : "");
/** "" = no limit; otherwise a whole number of Robux. */
function limit(value: unknown): number | null | undefined {
  const text = str(value, 12).replace(/[.\s]/g, "");
  if (text === "") return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000 ? n : undefined;
}

function isUniqueViolation(error: unknown) {
  const cause = error instanceof Error && "cause" in error ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23505";
}

async function run(
  ownerOnly: boolean,
  work: (adminId: string) => Promise<DeliveryActionState>,
): Promise<DeliveryActionState> {
  const admin = await requireAdmin();
  if (ownerOnly && admin.role !== "owner") return { error: "forbidden" };
  try {
    return await work(admin.id);
  } catch (error) {
    if (isUniqueViolation(error)) return { error: "duplicate" };
    console.error("[admin] auto-delivery action failed", error instanceof Error ? error.message : error);
    return { error: "unavailable" };
  }
}

// ---------------------------------------------------------------------------------------------
// Switches
// ---------------------------------------------------------------------------------------------

export async function saveDeliveryConfigAction(input: {
  enabled: boolean;
  dryRun: boolean;
  maxAmount: number;
  gapSeconds: number;
}): Promise<DeliveryActionState> {
  return run(true, async (adminId) => {
    const config = parseDeliveryConfig(input);
    // parse falls back per field; a value it replaced was invalid.
    if (
      config.maxAmount !== input?.maxAmount ||
      config.gapSeconds !== input?.gapSeconds ||
      config.enabled !== input?.enabled ||
      config.dryRun !== input?.dryRun
    ) {
      return { error: "invalid" };
    }
    await getDb()
      .insert(schema.settings)
      .values({ key: DELIVERY_CONFIG_KEY, value: config, updatedBy: adminId })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value: config, updatedBy: adminId, updatedAt: new Date() },
      });
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Phones (agents)
// ---------------------------------------------------------------------------------------------

const newToken = () => `mba_${randomBytes(32).toString("base64url")}`;

export async function createAgentAction(name: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    const clean = str(name, 40);
    if (clean.length < 2) return { error: "invalid" };
    const token = newToken();
    await getDb()
      .insert(deliveryAgents)
      .values({ name: clean, tokenHash: hashAgentToken(token) });
    return { ok: true, token };
  });
}

/** New token: the old one stops working at once (lost phone, leaked token). */
export async function newAgentTokenAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    const token = newToken();
    const updated = await getDb()
      .update(deliveryAgents)
      .set({ tokenHash: hashAgentToken(token) })
      .where(eq(deliveryAgents.id, id))
      .returning({ id: deliveryAgents.id });
    return updated.length ? { ok: true, token } : { error: "notFound" };
  });
}

/** Pause (no new jobs) / resume (also clears its failures in a row). */
export async function setAgentPausedAction(id: string, paused: boolean): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id)) || typeof paused !== "boolean") return { error: "invalid" };
    const updated = await getDb()
      .update(deliveryAgents)
      .set(
        paused
          ? { pausedAt: new Date(), pauseReason: "Dijeda oleh admin" }
          : { pausedAt: null, pauseReason: null, failStreak: 0 },
      )
      .where(eq(deliveryAgents.id, id))
      .returning({ id: deliveryAgents.id });
    return updated.length ? { ok: true } : { error: "notFound" };
  });
}

/** Removing a phone: its token stops working; its accounts stay (without a phone). */
export async function deleteAgentAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    // Not while it holds a job before Send: that one goes back to the queue first.
    await getDb()
      .update(deliveries)
      .set({
        status: "queued",
        agentId: null,
        senderAccountId: null,
        claimedAt: null,
        leaseUntil: null,
        partAmount: null,
      })
      .where(and(eq(deliveries.agentId, id), eq(deliveries.status, "claimed")));
    await getDb().delete(deliveryAgents).where(eq(deliveryAgents.id, id));
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Sender accounts
// ---------------------------------------------------------------------------------------------

/**
 * Add (no id) or edit a sender account. `cookie`: empty = keep the stored one; `removeCookie` =
 * forget it. A new cookie is checked with Roblox before it is stored (and fills in the username).
 */
export async function saveSenderAction(input: {
  id?: string;
  username?: string;
  agentId?: string;
  /** "" = no group; left out = keep it. */
  groupId?: string;
  enabled?: boolean;
  dailyLimit?: string;
  monthlyLimit?: string;
  cookie?: string;
  removeCookie?: boolean;
}): Promise<DeliveryActionState> {
  return run(true, async (adminId) => {
    const id = str(input?.id, 40);
    if (id && !UUID.test(id)) return { error: "invalid" };
    const agentId = str(input?.agentId, 40);
    if (agentId && !UUID.test(agentId)) return { error: "invalid" };
    const groupId = str(input?.groupId, 40);
    if (groupId && !UUID.test(groupId)) return { error: "invalid" };
    const dailyLimit = limit(input?.dailyLimit);
    const monthlyLimit = limit(input?.monthlyLimit);
    if (dailyLimit === undefined || monthlyLimit === undefined) return { error: "invalid" };
    let username = str(input?.username, 20).replace(/^@/, "");
    if (username && !/^[A-Za-z0-9_]{3,20}$/.test(username)) return { error: "invalid" };

    // A new cookie must log in before it is kept; Roblox then tells us the account.
    let sealed: string | null | undefined = input?.removeCookie ? null : undefined;
    let checked: CookieCheck | null = null;
    const rawCookie = str(input?.cookie, 4200);
    if (rawCookie) {
      if (!cookieVaultReady()) return { error: "noKey" };
      const cookie = normalizeCookie(rawCookie);
      if (!cookie) return { error: "badCookie" };
      checked = await checkSenderCookie(cookie);
      if (!checked.ok) return { error: checked.status === "invalid" ? "cookieRejected" : "unavailable" };
      sealed = sealCookie(checked.rotated ?? cookie);
      username = checked.username;
    }
    if (!id && !username) return { error: "invalid" };
    // Without a cookie Roblox's public lookup gives the user ID (the phone needs it to recognise the account).
    const found = !checked && username ? await lookupRobloxUser(username).catch(() => undefined) : undefined;
    if (found === null) return { error: "unknownUser" };
    if (found) username = found.name;

    const now = new Date();
    const values = {
      ...(username ? { username } : {}),
      ...(found ? { robloxUserId: found.id } : {}),
      agentId: agentId || null,
      ...(input?.groupId === undefined ? {} : { groupId: groupId || null }),
      enabled: input?.enabled !== false,
      dailyLimit,
      monthlyLimit,
      updatedBy: adminId,
      ...(sealed !== undefined
        ? { cookie: sealed, cookieStatus: sealed ? "ok" : null, cookieCheckedAt: sealed ? now : null }
        : {}),
      ...(checked?.ok
        ? {
            robloxUserId: checked.userId,
            ...(checked.balance !== null ? { balance: checked.balance, balanceAt: now } : {}),
          }
        : {}),
    };
    return getDb().transaction(async (tx): Promise<DeliveryActionState> => {
      if (groupId) {
        // Locked, so two saves at once can't both take the last place.
        const [group] = await tx.select().from(senderGroups).where(eq(senderGroups.id, groupId)).for("update");
        if (!group) return { error: "notFound" };
        const [others] = await tx
          .select({ n: count() })
          .from(senderAccounts)
          .where(and(eq(senderAccounts.groupId, groupId), id ? ne(senderAccounts.id, id) : undefined));
        if ((others?.n ?? 0) >= SENDER_GROUP_MAX) return { error: "groupFull" };
      }
      if (id) {
        const updated = await tx
          .update(senderAccounts)
          .set(values)
          .where(eq(senderAccounts.id, id))
          .returning({ id: senderAccounts.id });
        return updated.length ? { ok: true } : { error: "notFound" };
      }
      await tx.insert(senderAccounts).values({ ...values, username });
      return { ok: true };
    });
  });
}

/** Add (no id) or edit a group: its name and exactly these accounts (they leave the group they were in). */
export async function saveSenderGroupAction(input: {
  id?: string;
  name: string;
  senderIds: string[];
}): Promise<DeliveryActionState> {
  return run(true, async (adminId) => {
    const id = str(input?.id, 40);
    const name = str(input?.name, 40);
    const picked = Array.isArray(input?.senderIds) ? [...new Set(input.senderIds.map(String))] : null;
    if ((id && !UUID.test(id)) || !name || !picked || !picked.every((sender) => UUID.test(sender))) {
      return { error: "invalid" };
    }
    if (picked.length > SENDER_GROUP_MAX) return { error: "groupFull" };
    return getDb().transaction(async (tx): Promise<DeliveryActionState> => {
      // Writing the group first locks it against an account being added at the same moment.
      const [group] = id
        ? await tx
            .update(senderGroups)
            .set({ name, updatedBy: adminId })
            .where(eq(senderGroups.id, id))
            .returning({ id: senderGroups.id })
        : await tx.insert(senderGroups).values({ name, updatedBy: adminId }).returning({ id: senderGroups.id });
      if (!group) return { error: "notFound" };
      await tx
        .update(senderAccounts)
        .set({ groupId: null })
        .where(
          and(eq(senderAccounts.groupId, group.id), picked.length ? notInArray(senderAccounts.id, picked) : undefined),
        );
      if (picked.length) {
        await tx.update(senderAccounts).set({ groupId: group.id }).where(inArray(senderAccounts.id, picked));
      }
      return { ok: true };
    });
  });
}

/** Every account of the group on or off at once. */
export async function setSenderGroupEnabledAction(id: string, enabled: boolean): Promise<DeliveryActionState> {
  return run(true, async (adminId) => {
    if (!UUID.test(String(id)) || typeof enabled !== "boolean") return { error: "invalid" };
    const updated = await getDb()
      .update(senderAccounts)
      .set({ enabled, updatedBy: adminId })
      .where(eq(senderAccounts.groupId, id))
      .returning({ id: senderAccounts.id });
    return updated.length ? { ok: true } : { error: "notFound" };
  });
}

/** Only the group goes; its accounts stay, without a group. */
export async function deleteSenderGroupAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    await getDb().delete(senderGroups).where(eq(senderGroups.id, id));
    return { ok: true };
  });
}

export async function checkSenderAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    const [row] = await getDb().select().from(senderAccounts).where(eq(senderAccounts.id, id)).limit(1);
    if (!row) return { error: "notFound" };
    const result = await refreshSender(row);
    if (result === "ok" || result === "noCookie") return { ok: true };
    return { error: result === "invalid" ? "cookieRejected" : result === "noKey" ? "noKey" : "unavailable" };
  });
}

export async function setSenderEnabledAction(id: string, enabled: boolean): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id)) || typeof enabled !== "boolean") return { error: "invalid" };
    await getDb().update(senderAccounts).set({ enabled }).where(eq(senderAccounts.id, id));
    return { ok: true };
  });
}

/** The rest after a Roblox limit is over early (e.g. the admin checked the account). */
export async function clearSenderLimitAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    await getDb()
      .update(senderAccounts)
      .set({ limitedUntil: null, limitReason: null })
      .where(eq(senderAccounts.id, id));
    return { ok: true };
  });
}

export async function deleteSenderAction(id: string): Promise<DeliveryActionState> {
  return run(true, async () => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    // Jobs planned for it but not yet at Send go back to the queue (another account takes them).
    await getDb()
      .update(deliveries)
      .set({
        status: "queued",
        agentId: null,
        senderAccountId: null,
        claimedAt: null,
        leaseUntil: null,
        partAmount: null,
      })
      .where(and(eq(deliveries.senderAccountId, id), eq(deliveries.status, "claimed")));
    await getDb().delete(senderAccounts).where(eq(senderAccounts.id, id));
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------------
// Jobs that need a person (any admin)
// ---------------------------------------------------------------------------------------------

/**
 * Back in the queue. A job that reached Send may already have sent the Robux: the admin must say
 * they checked the sender account's history (`checked`).
 */
export async function retryDeliveryAction(id: string, checked: boolean): Promise<DeliveryActionState> {
  return run(false, async (adminId) => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    const db = getDb();
    const [job] = await db.select().from(deliveries).where(eq(deliveries.id, id)).limit(1);
    if (!job) return { error: "notFound" };
    if (job.status !== "failed" && job.status !== "needs_check") return { error: "notAllowed" };
    if (job.sendingAt && !checked) return { error: "confirmRequired" };
    const [order] = await db
      .select({ status: schema.orders.status })
      .from(schema.orders)
      .where(eq(schema.orders.id, job.orderId))
      .limit(1);
    if (order?.status !== "paid" && order?.status !== "processing") return { error: "notAllowed" };
    const updated = await db
      .update(deliveries)
      .set({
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
        updatedBy: adminId,
      })
      .where(and(eq(deliveries.id, id), inArray(deliveries.status, ["failed", "needs_check"])))
      .returning({ id: deliveries.id });
    return updated.length ? { ok: true } : { error: "notAllowed" };
  });
}

/**
 * The admin checked: the Robux did arrive. Completes the order like the bot would — or, when the bot
 * was sending only a part of it, counts that part and puts the rest back in the queue.
 */
export async function markDeliverySentAction(id: string): Promise<DeliveryActionState> {
  return run(false, async (adminId) => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    const db = getDb();
    const result = await db.transaction(async (tx) => {
      const [job] = await tx.select().from(deliveries).where(eq(deliveries.id, id)).limit(1).for("update");
      if (job?.status !== "needs_check") return null;
      const { rest, part, byBot } = markSentSplit(job);
      const now = new Date();
      if (byBot) {
        await tx.insert(schema.deliveryParts).values({
          deliveryId: id,
          senderAccountId: job.senderAccountId,
          agentId: job.agentId,
          amount: part,
          sentAt: job.sendingAt ?? now,
        });
      }
      const partial = part < rest;
      await tx
        .update(deliveries)
        .set(
          partial
            ? {
                status: "queued",
                sentAmount: job.sentAmount + part,
                partAmount: null,
                attempts: 0,
                agentId: null,
                senderAccountId: null,
                claimedAt: null,
                leaseUntil: null,
                sendingAt: null,
                finishedAt: null,
                balanceBefore: null,
                balanceAfter: null,
                errorCode: null,
                errorMessage: null,
                updatedBy: adminId,
              }
            : {
                status: "sent",
                sentAmount: job.amount,
                finishedAt: now,
                updatedBy: adminId,
                errorCode: "MARKED_BY_ADMIN",
              },
        )
        .where(eq(deliveries.id, id));
      return { job, part, partial, byBot };
    });
    if (!result) return { error: "notAllowed" };
    const { job } = result;
    if (result.byBot && job.senderAccountId) await spendSenderBalance(job.senderAccountId, result.part);
    if (result.partial) return { ok: true };
    try {
      const [order] = await db
        .select({ status: schema.orders.status })
        .from(schema.orders)
        .where(eq(schema.orders.id, job.orderId))
        .limit(1);
      if (order?.status === "paid" || order?.status === "processing") {
        await transitionOrder(job.orderId, "completed", {
          actor: "admin",
          adminId,
          note: "Robux kamu sudah terkirim. Makasih udah belanja di MOSHERBLOX!",
          buyerNote: true,
          expectedFrom: order.status,
        });
        updateTag("settings");
        updateTag(STATS_TAG);
        after(() => notifyTeam({ kind: "orderCompleted", orderId: job.orderId }));
      }
    } catch (error) {
      if (!(error instanceof OrderTransitionError)) throw error;
    }
    return { ok: true };
  });
}

/** Stop the bot for this job; the order itself is handled on its order page. */
export async function cancelDeliveryAction(id: string): Promise<DeliveryActionState> {
  return run(false, async (adminId) => {
    if (!UUID.test(String(id))) return { error: "invalid" };
    const cancelled = await getDb().transaction(async (tx) => {
      // Order first, then its job (as in transitionOrder).
      const [job] = await tx.select({ orderId: deliveries.orderId }).from(deliveries).where(eq(deliveries.id, id));
      if (!job) return false;
      await tx
        .select({ id: schema.orders.id })
        .from(schema.orders)
        .where(eq(schema.orders.id, job.orderId))
        .for("update");
      const [before] = await tx.select().from(deliveries).where(eq(deliveries.id, id)).for("update");
      if (!before || !["queued", "failed", "needs_check"].includes(before.status)) return false;
      await tx
        .update(deliveries)
        .set({ status: "cancelled", finishedAt: new Date(), updatedBy: adminId, errorCode: "CANCELLED_BY_ADMIN" })
        .where(eq(deliveries.id, id));
      // Waiting for another try with nothing sent: the order waits for an admin again.
      if (before.status === "queued" && before.sentAmount === 0) await returnToPaid(tx, job.orderId);
      return true;
    });
    return cancelled ? { ok: true } : { error: "notAllowed" };
  });
}

/** "Kirim otomatis" for one paid order (also pre-orders and amounts above the maximum). */
export async function queueOrderAction(orderId: string): Promise<DeliveryActionState> {
  return run(false, async (adminId) => {
    const id = str(orderId, 32).toUpperCase();
    if (!/^MB-[A-Z0-9]{8}$/.test(id)) return { error: "invalid" };
    const [result] = await queueDeliveries([id], { force: true, adminId });
    if (result?.queued) return { ok: true };
    return { error: result?.reason === "off" ? "autoOff" : result?.reason === "exists" ? "duplicate" : "notAllowed" };
  });
}
