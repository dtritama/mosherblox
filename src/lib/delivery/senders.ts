/**
 * Which Roblox sender account sends a job (pure; tested in senders.test.ts).
 *
 * Roblox lets an account with 2-Step Verification send 5.000 Robux a day and 10.000 a month (500 /
 * 1.000 without). We count what the bot sent from each account over the last 24 hours and 30 days —
 * rolling windows, never less strict than Roblox's calendar day / month — and skip an account once
 * the next job would go over, its balance is too low, its cookie stopped working, or Roblox refused
 * it with a limit (`limitedUntil`). That is the "switcher": the next job simply goes to the account
 * that can still pay for it.
 */

export const SENDER_DEFAULT_LIMITS = { daily: 5000, monthly: 10_000 } as const;
export const SENT_WINDOW_DAY_MS = 24 * 60 * 60_000;
export const SENT_WINDOW_MONTH_MS = 30 * 24 * 60 * 60_000;
/** After Roblox refuses with a send limit, the account rests this long (an admin can clear it). */
export const SENDER_LIMIT_REST_MS = 24 * 60 * 60_000;

export interface SenderState {
  id: string;
  username: string;
  enabled: boolean;
  /** null = unknown (no cookie and the agent didn't report it): only the limits apply. */
  balance: number | null;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  sentDay: number;
  sentMonth: number;
  limitedUntil: Date | null;
  cookieStatus: string | null;
}

/** Why an account can't send right now (null = it can). */
export type SenderBlock = "disabled" | "limited" | "cookie" | null;

export function senderBlock(sender: SenderState, now: Date): SenderBlock {
  if (!sender.enabled) return "disabled";
  if (sender.limitedUntil && sender.limitedUntil > now) return "limited";
  // A cookie Roblox logged out may mean the account itself was logged out on the phone too.
  if (sender.cookieStatus === "invalid") return "cookie";
  return null;
}

/** Most Robux this account can send in one job right now (Infinity = no known cap). */
export function senderCapacity(sender: SenderState, now: Date): number {
  if (senderBlock(sender, now)) return 0;
  const caps = [
    sender.balance ?? Infinity,
    sender.dailyLimit === null ? Infinity : sender.dailyLimit - sender.sentDay,
    sender.monthlyLimit === null ? Infinity : sender.monthlyLimit - sender.sentMonth,
  ];
  return Math.max(0, Math.min(...caps));
}

/** Biggest job any of these accounts can take (0 = none can send). */
export function largestCapacity(senders: readonly SenderState[], now: Date): number {
  return senders.reduce((best, sender) => Math.max(best, senderCapacity(sender, now)), 0);
}

/**
 * The account for a job of `amount`: the one the phone is logged in on now when it can pay (no
 * account switch needed), otherwise the one with the most room left (spreads the load).
 */
export function pickSender(
  senders: readonly SenderState[],
  amount: number,
  now: Date,
  currentUsername: string | null,
): SenderState | null {
  const able = senders.filter((sender) => senderCapacity(sender, now) >= amount);
  if (able.length === 0) return null;
  const current = currentUsername?.toLowerCase();
  const loggedIn = current ? able.find((sender) => sender.username.toLowerCase() === current) : undefined;
  if (loggedIn) return loggedIn;
  return able.reduce((best, sender) => (senderCapacity(sender, now) > senderCapacity(best, now) ? sender : best));
}

/** Agent codes for a refusal caused by the sender account (nothing was sent: another account may try). */
export const SENDER_REFUSALS = ["SENDER_LIMIT", "SENDER_BALANCE"] as const;
export type SenderRefusal = (typeof SENDER_REFUSALS)[number];

export const isSenderRefusal = (code: string | null | undefined): code is SenderRefusal =>
  (SENDER_REFUSALS as readonly string[]).includes(code ?? "");
