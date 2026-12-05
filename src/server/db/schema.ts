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
    /** Product slug for kind = product (e.g. "roblox-premium", "gamepass-blox-fruits"). */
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
