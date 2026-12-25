/**
 * Which Roblox sender account sends a job, and how much of it (pure; tested in senders.test.ts).
 *
 * Roblox lets an account with 2-Step Verification send 5.000 Robux a day and 10.000 a month (500 /
 * 1.000 without). The day starts at 07:00 WIB (00:00 UTC); we switch to the new day 5 minutes later.
 * The month is a rolling 30 days, never less strict than Roblox's. An account is skipped when it has
 * no room left, its cookie stopped working, or Roblox refused it with a limit (`limitedUntil`).
 *
 * Leftovers first: an account that can't pay a whole order sends what it has left and the next account
 * sends the rest (`planPart`), but only when together they can pay all of it.
 */

export const SENDER_DEFAULT_LIMITS = { daily: 5000, monthly: 10_000 } as const;
/** Accounts in one group on Auto-kirim (`sender_groups`). */
export const SENDER_GROUP_MAX = 10;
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
  /** The phone can't switch to it: Roblox shows it as signed out, or the switch failed. */
  signedOut: boolean;
}

/** Why an account can't send right now (null = it can). */
export type SenderBlock = "disabled" | "limited" | "cookie" | "signedOut" | null;

export function senderBlock(sender: SenderState, now: Date): SenderBlock {
  if (!sender.enabled) return "disabled";
  if (sender.limitedUntil && sender.limitedUntil > now) return "limited";
  // A cookie Roblox logged out may mean the account itself was logged out on the phone too.
  if (sender.cookieStatus === "invalid") return "cookie";
  if (sender.signedOut) return "signedOut";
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
 * Who sends how much of the `left` Robux of a job (null = nobody here can now). Leftovers first
 * (owner's choice): the account that can send the least goes first, whichever one the phone is on now
 * (that only decides a tie). It sends everything when it can, otherwise (`maySplit`) all it has left,
 * so accounts are emptied one after the other and the phone rarely has to switch.
 *
 * 100 Robux with 50 / 0 / 100 on the accounts → 50 + 50. Without `maySplit` (together they
 * can't pay it) only an account that can pay all of it. A split never sends or leaves less than
 * MIN_PART. Known balances go first; an unknown balance (no cookie) is only tried after them.
 */
export function planPart(
  senders: readonly SenderState[],
  left: number,
  now: Date,
  currentUsername: string | null,
  maySplit: boolean,
): { sender: SenderState; amount: number } | null {
  const current = currentUsername?.toLowerCase();
  const isCurrent = (sender: SenderState) => sender.username.toLowerCase() === current;
  const part = (sender: SenderState) => {
    const capacity = senderCapacity(sender, now);
    if (capacity >= left) return left;
    const amount = maySplit ? Math.min(capacity, left - MIN_PART) : 0;
    return amount >= MIN_PART ? amount : 0;
  };
  const pick = (group: readonly SenderState[]) => {
    const usable = group
      .filter((sender) => part(sender) > 0)
      .sort((a, b) => {
        const [x, y] = [senderCapacity(a, now), senderCapacity(b, now)];
        return x === y ? Number(isCurrent(b)) - Number(isCurrent(a)) : x < y ? -1 : 1;
      });
    const sender = usable[0];
    return sender ? { sender, amount: part(sender) } : null;
  };
  return pick(senders.filter((sender) => sender.balance !== null)) ?? pick(senders);
}

/** Agent codes for a refusal caused by the sender account (nothing was sent: another account may try). */
export const SENDER_REFUSALS = ["SENDER_LIMIT", "SENDER_BALANCE"] as const;
export type SenderRefusal = (typeof SENDER_REFUSALS)[number];

export const isSenderRefusal = (code: string | null | undefined): code is SenderRefusal =>
  (SENDER_REFUSALS as readonly string[]).includes(code ?? "");
