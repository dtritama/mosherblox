/**
 * Automatic Robux delivery: the statuses of one delivery job and the only allowed moves. Pure, so the
 * agent API, the worker, the admin panel and the tests share the same rules.
 *
 *   queued ──► claimed ──► sending ──► sent
 *     ▲           │           │
 *     └───────────┤           ├──► failed       (Roblox refused: no Robux left the account)
 *   (lease over / │           └──► needs_check  (unclear, or stuck while sending)
 *    gave up      ├──► failed / needs_check     (gave up too often / dry run)
 *    before Send) └──► cancelled               (an admin handled the order another way)
 *
 * The one rule that matters most: once a job is `sending`, it never goes back to `queued` by
 * itself — with two exceptions that are provably safe. 1: Roblox refused because of the *sender account*
 * (its send limit or balance) and the balance did not move. Then nothing left the account and another
 * sender account takes the job (the switcher, lib/delivery/senders.ts). 2: the phone reports NOT_CLEARED:
 * our "ok" didn't arrive, and without it Send is never tapped. Anything else needs an admin.
 */
import { isSenderRefusal } from "./senders";

export type DeliveryStatus = "queued" | "claimed" | "sending" | "sent" | "failed" | "needs_check" | "cancelled";

export const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  "queued",
  "claimed",
  "sending",
  "sent",
  "failed",
  "needs_check",
  "cancelled",
];

export const DELIVERY_TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = {
  queued: ["claimed", "cancelled"],
  claimed: ["queued", "sending", "failed", "needs_check", "cancelled"],
  sending: ["sent", "failed", "needs_check", "queued"],
  // An admin decides: queue again, mark sent by hand (needs_check), or cancel.
  failed: ["queued", "cancelled"],
  needs_check: ["queued", "sent", "cancelled"],
  sent: [],
  cancelled: [],
};

export function canMoveDelivery(from: DeliveryStatus, to: DeliveryStatus) {
  return DELIVERY_TRANSITIONS[from].includes(to);
}

/** Still waiting for or held by an agent (Send not tapped): an admin handling the order cancels these. */
export const OPEN_BEFORE_SEND: readonly DeliveryStatus[] = ["queued", "claimed"];

/** Times an agent may take a job and give up before Send, before it goes to an admin. */
export const MAX_ATTEMPTS = 3;

/** Failed jobs in a row after which an agent pauses itself (e.g. the Roblox app moved its buttons). */
export const PAUSE_AFTER_FAILURES = 3;

/** What the agent reports after a job. */
export type AgentOutcome =
  /** Roblox showed its success screen after Send. */
  | "sent"
  /** Roblox showed a refusal after Send (recipient limit, not enough Robux…): nothing was sent. */
  | "refused"
  /** After Send, but the agent can't tell what happened. */
  | "unclear"
  /** Gave up before tapping Send (button not found, app crashed, security check). */
  | "aborted"
  /** Dry run finished: stopped before Send. */
  | "dryRun";

export const AGENT_OUTCOMES: readonly AgentOutcome[] = ["sent", "refused", "unclear", "aborted", "dryRun"];

export interface Verdict {
  status: DeliveryStatus;
  /** Set when the job did not end as a clean send. */
  code?: string;
  /** Counts towards the agent's failures in a row (pause after PAUSE_AFTER_FAILURES). */
  countsAsFailure: boolean;
  /** Roblox refused because of the sender account: rest it / note its balance, switch accounts. */
  senderRefusal?: "SENDER_LIMIT" | "SENDER_BALANCE";
}

/**
 * "Tandai terkirim" on a job that needs a check: the bot may have been sending only a part. If Send
 * was tapped, just that part counts as sent by the bot; if not (dry run), the admin sent the rest by hand.
 */
export function markSentSplit(job: {
  amount: number;
  sentAmount: number;
  partAmount: number | null;
  dryRun: boolean;
  sendingAt: Date | null;
}): { rest: number; part: number; byBot: boolean } {
  const rest = job.amount - job.sentAmount;
  const byBot = job.sendingAt !== null && !job.dryRun;
  return { rest, part: byBot ? Math.min(job.partAmount ?? rest, rest) : rest, byBot };
}

/**
 * Turns an agent's report into the job's next status. `from` is the job's status now; null = the
 * report doesn't fit it (e.g. "sent" for a job that never said it was sending) and must be refused.
 *
 * A send only counts with evidence: the success screen, a screenshot, and — when the agent could read
 * the sender's balance before and after — a drop of exactly the amount. Anything less goes to an admin.
 */
export function judgeReport(input: {
  from: DeliveryStatus;
  outcome: AgentOutcome;
  dryRun: boolean;
  attempts: number;
  amount: number;
  balanceBefore: number | null;
  balanceAfter: number | null;
  hasScreenshot: boolean;
  /** The agent's code for a refusal (SENDER_LIMIT, SENDER_BALANCE, RECIPIENT_LIMIT…). */
  code?: string | null;
}): Verdict | null {
  const { from, outcome } = input;
  if (from === "claimed") {
    if (outcome === "dryRun") {
      return input.dryRun ? { status: "needs_check", code: "DRY_RUN", countsAsFailure: false } : null;
    }
    if (outcome === "aborted") {
      return input.attempts >= MAX_ATTEMPTS
        ? { status: "failed", code: "TOO_MANY_ATTEMPTS", countsAsFailure: true }
        : // An account the phone can't switch to is skipped from now on; the phone itself is fine.
          { status: "queued", countsAsFailure: input.code !== "SWITCH_FAILED" };
    }
    return null;
  }
  if (from === "sending") {
    // Our "ok" for Send never reached the phone, so it did not tap (it only taps after a clear ok).
    if (outcome === "aborted" && input.code === "NOT_CLEARED") {
      return input.attempts >= MAX_ATTEMPTS
        ? { status: "failed", code: "TOO_MANY_ATTEMPTS", countsAsFailure: true }
        : { status: "queued", countsAsFailure: true };
    }
    if (outcome === "refused") {
      const { balanceBefore, balanceAfter, code } = input;
      // Sender's own limit / balance, and provably nothing sent: another account takes it.
      if (isSenderRefusal(code) && balanceBefore !== null && balanceAfter !== null && balanceBefore === balanceAfter) {
        return { status: "queued", code, countsAsFailure: false, senderRefusal: code };
      }
      // A sender refusal without balance proof still marks the account, but a person checks the job.
      return {
        status: "failed",
        code: "REFUSED",
        // The buyer's or the sender's limit says nothing about the phone: it must not pause for it.
        countsAsFailure: !isSenderRefusal(code) && code !== "RECIPIENT_LIMIT",
        ...(isSenderRefusal(code) ? { senderRefusal: code } : {}),
      };
    }
    if (outcome === "unclear") return { status: "needs_check", code: "UNCLEAR", countsAsFailure: true };
    if (outcome === "sent") {
      if (!input.hasScreenshot) return { status: "needs_check", code: "NO_SCREENSHOT", countsAsFailure: false };
      const { balanceBefore, balanceAfter } = input;
      if (balanceBefore !== null && balanceAfter !== null && balanceBefore - balanceAfter !== input.amount) {
        return { status: "needs_check", code: "BALANCE_MISMATCH", countsAsFailure: true };
      }
      return { status: "sent", countsAsFailure: false };
    }
    return null;
  }
  return null;
}
