// Post the approved reviews shown on the site to a Discord channel (the public "vouch" / review channel).
//   npm run reviews:discord -- --example            newest review only (a test)
//   npm run reviews:discord -- --dry-run            count them, send nothing
//   npm run reviews:discord                         all of them, oldest first, one message each
//   npm run reviews:discord -- --from 40            resume after an interruption (skip the first 39)
//   npm run reviews:discord -- --env DISCORD_VOUCH_WEBHOOK_URL   send to another webhook variable
// Webhook: DISCORD_REVIEWS_WEBHOOK_URL in .env.local (never printed). Reviews come from the live
// site's public list (/api/reviews: masked names, no order ID, price or contact), so this works
// from any computer without database access. Messages are silent (no push / sound for members).
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd());

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
const flag = (name) => process.argv.includes(`--${name}`);

const SITE_URL = (arg("site") ?? "https://mosherblox.com").replace(/\/$/, "");
const ENV_NAME = arg("env") ?? "DISCORD_REVIEWS_WEBHOOK_URL";
const EXAMPLE = flag("example");
const DRY_RUN = flag("dry-run");
const FROM = Math.max(1, Number(arg("from") ?? 1) || 1);

const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;
const SOFT_PINK = 0xfbc4d8;
const SUPPRESS_NOTIFICATIONS = 4096;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Buyer text in Discord markdown: escape anything that would format it. */
const md = (text) => text.replace(/[\\*_~`|>[\]()#-]/g, (c) => `\\${c}`);
const stars = (rating) => "★".repeat(rating) + "☆".repeat(5 - rating);

async function getJson(url) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (response.ok) return response.json();
    // The public list is rate-limited per IP: wait and try again.
    if ((response.status === 429 || response.status >= 500) && attempt < 8) {
      await sleep(5_000 * attempt);
      continue;
    }
    throw new Error(`${url} answered ${response.status}`);
  }
}

async function loadReviews() {
  const first = await getJson(`${SITE_URL}/api/reviews?page=1`);
  const pages = EXAMPLE ? 1 : first.pages;
  const all = [...first.items];
  for (let page = 2; page <= pages; page++) {
    await sleep(1_200);
    all.push(...(await getJson(`${SITE_URL}/api/reviews?page=${page}`)).items);
    process.stdout.write(`\rReading reviews: page ${page}/${pages}`);
  }
  if (pages > 1) process.stdout.write("\n");
  // Newest first on the site → oldest first in Discord, so the newest ends up at the bottom.
  const unique = [...new Map(all.map((review) => [review.id, review])).values()];
  return EXAMPLE ? unique.slice(0, 1) : unique.reverse();
}

function reviewMessage(review, number) {
  const quote = review.body
    .trim()
    .split("\n")
    .map((line) => `> ${md(line) || "​"}`)
    .join("\n");
  return {
    username: "MOSHERBLOX",
    avatar_url: `${SITE_URL}/apple-icon.png`,
    allowed_mentions: { parse: [] },
    flags: SUPPRESS_NOTIFICATIONS,
    embeds: [
      {
        author: { name: "MOSHERBLOX", url: SITE_URL, icon_url: `${SITE_URL}/apple-icon.png` },
        title: "୨୧ ﹒ ulasan pembeli ﹒ ♡",
        url: `${SITE_URL}/id`,
        description: [
          `## ${stars(review.rating)}`,
          quote,
          "",
          `♡ ﹒ **${md(review.item.id)}**`,
          `♡ ﹒ dari **${md(review.name)}**`,
        ].join("\n"),
        color: SOFT_PINK,
        ...(review.avatarUrl ? { thumbnail: { url: review.avatarUrl } } : {}),
        footer: {
          text: EXAMPLE
            ? `${review.rating}/5 ﹒ ♡`
            : `ulasan ke-${number.toLocaleString("id-ID")} ﹒ ${review.rating}/5 ﹒ ♡`,
        },
        timestamp: review.createdAt,
      },
    ],
  };
}

async function post(url, body) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${url}?wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) return;
    if (response.status === 429 && attempt < 10) {
      const data = await response.json().catch(() => ({}));
      await sleep(Math.ceil((Number(data.retry_after) || 2) * 1000) + 250);
      continue;
    }
    if (response.status >= 500 && attempt < 5) {
      await sleep(3_000 * attempt);
      continue;
    }
    throw new Error(`Discord answered ${response.status} ${response.statusText}`);
  }
}

const webhook = process.env[ENV_NAME]?.trim();
if (!DRY_RUN && (!webhook || !WEBHOOK.test(webhook))) {
  console.error(`${ENV_NAME} is missing or is not a Discord webhook URL. Put it in .env.local first.`);
  process.exit(1);
}

const reviews = await loadReviews();
console.log(`${reviews.length} approved review${reviews.length === 1 ? "" : "s"} on ${SITE_URL}.`);
if (DRY_RUN) process.exit(0);

let sent = 0;
for (let i = FROM - 1; i < reviews.length; i++) {
  try {
    await post(webhook, reviewMessage(reviews[i], i + 1));
  } catch (error) {
    console.error(`\nStopped at review ${i + 1}: ${error.message}. Resume with: --from ${i + 1}`);
    process.exit(1);
  }
  sent++;
  process.stdout.write(`\rSent ${i + 1}/${reviews.length}`);
  // A webhook may post about 30 messages a minute to one channel.
  if (i < reviews.length - 1) await sleep(2_100);
}
process.stdout.write("\n");
console.log(`Done: ${sent} message${sent === 1 ? "" : "s"} sent to ${ENV_NAME}.`);
