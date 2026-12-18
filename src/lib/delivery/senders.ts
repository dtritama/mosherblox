/**
 * Which Roblox sender account sends a job, and how much of it (pure; tested in senders.test.ts).
 *
 * Roblox lets an account with 2-Step Verification send 5.000 Robux a day and 10.000 a month (500 /
 * 1.000 without). The day starts at 07:00 WIB (00:00 UTC); we switch to the new day 5 minutes later.
 * The month is a rolling 30 days, never less strict than Roblox's. An account is skipped when it has
 * no room left, its cookie stopped working, or Roblox refused it with a limit (`limitedUntil`).
 *
 * An account that can't pay a whole order sends what it has left and the next account sends the
 * rest (`planPart`), but only when the accounts together can pay all of it.
 */

export const SENDER_DEFAULT_LIMITS = { daily: 5000, monthly: 10_000 } as const;
export const SENT_WINDOW_MONTH_MS = 30 * 24 * 60 * 60_000;
/** Wait this long after Roblox's reset before using the new day's limit. */
export const DAILY_RESET_GRACE_MS = 5 * 60_000;
/** Smallest part of a split order (also never leaves less than this for the next account). */
export const MIN_PART = 10;

const DAY_MS = 24 * 60 * 60_000;

/**
 * Start (07:00 WIB = 00:00 UTC) of the Roblox day whose limit applies now. Until 07:05 that is still
 * yesterday's; from 07:05 everything sent since 07:00 counts towards the new day.
 */
export function limitDayStart(now: Date): Date {
  return new Date(Math.floor((now.getTime() - DAILY_RESET_GRACE_MS) / DAY_MS) * DAY_MS);
}

/** The next 07:05 WIB: an account Roblox refused for its limit may try again then. */
export function nextDailyReset(now: Date): Date {
  return new Date(limitDayStart(now).getTime() + DAY_MS + DAILY_RESET_GRACE_MS);
}

export interface SenderState {
  id: string;
  username: string;
  robloxUserId: number | null;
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

/** Robux an account can surely add to a split order: an unknown balance counts as nothing. */
export function sureCapacity(sender: SenderState, now: Date): number {
  return sender.balance === null ? 0 : senderCapacity(sender, now);
}

/**
 * Who sends how much of the `left` Robux of a job (null = nobody here can now).
 *
 * The account the phone is on goes first: the whole rest when it can, otherwise (`maySplit`) all it
 * has left, so accounts are used up one after the other. Then an account that can pay it whole,
 * then the one with the most room. A split never sends or leaves less than MIN_PART.
 */
export function planPart(
  senders: readonly SenderState[],
  left: number,
  now: Date,
  currentUsername: string | null,
  maySplit: boolean,
): { sender: SenderState; amount: number } | null {
  const part = (sender: SenderState) => {
    const capacity = senderCapacity(sender, now);
    if (capacity >= left) return left;
    if (!maySplit) return 0;
    const amount = Math.min(capacity, left - MIN_PART);
    return amount >= MIN_PART ? amount : 0;
  };
  const current = currentUsername?.toLowerCase();
  const loggedIn = current ? senders.find((sender) => sender.username.toLowerCase() === current) : undefined;
  if (loggedIn && part(loggedIn) > 0) return { sender: loggedIn, amount: part(loggedIn) };
  let best: SenderState | null = null;
  for (const sender of senders) {
    if (part(sender) > 0 && (!best || senderCapacity(sender, now) > senderCapacity(best, now))) best = sender;
  }
  return best ? { sender: best, amount: part(best) } : null;
}

/** Agent codes for a refusal caused by the sender account (nothing was sent: another account may try). */
export const SENDER_REFUSALS = ["SENDER_LIMIT", "SENDER_BALANCE"] as const;
export type SenderRefusal = (typeof SENDER_REFUSALS)[number];

export const isSenderRefusal = (code: string | null | undefined): code is SenderRefusal =>
  (SENDER_REFUSALS as readonly string[]).includes(code ?? "");
