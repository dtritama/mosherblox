import type { LocalizedText } from "@/i18n/config";
import type { RobuxMethodId } from "@/data/robux";
import type { PayTo } from "@/lib/payment-methods";
import type { TradeTerm } from "@/lib/limited-catalog";
import type { OrderErrorCode } from "@/lib/validation";

/** Mirrors the `order_status` enum in the database (src/server/db/schema.ts). */
export type OrderStatus = "pending" | "paid" | "processing" | "completed" | "failed" | "expired";

/** What the browser gets back about an order — never a raw database row. */
export interface Order {
  /** Random, hard-to-guess ID (e.g. MB-7F3K9Q2A). */
  id: string;
  status: OrderStatus;
  /** ISO 8601 timestamp. */
  createdAt: string;
  /** ISO 8601 timestamp: pay before this (the countdown on the payment screen). */
  expiresAt: string;
  /** ISO 8601 timestamp: "Saya sudah bayar" is still accepted until this (expiresAt + grace). */
  claimUntil: string;
  /** Made while the store was closed: processed after it opens again. */
  isPreorder: boolean;
  /** A Roblox Limited item: an admin sends it as a Roblox trade the buyer has to accept. */
  isLimited: boolean;
  product: string;
  item: LocalizedText;
  /** Roblox username or email (for vouchers). */
  account: string;
  /** Normalised number: 628… or, outside Indonesia, +<country code>…. Used together with the ID to look an order up. */
  whatsapp: string;
  /** Payment method display name (e.g. "QRIS"). */
  payment: string;
  /** Account to transfer to; null = the store's QRIS. */
  payTo: PayTo | null;
  /** Exact amount to pay in IDR, including fee and unique code. */
  total: number;
  /** Small amount added to the total so a QRIS transfer can be matched to this order. */
  uniqueCode: number;
  /** State of the latest payment (null for old orders without one). */
  paymentStatus: PaymentStatus | null;
  /** The buyer attached a transfer screenshot. */
  hasProof: boolean;
  /** A review exists for this order (Check Order then hides the review form). */
  hasReview: boolean;
  /** Screenshots the admin uploaded showing the Robux / item was sent ("bukti pengiriman"). */
  deliveryProofUrls: string[];
  /** Note an admin wrote for the buyer when failing or completing the order (Check Order only). */
  adminNote: string | null;
  /** Bought together with other Roblox accounts in one checkout (one payment); null otherwise. */
  group: OrderGroup | null;
}

/** Several Roblox accounts paid at once. Each account is its own order; the lead carries the payment. */
export interface OrderGroup {
  /** The lead order's ID (the one shown after checkout). */
  id: string;
  /** Exact amount to pay for the whole group, including fee and unique code. */
  total: number;
  /** The unique code inside `total`. */
  uniqueCode: number;
  members: OrderGroupMember[];
}

export interface OrderGroupMember {
  id: string;
  account: string;
  item: LocalizedText;
  status: OrderStatus;
  /** This account's own price (part of the group total). */
  total: number;
}

/** Mirrors the `payment_status` enum. "submitted" = buyer pressed "Saya sudah bayar". */
export type PaymentStatus = "pending" | "submitted" | "confirmed" | "rejected" | "expired";

/* ---------- What the checkout sends (prices are never sent: the server computes them) ---------- */

export interface RobuxOrderInput {
  method: RobuxMethodId;
  amount: number;
  account: string;
  whatsapp: string;
  paymentId: string;
  confirmed2sv: boolean;
  confirmedAccount: boolean;
  /** The buyer agreed that this is a pre-order (needed while the store is closed). */
  acceptedPreorder: boolean;
}

export interface ProductOrderInput {
  productSlug: string;
  optionId: string;
  account: string;
  whatsapp: string;
  paymentId: string;
  confirmedAccount: boolean;
  /** The buyer agreed that this is a pre-order (needed while the store is closed). */
  acceptedPreorder: boolean;
}

/** Roblox Plus: the team logs in to the buyer's account (sent as FormData, encrypted on the server). */
export interface PlusOrderInput {
  optionId: string;
  account: string;
  password: string;
  /** PLUS_BACKUP_CODES entries; may be empty when `codesImage` is given. */
  backupCodes: string[];
  /** Photo of the backup codes instead of typing them. */
  codesImage: File | null;
  whatsapp: string;
  paymentId: string;
  confirmedAccount: boolean;
  acceptedPreorder: boolean;
}

/** A Roblox Limited item (/limited), sent by trade. */
export interface LimitedOrderInput {
  itemId: string;
  account: string;
  whatsapp: string;
  paymentId: string;
  confirmedAccount: boolean;
  /** The trade requirements the buyer ticked (TRADE_TERMS, all needed). */
  terms: TradeTerm[];
  /** Optional note to the admin. */
  note: string;
  acceptedPreorder: boolean;
}

/** Up to this many Roblox accounts in one Robux checkout (Send Username only). */
export const MAX_GROUP_ACCOUNTS = 5;

/** One Robux checkout for several accounts (Send Username): the same method, WhatsApp and payment. */
export interface RobuxGroupOrderInput {
  method: RobuxMethodId;
  lines: { account: string; amount: number; confirmedAccount: boolean }[];
  whatsapp: string;
  paymentId: string;
  confirmed2sv: boolean;
  acceptedPreorder: boolean;
}

/**
 * - invalid:     the input failed server-side validation (`fields` says where)
 * - rateLimited: too many attempts from this connection — wait a few minutes
 * - unavailable: something went wrong on our side (database down…) — try again later
 * - soldOut:     the Robux method or product is out of stock (admin settings)
 * - notEnoughStock: more Robux than the store has in stock right now
 * - itemTaken:   someone else just ordered this Limited item (one copy each)
 * - outdated:    the page is older than the server (opened before an update): reload it
 * - storeClosed: the store closed meanwhile and the buyer has not agreed to a pre-order yet
 */
export type OrderFailure =
  "invalid" | "rateLimited" | "unavailable" | "soldOut" | "notEnoughStock" | "itemTaken" | "storeClosed" | "outdated";

export type CreateOrderResult =
  { ok: true; order: Order } | { ok: false; error: OrderFailure; fields?: Partial<Record<string, OrderErrorCode>> };

/**
 * "Saya sudah bayar". `tooLate`: the payment window (plus grace) has passed; `notPending`: the
 * order is no longer waiting for payment; `badProof`: the screenshot is too big or not an image.
 */
export type ClaimPaymentResult =
  | { ok: true; order: Order }
  | {
      ok: false;
      error:
        | Exclude<OrderFailure, "invalid" | "soldOut" | "notEnoughStock" | "itemTaken" | "storeClosed">
        | "notFound"
        | "tooLate"
        | "notPending"
        | "badProof";
    };

export type FindOrderResult =
  | { ok: true; order: Order | null }
  | { ok: false; error: Exclude<OrderFailure, "invalid" | "soldOut" | "notEnoughStock" | "itemTaken" | "storeClosed"> };
