import type { DeliveryStatus } from "@/lib/delivery/status";
import { MIN_PART, senderCapacity, sureCapacity, type SenderState } from "@/lib/delivery/senders";

/**
 * Automatic Robux stock (pure; tested): what the sender accounts can still send today, minus what is
 * already promised to buyers. Shown in the store and checked again when an order is created.
 */

export interface AutoStock {
  /** Robux all sender accounts together can send right now. */
  canSend: number;
  /** Robux of open orders the bot still has to send. */
  reserved: number;
  /** What the store sells: canSend − reserved, never below 0. */
  stock: number;
  /** Waiting orders bigger than everything the accounts can send: not reserved, they wait for more room. */
  tooBig: number;
  /** Usable accounts whose balance isn't known yet: counted as 0. */
  unknown: number;
}

/** An open Send Username order. */
export interface OpenOrder {
  amount: number;
  /** Its bot job, or null while it has none (not paid yet, or just paid). */
  job: { status: DeliveryStatus; sentAmount: number; partAmount: number | null; dryRun: boolean } | null;
}

/** Robux these accounts can surely send together; leftovers under the smallest part don't help. */
export function totalRoom(senders: readonly SenderState[], now: Date): number {
  return senders
    .map((sender) => sureCapacity(sender, now))
    .filter((robux) => robux >= MIN_PART)
    .reduce((total, robux) => total + robux, 0);
}

/** Robux of this order that still has to come out of the accounts. */
export function robuxToReserve({ amount, job }: OpenOrder): number {
  if (!job) return amount;
  const left = Math.max(0, amount - job.sentAmount);
  switch (job.status) {
    case "queued":
    case "claimed":
    case "sending":
    case "failed":
      return left;
    case "needs_check":
      // A test run sent nothing and isn't repeated. Otherwise its part already counts as sent (sentTotals).
      return job.dryRun ? 0 : Math.max(0, left - (job.partAmount ?? left));
    default:
      // sent, or taken over by an admin
      return 0;
  }
}

export function computeAutoStock(senders: readonly SenderState[], orders: readonly OpenOrder[], now: Date): AutoStock {
  const canSend = totalRoom(senders, now);
  let reserved = 0;
  let tooBig = 0;
  for (const order of orders) {
    const robux = robuxToReserve(order);
    // Smaller orders go past one that doesn't fit, so it doesn't empty the store either.
    if (robux > canSend && !order.job?.sentAmount) tooBig += 1;
    else reserved += robux;
  }
  return {
    canSend,
    reserved,
    stock: Math.max(0, canSend - reserved),
    tooBig,
    unknown: senders.filter((sender) => sender.balance === null && senderCapacity(sender, now) > 0).length,
  };
}
