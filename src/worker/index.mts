/**
 * MOSHERBLOX background worker — a separate Node process next to the web app.
 *   dev:   npm run worker            (reads .env.local like Next.js does)
 *   prod:  npm run worker:build  →  node --conditions=react-server dist/worker.mjs
 *
 * Jobs (pg-boss, stored in Postgres):
 * - orders.expire   every minute: expire unpaid orders past their payment window
 * - notify.discord  team pings (buyer pressed "Saya sudah bayar", optional new orders) and the
 *                   public vouch for each completed order, and each newly approved review
 *
 * It reuses the app's server code, which is marked `server-only`; running Node with the
 * `react-server` condition makes that marker a no-op outside Next.js.
 */
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), process.env.NODE_ENV !== "production");

const { PgBoss } = await import("pg-boss");
const { QUEUES, QUEUE_OPTIONS } = await import("@/server/jobs/queue");
const { expireOverdueOrders, getCompletedNumber, getOrderSummary } = await import("@/server/orders/service");
const { discordWebhookUrl, newOrderMessage, paymentClaimedMessage, postToDiscord, reviewMessage, vouchMessage } =
  await import("@/server/notify/discord");
const { getApprovedReviewForDiscord } = await import("@/server/reviews");
const { fetchAvatarUrls } = await import("@/server/roblox/users");
const { purgeFinishedLogins } = await import("@/server/orders/login-vault");
type NotifyJob = import("@/server/jobs/queue").NotifyJob;

const log = (...args: unknown[]) => console.log(new Date().toISOString(), "[worker]", ...args);

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set — copy .env.example to .env.local.");
  process.exit(1);
}

const boss = new PgBoss({ connectionString: url, max: 4 });
boss.on("error", (error) => console.error(new Date().toISOString(), "[worker] pg-boss error", error));
await boss.start();
for (const [name, options] of Object.entries(QUEUE_OPTIONS)) await boss.createQueue(name, options);

// --- orders.expire ---------------------------------------------------------------------------
await boss.schedule(QUEUES.expireOrders, "* * * * *", null, { tz: "Asia/Jakarta" });
await boss.work(QUEUES.expireOrders, async () => {
  const expired = await expireOverdueOrders();
  if (expired > 0) log(`expired ${expired} unpaid order(s)`);
  // Roblox Plus logins are wiped when an order finishes; this catches any wipe that failed.
  const purged = await purgeFinishedLogins();
  if (purged > 0) log(`deleted ${purged} leftover Roblox Plus login(s)`);
});

// --- notify.discord --------------------------------------------------------------------------
const webhook = discordWebhookUrl();
const vouchWebhook = discordWebhookUrl("DISCORD_VOUCH_WEBHOOK_URL");
if (!webhook) log("DISCORD_WEBHOOK_URL not set: team notifications are skipped");
const reviewsWebhook = discordWebhookUrl("DISCORD_REVIEWS_WEBHOOK_URL");
if (!vouchWebhook) log("DISCORD_VOUCH_WEBHOOK_URL not set: completed orders are not posted");
if (!reviewsWebhook) log("DISCORD_REVIEWS_WEBHOOK_URL not set: approved reviews are not posted");

const avatarFor = async (userId: number | null) =>
  userId ? ((await fetchAvatarUrls([userId]).catch(() => ({}) as Record<number, string>))[userId] ?? null) : null;

await boss.work<NotifyJob>(QUEUES.notify, async ([job]) => {
  if (job.data.kind === "reviewApproved") {
    if (!reviewsWebhook) return;
    const review = await getApprovedReviewForDiscord(job.data.reviewId);
    if (!review) return; // rejected again or deleted meanwhile
    await postToDiscord(reviewsWebhook, reviewMessage(review, await avatarFor(review.robloxUserId)));
    return log(`posted review ${job.data.reviewId} to Discord`);
  }
  const target = job.data.kind === "orderCompleted" ? vouchWebhook : webhook;
  if (!target) return;
  const order = await getOrderSummary(job.data.orderId);
  if (!order) return; // deleted meanwhile: nothing to say
  // The order may have moved on since the job was queued (e.g. an admin already handled it).
  if (job.data.kind === "paymentClaimed" && !(order.status === "pending" && order.paymentStatus === "submitted"))
    return;
  if (job.data.kind === "orderCompleted" && order.status !== "completed") return;
  // Buyer's Roblox avatar for the message thumbnail; a Roblox hiccup just means no picture.
  const avatarUrl = order.robloxUserId
    ? ((await fetchAvatarUrls([order.robloxUserId]).catch(() => ({}) as Record<number, string>))[order.robloxUserId] ??
      null)
    : null;
  const data = job.data;
  const message =
    data.kind === "orderCompleted"
      ? vouchMessage(order, await getCompletedNumber(order.completedAt ?? order.createdAt), avatarUrl)
      : data.kind === "paymentClaimed"
        ? paymentClaimedMessage(order, avatarUrl)
        : data.kind === "newOrder"
          ? newOrderMessage(order, avatarUrl)
          : null;
  // A job type this worker doesn't know (e.g. queued by a newer web app): skip, never guess.
  if (!message) return log(`skipped unknown notification: ${(data as { kind: string }).kind} ${order.id}`);
  await postToDiscord(target, message); // throws → pg-boss retries with backoff
  log(`notified Discord: ${job.data.kind} ${order.id}`);
});

log("running — jobs: " + Object.values(QUEUES).join(", "));

async function shutdown(signal: string) {
  log(`${signal}: finishing current jobs…`);
  await boss.stop({ graceful: true, timeout: 20_000 });
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
