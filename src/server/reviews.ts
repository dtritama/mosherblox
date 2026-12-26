import "server-only";
import { and, avg, count, desc, eq, lte, sql } from "drizzle-orm";
import { cacheLife, cacheTag } from "next/cache";
import { getDb, schema } from "@/server/db";
import { maskUsername } from "@/lib/mask";
import { normalizeOrderId } from "@/lib/orders/order-id";
import { LIMITED_SLUG } from "@/data/limiteds";
import { PLUS_SLUG } from "@/data/products";
import type { LocalizedText } from "@/i18n/config";
import {
  REVIEW_CATEGORIES,
  reviewPageCount,
  REVIEWS_PER_PAGE,
  type ReviewCategory,
  type ReviewFilter,
} from "@/lib/review-categories";
import { getAvatarUrls } from "@/server/roblox/users";

/**
 * Buyer reviews: one per completed order, written on Check Order (order ID + WhatsApp, like the
 * lookup), shown on the site only after an admin approves it.
 */

const { reviews, orders, admins } = schema;

export const REVIEWS_TAG = "reviews";
export const REVIEW_LIMITS = { bodyMin: 3, bodyMax: 500 } as const;

export type ReviewError = "notFound" | "notCompleted" | "alreadyReviewed" | "invalid";

function isUniqueViolation(error: unknown) {
  const cause = error instanceof Error && "cause" in error ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23505";
}

export async function submitReview(input: {
  orderId: string;
  whatsapp: string;
  rating: number;
  body: string;
}): Promise<{ ok: true } | { ok: false; error: ReviewError }> {
  const id = normalizeOrderId(input.orderId);
  const body = input.body.trim().replace(/\s+\n/g, "\n");
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) return { ok: false, error: "invalid" };
  if (body.length < REVIEW_LIMITS.bodyMin || body.length > REVIEW_LIMITS.bodyMax)
    return { ok: false, error: "invalid" };
  const db = getDb();
  const [order] = await db
    .select({ status: orders.status })
    .from(orders)
    .where(and(eq(orders.id, id), eq(orders.whatsapp, input.whatsapp)))
    .limit(1);
  if (!order) return { ok: false, error: "notFound" };
  if (order.status !== "completed") return { ok: false, error: "notCompleted" };
  try {
    await db.insert(reviews).values({ orderId: id, rating: input.rating, body });
    return { ok: true };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "alreadyReviewed" };
    throw error;
  }
}

/** Whether this order already has a review (any status) — Check Order hides the form then. */
export async function hasReview(orderId: string) {
  const [row] = await getDb().select({ id: reviews.id }).from(reviews).where(eq(reviews.orderId, orderId)).limit(1);
  return Boolean(row);
}

export interface PublicReview {
  id: string;
  rating: number;
  body: string;
  name: string;
  avatarUrl: string | null;
  item: LocalizedText;
  createdAt: string;
}

export interface PublicReviews {
  items: PublicReview[];
  /** In the chosen category. */
  total: number;
  pages: number;
  /** Of all approved reviews, whatever the category. */
  average: number | null;
  /** Approved reviews per category; categories without any are left out. */
  counts: Partial<Record<ReviewCategory, number>>;
}

/** The review's category, from what its order bought (Roblox Plus was "roblox-premium" before). */
const categoryOf = sql<ReviewCategory>`case
  when ${orders.robuxMethod} = 'send-username' then 'send-username'
  when ${orders.robuxMethod} = 'gamepass' then 'robux-gamepass'
  when ${orders.productSlug} in (${sql.raw(`'${PLUS_SLUG}'`)}, 'roblox-premium') then 'roblox-plus'
  when ${orders.productSlug} = ${sql.raw(`'${LIMITED_SLUG}'`)} then 'limited'
  when ${orders.productSlug} like 'gamepass-%' then 'gamepass'
  else 'shop' end`;

/** One page of approved reviews for the home page, newest first (cached; refreshed when an admin moderates). */
export async function getPublicReviews(page = 1, category: ReviewFilter = "all"): Promise<PublicReviews> {
  "use cache";
  cacheTag(REVIEWS_TAG);
  cacheLife("hours");
  try {
    const db = getDb();
    const [rows, groups, [stats]] = await Promise.all([
      db
        .select({
          id: reviews.id,
          rating: reviews.rating,
          body: reviews.body,
          createdAt: reviews.createdAt,
          account: orders.account,
          robloxUserId: orders.robloxUserId,
          item: orders.itemLabel,
        })
        .from(reviews)
        .innerJoin(orders, eq(orders.id, reviews.orderId))
        .where(and(eq(reviews.status, "approved"), category === "all" ? undefined : sql`${categoryOf} = ${category}`))
        .orderBy(desc(reviews.createdAt), desc(reviews.id))
        .limit(REVIEWS_PER_PAGE)
        .offset((page - 1) * REVIEWS_PER_PAGE),
      db
        .select({ category: categoryOf, n: count() })
        .from(reviews)
        .innerJoin(orders, eq(orders.id, reviews.orderId))
        .where(eq(reviews.status, "approved"))
        .groupBy(sql`1`),
      db
        .select({ average: avg(reviews.rating) })
        .from(reviews)
        .where(eq(reviews.status, "approved")),
    ]);
    const avatars = await getAvatarUrls(rows.flatMap((row) => (row.robloxUserId ? [row.robloxUserId] : []))).catch(
      () => ({}) as Record<number, string>,
    );
    const byCategory = new Map(groups.map((group) => [group.category, group.n]));
    const counts = Object.fromEntries(
      REVIEW_CATEGORIES.flatMap((id) => (byCategory.has(id) ? [[id, byCategory.get(id)]] : [])),
    ) as PublicReviews["counts"];
    const total = category === "all" ? groups.reduce((sum, group) => sum + group.n, 0) : (counts[category] ?? 0);
    return {
      total,
      pages: reviewPageCount(total),
      counts,
      average: stats?.average ? Math.round(Number(stats.average) * 10) / 10 : null,
      items: rows.map((row) => ({
        id: row.id,
        rating: row.rating,
        body: row.body,
        name: maskUsername(row.account),
        avatarUrl: row.robloxUserId ? (avatars[row.robloxUserId] ?? null) : null,
        item: row.item,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  } catch (error) {
    console.warn("[reviews] none shown:", error instanceof Error ? error.message : error);
    return { items: [], total: 0, pages: 0, average: null, counts: {} };
  }
}

// ----------------------------------------------------------------------------- admin

export type ReviewStatus = "pending" | "approved" | "rejected";

export interface AdminReview {
  id: string;
  orderId: string;
  status: ReviewStatus;
  rating: number;
  body: string;
  account: string;
  item: string;
  createdAt: string;
  moderatedBy: string | null;
}

export async function listReviewsForAdmin(status: ReviewStatus) {
  const db = getDb();
  const [rows, counts] = await Promise.all([
    db
      .select({ review: reviews, account: orders.account, item: orders.itemLabel, moderatedBy: admins.name })
      .from(reviews)
      .innerJoin(orders, eq(orders.id, reviews.orderId))
      .leftJoin(admins, eq(admins.id, reviews.moderatedBy))
      .where(eq(reviews.status, status))
      .orderBy(status === "pending" ? reviews.createdAt : desc(reviews.createdAt))
      .limit(100),
    db.select({ status: reviews.status, n: count() }).from(reviews).groupBy(reviews.status),
  ]);
  const byStatus = { pending: 0, approved: 0, rejected: 0 } as Record<ReviewStatus, number>;
  for (const row of counts) byStatus[row.status] = row.n;
  const items: AdminReview[] = rows.map(({ review, account, item, moderatedBy }) => ({
    id: review.id,
    orderId: review.orderId,
    status: review.status,
    rating: review.rating,
    body: review.body,
    account,
    item: item.id,
    createdAt: review.createdAt.toISOString(),
    moderatedBy,
  }));
  return { items, counts: byStatus };
}

/** `found`: the review exists; `newlyApproved`: it was not approved before (→ post it to Discord). */
export async function moderateReview(id: string, status: "approved" | "rejected", adminId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { found: false, newlyApproved: false };
  const [row] = await getDb().execute<{ previous: ReviewStatus }>(sql`
    with old as (select ${reviews.status} as previous from ${reviews} where ${reviews.id} = ${id} for update)
    update ${reviews} set status = ${status}, moderated_by = ${adminId}, moderated_at = now()
    from old where ${reviews.id} = ${id}
    returning old.previous`);
  if (!row) return { found: false, newlyApproved: false };
  return { found: true, newlyApproved: status === "approved" && row.previous !== "approved" };
}

export interface DiscordReview {
  rating: number;
  body: string;
  /** Masked Roblox name, as on the site. */
  name: string;
  robloxUserId: number | null;
  item: LocalizedText;
  createdAt: string;
  /** Its place among approved reviews, oldest first (the review channel's "ulasan ke-N"). */
  number: number;
}

/** An approved review for the public review channel (null if it is gone or no longer approved). */
export async function getApprovedReviewForDiscord(id: string): Promise<DiscordReview | null> {
  const db = getDb();
  const [row] = await db
    .select({
      rating: reviews.rating,
      body: reviews.body,
      status: reviews.status,
      createdAt: reviews.createdAt,
      account: orders.account,
      robloxUserId: orders.robloxUserId,
      item: orders.itemLabel,
    })
    .from(reviews)
    .innerJoin(orders, eq(orders.id, reviews.orderId))
    .where(eq(reviews.id, id))
    .limit(1);
  if (!row || row.status !== "approved") return null;
  const [position] = await db
    .select({ n: count() })
    .from(reviews)
    .where(and(eq(reviews.status, "approved"), lte(reviews.createdAt, row.createdAt)));
  return {
    rating: row.rating,
    body: row.body,
    name: maskUsername(row.account),
    robloxUserId: row.robloxUserId,
    item: row.item,
    createdAt: row.createdAt.toISOString(),
    number: position?.n ?? 1,
  };
}
