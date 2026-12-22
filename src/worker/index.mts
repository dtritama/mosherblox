/**
 * MOSHERBLOX background worker — a separate Node process next to the web app.
 *   dev:   npm run worker            (reads .env.local like Next.js does)
 *   prod:  npm run worker:build  →  node --conditions=react-server dist/worker.mjs
 *
 * Jobs (pg-boss, stored in Postgres):
 * - orders.expire   every minute: expire unpaid orders past their payment window
 * - delivery.watch  every minute: free stale delivery jobs, flag stuck sends, warn about a backlog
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
const {
  agentPausedMessage,
  deliveryBacklogMessage,
  deliveryProblemMessage,
  discordWebhookUrl,
  newOrderMessage,
  paymentClaimedMessage,
  postToDiscord,
  reviewMessage,
  senderCookieMessage,
  senderRefusedMessage,
  vouchMessage,
} = await import("@/server/notify/discord");
const { getAgentForNotice, getDeliveryForNotice, getSenderForNotice, watchDeliveries } =
  await import("@/server/delivery/service");
const { refreshDueSenders } = await import("@/server/delivery/senders");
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

// --- delivery.watch ------------------------------------------------------------------------
/** Backlog warnings at most this often (one team ping per stretch, not one a minute). */
const BACKLOG_PING_MS = 30 * 60_000;
/** Warn when the oldest waiting job is older than this, or when jobs wait and no agent is online. */
const BACKLOG_MINUTES = 10;
let lastBacklogPing = 0;
await boss.schedule(QUEUES.watchDeliveries, "* * * * *", null, { tz: "Asia/Jakarta" });
await boss.work(QUEUES.watchDeliveries, async () => {
  // Sender accounts with a cookie: login still valid, real balance (every few minutes each).
  const senders = await refreshDueSenders().catch((error: unknown) => {
    console.error(new Date().toISOString(), "[worker] sender check failed", error);
    return { checked: 0, invalid: [] as string[] };
  });
  for (const username of senders.invalid) {
    log(`delivery: cookie of @${username} no longer works`);
    await boss.send(QUEUES.notify, { kind: "senderCookie", username } satisfies NotifyJob);
  }
  const watch = await watchDeliveries();
  if (watch.requeued > 0) log(`delivery: ${watch.requeued} job(s) back in the queue (lease over)`);
  if (watch.missed.length > 0) log(`delivery: queued ${watch.missed.join(", ")} (paid, but not in the queue yet)`);
  for (const deliveryId of watch.problems) {
    log(`delivery: ${deliveryId} needs an admin`);
    await boss.send(QUEUES.notify, { kind: "deliveryProblem", deliveryId } satisfies NotifyJob);
  }
  const slow = watch.waiting > 0 && (watch.agentsOnline === 0 || watch.oldestWaitingMinutes >= BACKLOG_MINUTES);
  if (slow && Date.now() - lastBacklogPing > BACKLOG_PING_MS) {
    lastBacklogPing = Date.now();
    log(
      `delivery: ${watch.waiting} waiting, oldest ${watch.oldestWaitingMinutes} min, ${watch.agentsOnline} agent(s) online`,
    );
    await boss.send(QUEUES.notify, {
      kind: "deliveryBacklog",
      waiting: watch.waiting,
      oldestMinutes: watch.oldestWaitingMinutes,
      agentsOnline: watch.agentsOnline,
    } satisfies NotifyJob);
  }
});

// --- notify.discord --------------------------------------------------------------------------
const webhook = discordWebhookUrl();
const vouchWebhook = discordWebhookUrl("DISCORD_VOUCH_WEBHOOK_URL");
if (!webhook) log("DISCORD_WEBHOOK_URL not set: team notifications are skipped");
const reviewsWebhook = discordWebhookUrl("DISCORD_REVIEWS_WEBHOOK_URL");
// Orders the bot couldn't finish; without their own channel they go to the team channel.
const deliveryWebhook = discordWebhookUrl("DISCORD_DELIVERY_WEBHOOK_URL") ?? webhook;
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
  // Automatic delivery: team channel only.
  if (job.data.kind === "deliveryProblem") {
    if (!deliveryWebhook) return;
    const delivery = await getDeliveryForNotice(job.data.deliveryId);
    // An admin already handled it.
    if (delivery?.status !== "failed" && delivery?.status !== "needs_check") return;
    await postToDiscord(deliveryWebhook, deliveryProblemMessage(delivery, await avatarFor(delivery.robloxUserId)));
    return log(`notified Discord: delivery problem ${delivery.orderId}`);
  }
  if (job.data.kind === "agentPaused") {
    if (!webhook) return;
    const agent = await getAgentForNotice(job.data.agentId);
    if (!agent?.pausedAt) return; // resumed meanwhile
    await postToDiscord(webhook, agentPausedMessage(agent));
    return log(`notified Discord: agent ${agent.name} paused`);
  }
  if (job.data.kind === "senderRefused") {
    if (!webhook) return;
    const sender = await getSenderForNotice(job.data.senderId);
    if (!sender) return;
    await postToDiscord(webhook, senderRefusedMessage(sender));
    return log(`notified Discord: sender @${sender.username} refused`);
  }
  if (job.data.kind === "senderCookie") {
    if (!webhook) return;
    await postToDiscord(webhook, senderCookieMessage(job.data.username));
    return log(`notified Discord: cookie of @${job.data.username}`);
  }
  if (job.data.kind === "deliveryBacklog") {
    if (!webhook) return;
    await postToDiscord(webhook, deliveryBacklogMessage(job.data));
    return log("notified Discord: delivery backlog");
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
