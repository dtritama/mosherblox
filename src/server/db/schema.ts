/**
 * Database schema (PostgreSQL + Drizzle). After changing this file:
 *   npm run db:generate   → writes a new SQL migration to drizzle/
 *   npm run db:migrate    → applies it
 * Money is always whole rupiah (integer IDR). Timestamps are timestamptz.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { LocalizedText } from "@/i18n/config";
import type { DeliveryRun } from "@/lib/delivery/timings";
import type { PayTo } from "@/lib/payment-methods";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------------------------

/** pending → paid → processing → completed | failed; pending → expired (unpaid in time). */
export const orderStatus = pgEnum("order_status", ["pending", "paid", "processing", "completed", "failed", "expired"]);

/** Robux have their own pricing (src/data/robux.ts); everything else is a catalog product. */
export const orderKind = pgEnum("order_kind", ["robux", "product"]);

export const robuxMethod = pgEnum("robux_method", ["send-username", "gamepass"]);

/** Who caused an order event (audit log). */
export const actorType = pgEnum("actor_type", ["system", "buyer", "admin", "provider"]);

/**
 * pending:   waiting for the buyer to pay
 * submitted: buyer pressed "Saya sudah bayar" (optionally with proof)
 * confirmed: admin (or a gateway webhook) confirmed the money arrived
 * rejected:  admin found no matching payment
 * expired:   never paid before the order expired
 */
export const paymentStatus = pgEnum("payment_status", ["pending", "submitted", "confirmed", "rejected", "expired"]);

export const adminRole = pgEnum("admin_role", ["owner", "staff"]);

// ---------------------------------------------------------------------------------------------
// Admins (store owner + staff). Customer accounts come later (phase 3).
// ---------------------------------------------------------------------------------------------

export const admins = pgTable("admins", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Stored lower-case. */
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  role: adminRole("role").notNull().default("staff"),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Admin login sessions. The cookie holds a random token; only its SHA-256 hash is stored, so a
 * database leak doesn't hand out live sessions. Deleting a row logs that device out.
 */
export const adminSessions = pgTable(
  "admin_sessions",
  {
    /** SHA-256 (hex) of the session token. */
    id: text("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admins.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("admin_sessions_admin_idx").on(t.adminId), index("admin_sessions_expires_idx").on(t.expiresAt)],
);

// ---------------------------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------------------------

export const orders = pgTable(
  "orders",
  {
    /** MB- + 8 chars (src/lib/orders/order-id.ts). */
    id: text("id").primaryKey(),
    status: orderStatus("status").notNull().default("pending"),
    kind: orderKind("kind").notNull(),

    // What was bought. References point at src/data/* (content lives in code, not in the DB).
    /** Product slug for kind = product (e.g. "roblox-premium", "gamepass-blox-fruits", "limited_item"). */
    productSlug: text("product_slug"),
    /** Product option id for kind = product. */
    optionId: text("option_id"),
    robuxMethod: robuxMethod("robux_method"),
    robuxAmount: integer("robux_amount"),
    /** Snapshots at order time, so later catalog edits don't rewrite history. */
    productName: text("product_name").notNull(),
    itemLabel: jsonb("item_label").$type<LocalizedText>().notNull(),

    // Buyer
    /** Roblox username, or email for voucher products. */
    account: text("account").notNull(),
    /**
     * Roblox account the buyer confirmed at checkout (looked up on the server from `account`).
     * Null for voucher (email) products and for orders placed while Roblox couldn't be reached.
     */
    robloxUserId: bigint("roblox_user_id", { mode: "number" }),
    robloxDisplayName: text("roblox_display_name"),
    /** Normalised: 628… or, outside Indonesia, +<country code>…. Needed together with the ID to look an order up. */
    whatsapp: text("whatsapp").notNull(),
    /** "qris", or for a transfer the brand id (src/data/payment-brands.ts); the account is in payments.pay_to. */
    paymentMethod: text("payment_method").notNull(),

    // Money (IDR), all computed on the server: total = subtotal + fee + unique_code.
    subtotal: integer("subtotal").notNull(),
    fee: integer("fee").notNull().default(0),
    /** Small amount added so a manual QRIS transfer can be matched to this order (e.g. +47). */
    uniqueCode: integer("unique_code").notNull().default(0),
    total: integer("total").notNull(),

    /**
     * Several Roblox accounts bought in one checkout ("grup"): every order of the group has the ID
     * of the first one (the lead, which has its own ID here). One payment covers the group:
     * `group_total` (the same on every member) = all subtotals + the fee + the lead's unique code;
     * the other members have unique code 0 and fee 0. Null for a normal order.
     */
    groupId: text("group_id"),
    groupTotal: integer("group_total"),
    /** Made while the store was closed: processed after it opens again (the buyer agreed at checkout). */
    isPreorder: boolean("is_preorder").notNull().default(false),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    /**
     * Screenshots an admin uploaded as proof the Robux / item was sent ("bukti pengiriman"): random
     * file names in UPLOAD_DIR/delivery, shown to the buyer on Check Order, oldest first.
     */
    deliveryProofs: text("delivery_proofs")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Old single image, copied into delivery_proofs by migration 0004. Kept for rollback; not read. */
    deliveryProof: text("delivery_proof"),
    deliveryProofAt: timestamp("delivery_proof_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("orders_whatsapp_idx").on(t.whatsapp),
    index("orders_status_created_idx").on(t.status, t.createdAt),
    // Leaderboard: completed orders grouped by buyer account.
    index("orders_completed_account_idx").on(t.status, t.kind, t.account),
    // Two unpaid payments must never share an amount, otherwise a transfer can't be matched: the
    // order's total, or for a group the group total (counted once, on the lead).
    uniqueIndex("orders_pending_pay_unique")
      .on(sql`coalesce(${t.groupTotal}, ${t.total})`)
      .where(sql`${t.status} = 'pending' AND (${t.groupId} IS NULL OR ${t.groupId} = ${t.id})`),
    index("orders_group_idx").on(t.groupId),
    // A Limited item is a single copy: only one order can have it, until that order fails or expires.
    uniqueIndex("orders_limited_item_unique")
      .on(t.optionId)
      .where(sql`${t.productSlug} = 'limited_item' AND ${t.status} NOT IN ('failed', 'expired')`),
    check("orders_money_check", sql`${t.subtotal} >= 0 AND ${t.fee} >= 0 AND ${t.uniqueCode} >= 0`),
    check("orders_total_check", sql`${t.total} = ${t.subtotal} + ${t.fee} + ${t.uniqueCode}`),
    check(
      "orders_kind_check",
      sql`(${t.kind} = 'robux' AND ${t.robuxMethod} IS NOT NULL AND ${t.robuxAmount} > 0)
        OR (${t.kind} = 'product' AND ${t.productSlug} IS NOT NULL AND ${t.optionId} IS NOT NULL)`,
    ),
  ],
);

/** Every status change (and notable action) on an order — the audit log / status history. */
export const orderEvents = pgTable(
  "order_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** Null for the "created" event. */
    fromStatus: orderStatus("from_status"),
    toStatus: orderStatus("to_status").notNull(),
    actor: actorType("actor").notNull(),
    adminId: uuid("admin_id").references(() => admins.id, { onDelete: "set null" }),
    note: text("note"),
    /** The admin wrote this note for the buyer (shown on Check Order). Notes on "failed" always are. */
    buyerNote: boolean("buyer_note").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("order_events_order_idx").on(t.orderId, t.createdAt)],
);

/**
 * Roblox Plus: the buyer's Roblox login, so the team can log in and subscribe. `data` is
 * AES-256-GCM ciphertext (server/orders/login-vault.ts, key LOGIN_DATA_KEY) of the password and
 * backup codes; `image_file` an encrypted photo of the backup codes in UPLOAD_DIR/logins. The row
 * and the file are deleted as soon as the order is completed, failed or expired.
 */
export const orderLogins = pgTable("order_logins", {
  orderId: text("order_id")
    .primaryKey()
    .references(() => orders.id, { onDelete: "cascade" }),
  data: text("data").notNull(),
  /** Random name of the encrypted backup-code photo (null = codes typed). */
  imageFile: text("image_file"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------------------------

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: text("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    /** PaymentProvider id: "manual-qris" / "manual-transfer" now, a gateway (duitku / midtrans) later. */
    provider: text("provider").notNull(),
    status: paymentStatus("status").notNull().default("pending"),
    /** Transfer: the account shown to the buyer, copied when the order was made. Null for QRIS. */
    payTo: jsonb("pay_to").$type<PayTo>(),
    /** Exact amount the buyer must pay (= order total). */
    amount: integer("amount").notNull(),
    uniqueCode: integer("unique_code").notNull().default(0),

    /** Uploaded transfer proof, stored outside public/ (path relative to the upload dir). */
    proofPath: text("proof_path"),
    proofUploadedAt: timestamp("proof_uploaded_at", { withTimezone: true }),

    /** Gateway's own reference for this payment. */
    providerRef: text("provider_ref"),
    /** Gateway webhook event id — unique so a replayed webhook is ignored (idempotency). */
    providerEventId: text("provider_event_id").unique(),
    /** Raw gateway payload, kept for debugging disputes. */
    providerPayload: jsonb("provider_payload"),

    confirmedBy: uuid("confirmed_by").references(() => admins.id, { onDelete: "set null" }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payments_order_idx").on(t.orderId),
    index("payments_status_idx").on(t.status),
    check("payments_amount_check", sql`${t.amount} > 0 AND ${t.uniqueCode} >= 0`),
  ],
);

export const paymentKind = pgEnum("payment_kind", ["ewallet", "bank"]);

/** Bank / e-wallet accounts buyers can transfer to (/admin/payments). The QRIS is a setting instead. */
export const paymentMethods = pgTable(
  "payment_methods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** src/data/payment-brands.ts, or "other". */
    brand: text("brand").notNull(),
    kind: paymentKind("kind").notNull(),
    name: text("name").notNull(),
    accountNumber: text("account_number").notNull(),
    accountHolder: text("account_holder").notNull(),
    /** Own logo: random file name in UPLOAD_DIR/payment-logos. Null = the brand's logo. */
    logoFile: text("logo_file"),
    active: boolean("active").notNull().default(true),
    position: integer("position").notNull().default(0),
    updatedBy: uuid("updated_by").references(() => admins.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("payment_methods_account_unique").on(t.name, t.accountNumber)],
);

// ---------------------------------------------------------------------------------------------
// Settings (editable from the admin panel: prices, QRIS image, order expiry…)
// ---------------------------------------------------------------------------------------------

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => admins.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------------------------
// Reviews (one per completed order, written by the buyer, shown after an admin approves it)
// ---------------------------------------------------------------------------------------------

export const reviewStatus = pgEnum("review_status", ["pending", "approved", "rejected"]);

export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** One review per order. */
    orderId: text("order_id")
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    rating: integer("rating").notNull(),
    body: text("body").notNull(),
    status: reviewStatus("status").notNull().default("pending"),
    moderatedBy: uuid("moderated_by").references(() => admins.id, { onDelete: "set null" }),
    moderatedAt: timestamp("moderated_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("reviews_status_created_idx").on(t.status, t.createdAt),
    check("reviews_rating_check", sql`${t.rating} BETWEEN 1 AND 5`),
    check("reviews_body_check", sql`char_length(${t.body}) BETWEEN 3 AND 500`),
  ],
);

// ---------------------------------------------------------------------------------------------
// Automatic Robux delivery (Send Username): a delivery agent on an Android phone (Redfinger /
// emulator) asks for jobs over /api/agent/*, sends the Robux in the Roblox app and reports back.
// Statuses and allowed moves: src/lib/delivery/status.ts. Plan: docs/auto-delivery.md.
// ---------------------------------------------------------------------------------------------

/**
 * queued      waiting for an agent
 * claimed     an agent has it (lease_until); Send not tapped yet, so it may go back to queued
 * sending     the agent said it is about to tap Send: never sent again automatically
 * sent        Roblox showed success (and the balance matched): the order is completed
 * failed      Roblox refused, or the agent gave up before Send; an admin decides
 * needs_check unclear result, dry run, or stuck while sending: an admin must look
 * cancelled   an admin handled the order another way, or it was cancelled
 */
export const deliveryStatus = pgEnum("delivery_status", [
  "queued",
  "claimed",
  "sending",
  "sent",
  "failed",
  "needs_check",
  "cancelled",
]);

/** One phone (with its own Roblox sender account) that sends Robux. */
export const deliveryAgents = pgTable("delivery_agents", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** SHA-256 (hex) of the agent's access token; the token itself is shown once and never stored. */
  tokenHash: text("token_hash").notNull().unique(),
  enabled: boolean("enabled").notNull().default(true),
  /** Paused by the server (too many failures in a row) or an admin; it gets no jobs until resumed. */
  pausedAt: timestamp("paused_at", { withTimezone: true }),
  pauseReason: text("pause_reason"),
  /** Failed jobs in a row; reset by a successful send. */
  failStreak: integer("fail_streak").notNull().default(0),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  /** Robux on the sender account, as the agent last reported it. */
  balance: integer("balance"),
  senderUsername: text("sender_username"),
  appVersion: text("app_version"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** A named set of sender accounts (max `SENDER_GROUP_MAX`), to switch them on or off together. */
export const senderGroups = pgTable("sender_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  updatedBy: uuid("updated_by").references(() => admins.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * A Roblox account that sends Robux (has Roblox Plus). Logged in on one agent's phone; the agent is
 * told which account to use for each job, so the queue can switch to another account when one hits
 * its limit or runs low. The `.ROBLOSECURITY` cookie is optional: with it the server checks the
 * login and balance itself. It is AES-256-GCM encrypted (server/delivery/cookie-vault.ts), never
 * shown again, never logged, and only sent to roblox.com.
 */
export const senderAccounts = pgTable("sender_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Roblox username (from the cookie check, or typed by the admin). */
  username: text("username").notNull().unique(),
  robloxUserId: bigint("roblox_user_id", { mode: "number" }),
  /** The phone it is logged in on (null = not assigned: gets no jobs). */
  agentId: uuid("agent_id").references(() => deliveryAgents.id, { onDelete: "set null" }),
  /** Only for the admin list; the queue doesn't look at it. Deleting a group keeps its accounts. */
  groupId: uuid("group_id").references(() => senderGroups.id, { onDelete: "set null" }),
  enabled: boolean("enabled").notNull().default(true),
  /** Encrypted .ROBLOSECURITY (base64 of iv + ciphertext + tag). */
  cookie: text("cookie"),
  /** ok | invalid (Roblox logged it out) | error (Roblox unreachable) | null (never checked). */
  cookieStatus: text("cookie_status"),
  cookieCheckedAt: timestamp("cookie_checked_at", { withTimezone: true }),
  /** Robux on the account: from the cookie check or the agent's report, whichever is newer. */
  balance: integer("balance"),
  balanceAt: timestamp("balance_at", { withTimezone: true }),
  /** Roblox's send limits for this account (5.000 / 10.000 with 2-Step Verification). Null = no limit. */
  dailyLimit: integer("daily_limit"),
  monthlyLimit: integer("monthly_limit"),
  /** Roblox refused because of a limit: skipped until then (an admin can clear it). */
  limitedUntil: timestamp("limited_until", { withTimezone: true }),
  limitReason: text("limit_reason"),
  /** The phone reported it can't switch to this account (signed out in the Roblox app). Null = fine. */
  signedOutAt: timestamp("signed_out_at", { withTimezone: true }),
  updatedBy: uuid("updated_by").references(() => admins.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const deliveries = pgTable(
  "deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** One delivery per order (a group has one per member). */
    orderId: text("order_id")
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: "cascade" }),
    status: deliveryStatus("status").notNull().default("queued"),
    /** Copied from the order when queued: who gets how much. */
    robloxUserId: bigint("roblox_user_id", { mode: "number" }).notNull(),
    account: text("account").notNull(),
    amount: integer("amount").notNull(),
    /** Robux already sent for this job: it may go out in parts from several accounts (delivery_parts). */
    sentAmount: integer("sent_amount").notNull().default(0),
    /** What the agent holding it was told to send now (null = not taken yet). */
    partAmount: integer("part_amount"),
    /** Dry run: the agent stops before the final Send and only sends a screenshot. */
    dryRun: boolean("dry_run").notNull().default(false),
    agentId: uuid("agent_id").references(() => deliveryAgents.id, { onDelete: "set null" }),
    /** The Roblox account the agent was told to send from (null = the agent's own, no accounts set up). */
    senderAccountId: uuid("sender_account_id").references(() => senderAccounts.id, { onDelete: "set null" }),
    /** Times an agent took this job. */
    attempts: integer("attempts").notNull().default(0),
    /** Queue order: first paid, first sent. */
    queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    sendingAt: timestamp("sending_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    balanceBefore: integer("balance_before"),
    balanceAfter: integer("balance_after"),
    /** Machine code (e.g. RECIPIENT_LIMIT, BALANCE_MISMATCH) + text for the admin. */
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    /** Agent's screenshot of a result that was not a clean send (UPLOAD_DIR/agent-shots, admin only). */
    screenshot: text("screenshot"),
    /** How long each try took, oldest first (max 20). */
    runs: jsonb("runs").$type<DeliveryRun[]>().notNull().default([]),
    /** Admin who queued, retried or cancelled it by hand. */
    updatedBy: uuid("updated_by").references(() => admins.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("deliveries_status_queued_idx").on(t.status, t.queuedAt),
    index("deliveries_agent_idx").on(t.agentId),
    // Robux each sender account sent in the last day / 30 days (its Roblox limits).
    index("deliveries_sender_sent_idx").on(t.senderAccountId, t.status, t.finishedAt),
    check("deliveries_amount_check", sql`${t.amount} > 0`),
    check("deliveries_sent_amount_check", sql`${t.sentAmount} >= 0 and ${t.sentAmount} <= ${t.amount}`),
  ],
);

/** Every proven send. Usually one per delivery; more when several accounts shared one order. */
export const deliveryParts = pgTable(
  "delivery_parts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => deliveries.id, { onDelete: "cascade" }),
    senderAccountId: uuid("sender_account_id").references(() => senderAccounts.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => deliveryAgents.id, { onDelete: "set null" }),
    amount: integer("amount").notNull(),
    /** When Send was tapped (counts towards the account's Roblox limits). */
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    index("delivery_parts_delivery_idx").on(t.deliveryId),
    index("delivery_parts_sender_idx").on(t.senderAccountId, t.sentAt),
    check("delivery_parts_amount_check", sql`${t.amount} > 0`),
  ],
);

export type AdminRow = typeof admins.$inferSelect;
export type AdminSessionRow = typeof adminSessions.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type NewOrderRow = typeof orders.$inferInsert;
export type OrderEventRow = typeof orderEvents.$inferSelect;
export type PaymentRow = typeof payments.$inferSelect;
export type OrderLoginRow = typeof orderLogins.$inferSelect;
export type NewPaymentRow = typeof payments.$inferInsert;
export type PaymentMethodRow = typeof paymentMethods.$inferSelect;
export type SettingRow = typeof settings.$inferSelect;
export type ReviewRow = typeof reviews.$inferSelect;
export type DeliveryRow = typeof deliveries.$inferSelect;
export type DeliveryAgentRow = typeof deliveryAgents.$inferSelect;
export type SenderAccountRow = typeof senderAccounts.$inferSelect;
