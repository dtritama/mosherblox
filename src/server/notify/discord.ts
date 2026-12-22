import "server-only";
import { formatIDR, formatNumber } from "@/i18n/format";
import { maskUsername } from "@/lib/mask";
import type { DiscordReview } from "@/server/reviews";

/**
 * Discord webhook messages for the store team's private channel, and the public vouch
 * (`vouchMessage`, its own webhook: masked buyer name, no order ID, price or contact data).
 * What the team needs to act: the Roblox account to deliver to (with avatar), what was bought and
 * the exact amount to find in the bank history. No WhatsApp number or other contact data leaves
 * our server; the full details are one click away in the admin panel.
 */

export interface OrderSummary {
  id: string;
  /** Made while the store was closed. */
  isPreorder: boolean;
  kind: "robux" | "product";
  item: string;
  productName: string;
  robuxAmount: number | null;
  robuxMethod: "send-username" | "gamepass" | null;
  /** Roblox username (or email for voucher products). */
  account: string;
  robloxUserId: number | null;
  robloxDisplayName: string | null;
  /** Price + fee, before the unique code. */
  subtotal: number;
  uniqueCode: number;
  total: number;
  createdAt: string;
  completedAt: string | null;
  hasProof: boolean;
  /** Bank / e-wallet the buyer transfers to; null = QRIS. */
  paymentName: string | null;
}

const WEBHOOK = /^https:\/\/(?:canary\.|ptb\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

/**
 * Team channel by default; `DISCORD_VOUCH_WEBHOOK_URL` = the public "pesanan selesai" channel,
 * `DISCORD_DELIVERY_WEBHOOK_URL` = orders the delivery bot couldn't finish.
 */
export function discordWebhookUrl(
  name:
    | "DISCORD_WEBHOOK_URL"
    | "DISCORD_VOUCH_WEBHOOK_URL"
    | "DISCORD_REVIEWS_WEBHOOK_URL"
    | "DISCORD_DELIVERY_WEBHOOK_URL" = "DISCORD_WEBHOOK_URL",
): string | null {
  const url = process.env[name]?.trim();
  if (!url) return null;
  if (!WEBHOOK.test(url)) {
    console.error(`[notify] ${name} is not a Discord webhook URL — ignoring it`);
    return null;
  }
  return url;
}

const adminUrl = (orderId: string) =>
  `${(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "")}/admin/orders/${orderId}`;

/** Always the real site: Discord fetches the avatar from it, also for local tests. */
const SITE_URL = "https://mosherblox.com";

const LIME = 0xa5e34a;
const PINK = 0xf04f82;
/** Public vouch. */
const SOFT_PINK = 0xfbc4d8;
/** Discord message flag (1 << 12). */
const SUPPRESS_NOTIFICATIONS = 4096;

const snowflakes = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^\d{15,21}$/.test(id))
    .slice(0, 10);

export interface Mentions {
  users: string[];
  roles: string[];
}

/**
 * Who the "Saya sudah bayar" ping tags: DISCORD_MENTION_ROLE_IDS (roles) and/or
 * DISCORD_MENTION_USER_IDS (people), both comma-separated snowflakes.
 */
export function mentionTargets(): Mentions {
  return {
    users: snowflakes(process.env.DISCORD_MENTION_USER_IDS),
    roles: snowflakes(process.env.DISCORD_MENTION_ROLE_IDS),
  };
}

/** Text from buyers/catalog shown in Discord markdown: escape anything that would format it. */
const md = (text: string) => text.replace(/[\\*_~`|>[\]()#-]/g, (c) => `\\${c}`);

const METHOD_LABEL = { "send-username": "Send Username", gamepass: "Via Gamepass" } as const;

/** The order card both pings share: Roblox avatar, account, what was bought, money, proof. */
function orderEmbed(
  order: OrderSummary,
  options: { heading: string; description: string; color: number; avatarUrl: string | null },
) {
  const isRobux = order.kind === "robux" && order.robuxAmount !== null;
  const robux = isRobux ? `${formatNumber(order.robuxAmount!, "id")} Robux` : null;
  const account = order.robloxDisplayName
    ? `**${md(order.robloxDisplayName)}** (@${md(order.account)})${order.robloxUserId ? `\nID ${order.robloxUserId}` : ""}`
    : `**${md(order.account)}**`;
  const fields = [
    { name: "Akun Roblox", value: account, inline: true },
    isRobux
      ? {
          name: "Jumlah",
          value: `**${robux}**\n${METHOD_LABEL[order.robuxMethod ?? "send-username"]}`,
          inline: true,
        }
      : { name: "Item", value: `**${md(order.item)}**\n${md(order.productName)}`, inline: true },
    {
      name: "Total bayar",
      value: `**${formatIDR(order.total)}**\n${formatIDR(order.subtotal)} + kode unik ${order.uniqueCode}`,
      inline: true,
    },
    { name: "Bayar lewat", value: order.paymentName ? md(order.paymentName) : "QRIS", inline: true },
    { name: "Bukti transfer", value: order.hasProof ? "Ada, lihat di admin" : "Tidak ada", inline: true },
    { name: "Pesanan", value: `\`${order.id}\``, inline: true },
  ];
  return {
    author: { name: order.isPreorder ? `${options.heading} · PRE-ORDER` : options.heading },
    title: isRobux
      ? `${robux} untuk ${order.robloxDisplayName ?? order.account}`
      : `${order.item} · ${order.productName}`,
    url: adminUrl(order.id),
    description: order.isPreorder
      ? `${options.description}\n**Pre-order:** dibuat saat toko tutup, dikirim setelah toko buka lagi.`
      : options.description,
    color: options.color,
    ...(options.avatarUrl ? { thumbnail: { url: options.avatarUrl } } : {}),
    fields,
    footer: { text: "MOSHERBLOX · klik judul untuk membuka pesanan di admin" },
    timestamp: order.createdAt,
  };
}

/** The ping that needs action: tags the configured people (and nobody else). */
export function paymentClaimedMessage(
  order: OrderSummary,
  avatarUrl: string | null = null,
  mentions: Mentions = mentionTargets(),
) {
  return {
    username: "MOSHERBLOX",
    // Mentions appear only in `content` (embeds never notify anyone).
    content: [
      ...mentions.roles.map((id) => `<@&${id}>`),
      ...mentions.users.map((id) => `<@${id}>`),
      `Pembayaran perlu dicek${order.isPreorder ? " (pre-order)" : ""}: \`${order.id}\``,
    ].join(" "),
    // Only these roles/users may be pinged — never @everyone/@here, whatever ends up in the text.
    allowed_mentions: { parse: [], roles: mentions.roles, users: mentions.users },
    embeds: [
      orderEmbed(order, {
        heading: "Pembeli bilang sudah bayar",
        description: `Cek mutasi ${order.paymentName ? md(order.paymentName) : "GoPay merchant (QRIS)"}: harus ada uang masuk **tepat ${formatIDR(order.total)}**.`,
        color: PINK,
        avatarUrl,
      }),
    ],
  };
}

export function newOrderMessage(order: OrderSummary, avatarUrl: string | null = null) {
  return {
    username: "MOSHERBLOX",
    allowed_mentions: { parse: [] },
    embeds: [
      orderEmbed(order, {
        heading: "Pesanan baru",
        description: "Menunggu pembayaran dari pembeli.",
        color: LIME,
        avatarUrl,
      }),
    ],
  };
}

/**
 * Public "pesanan selesai" message for buyers. Only what the site's leaderboard shows as well: the
 * masked Roblox name and avatar. Voucher orders (delivered to an email) show no buyer at all.
 */
export function vouchMessage(order: OrderSummary, number: number, avatarUrl: string | null = null) {
  const isRobux = order.kind === "robux" && order.robuxAmount !== null;
  const buyer = order.account.includes("@") ? null : maskUsername(order.account);
  return {
    username: "MOSHERBLOX",
    avatar_url: `${SITE_URL}/apple-icon.png`,
    allowed_mentions: { parse: [] },
    // Like "@silent": no sound or push for members.
    flags: SUPPRESS_NOTIFICATIONS,
    embeds: [
      {
        author: { name: "MOSHERBLOX", url: SITE_URL, icon_url: `${SITE_URL}/apple-icon.png` },
        title: "୨୧ ﹒ pesanan selesai ﹒ ♡",
        url: SITE_URL,
        // Text ornaments (no emoji), the same one on each line, so the text lines up.
        description: [
          "₊˚ ⊹ ︶︶︶︶ ୨୧ ︶︶︶︶ ⊹ ˚₊",
          "",
          `♡ ﹒ **${md(isRobux ? `${formatNumber(order.robuxAmount!, "id")} Robux` : order.item)}**`,
          `♡ ﹒ ${isRobux ? METHOD_LABEL[order.robuxMethod ?? "send-username"] : md(order.productName)}`,
          `♡ ﹒ untuk **${buyer ? md(buyer) : "pembeli tersayang"}**`,
          "",
          "*makasih untuk ordernya kak, ditunggu next ordernya yahh >.< !*",
        ].join("\n"),
        color: SOFT_PINK,
        ...(avatarUrl && buyer ? { thumbnail: { url: avatarUrl } } : {}),
        footer: { text: `pesanan ke-${formatNumber(Math.max(1, number), "id")} ﹒ ♡` },
        timestamp: order.completedAt ?? order.createdAt,
      },
    ],
  };
}

/**
 * Public review channel: an approved review with its stars, text, item and the masked buyer (what
 * the site shows). Silent, mentions nobody. Same look as `scripts/post-reviews-discord.mjs` (which
 * posted the older reviews) — change both together.
 */
export function reviewMessage(review: DiscordReview, avatarUrl: string | null = null) {
  const quote = review.body
    .trim()
    .split("\n")
    .map((line) => `> ${md(line) || "\u200b"}`)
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
          `## ${"★".repeat(review.rating)}${"☆".repeat(5 - review.rating)}`,
          quote,
          "",
          `♡ ﹒ **${md(review.item.id)}**`,
          `♡ ﹒ dari **${md(review.name)}**`,
        ].join("\n"),
        color: SOFT_PINK,
        ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
        footer: { text: `ulasan ke-${formatNumber(review.number, "id")} ﹒ ${review.rating}/5 ﹒ ♡` },
        timestamp: review.createdAt,
      },
    ],
  };
}

/** Posts a message. Throws on failure so the job is retried (429 / 5xx / network). */
export async function postToDiscord(url: string, body: object) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Discord webhook answered ${response.status} ${response.statusText}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Automatic delivery (team channel). Only the Roblox account, amount and what went wrong: no
// WhatsApp number, price or screenshot (that is in the admin panel).
// ---------------------------------------------------------------------------------------------

export interface DeliveryNotice {
  orderId: string;
  status: string;
  account: string;
  robloxUserId: number;
  amount: number;
  /** Robux that already arrived (an order can go out in parts). */
  sentAmount: number;
  dryRun: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  agentName: string | null;
}

/** Why an admin has to look, in plain words. */
const DELIVERY_PROBLEMS: Record<string, string> = {
  REFUSED: "Roblox menolak pengiriman (tidak ada Robux yang keluar).",
  UNCLEAR: "Bot tidak yakin pengirimannya berhasil.",
  BALANCE_MISMATCH: "Saldo pengirim tidak turun sesuai jumlah.",
  NO_SCREENSHOT: "Bot bilang terkirim tapi tidak ada screenshot.",
  STUCK_SENDING: "Bot berhenti saat mengirim dan tidak kasih kabar.",
  TOO_MANY_ATTEMPTS: "Bot gagal beberapa kali sebelum menekan Send.",
  DRY_RUN: "Uji coba (dry run): berhenti sebelum Send, cek screenshot-nya.",
};

/** A job that needs a person: tags the same people as "Saya sudah bayar". */
export function deliveryProblemMessage(
  delivery: DeliveryNotice,
  avatarUrl: string | null = null,
  mentions: Mentions = mentionTargets(),
) {
  const test = delivery.errorCode === "DRY_RUN";
  // After Send without proof: only the sender's history tells whether the Robux left.
  const sentMaybe = delivery.status === "needs_check" && !delivery.dryRun;
  const n = (robux: number) => formatNumber(robux, "id");
  const next = sentMaybe
    ? "**Jangan kirim ulang** sebelum cek riwayat transaksi akun pengirim: Robux mungkin sudah terkirim."
    : delivery.sentAmount > 0
      ? `**Kirim sisanya saja: ${n(delivery.amount - delivery.sentAmount)} Robux.** ${n(delivery.sentAmount)} Robux sudah sampai ke pembeli.`
      : test
        ? "Tidak ada Robux yang keluar. Status pesanan kembali ke **Dibayar**."
        : "Tidak ada Robux yang keluar. Status pesanan kembali ke **Dibayar**, tolong proses manual.";
  return {
    username: "MOSHERBLOX",
    content: [
      ...mentions.roles.map((id) => `<@&${id}>`),
      ...mentions.users.map((id) => `<@${id}>`),
      test
        ? `Uji coba bot selesai: \`${delivery.orderId}\``
        : sentMaybe
          ? `Pengiriman bot perlu dicek: \`${delivery.orderId}\``
          : `Bot gagal kirim, tolong diproses admin: \`${delivery.orderId}\``,
    ].join(" "),
    allowed_mentions: { parse: [], roles: mentions.roles, users: mentions.users },
    embeds: [
      {
        author: { name: test ? "Uji coba pengiriman" : sentMaybe ? "Cek dulu" : "Proses manual" },
        title: `${formatNumber(delivery.amount, "id")} Robux untuk @${delivery.account}`,
        url: adminUrl(delivery.orderId),
        description: [
          DELIVERY_PROBLEMS[delivery.errorCode ?? ""] ?? "Pengiriman otomatis tidak selesai.",
          delivery.errorMessage ? `> ${md(delivery.errorMessage)}` : null,
          next,
        ]
          .filter(Boolean)
          .join("\n"),
        color: PINK,
        ...(avatarUrl ? { thumbnail: { url: avatarUrl } } : {}),
        fields: [
          { name: "Akun Roblox", value: `@${md(delivery.account)}\nID ${delivery.robloxUserId}`, inline: true },
          { name: "Agent", value: delivery.agentName ? md(delivery.agentName) : "-", inline: true },
          { name: "Pesanan", value: `\`${delivery.orderId}\``, inline: true },
        ],
        footer: { text: "MOSHERBLOX · klik judul untuk membuka pesanan di admin" },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function agentPausedMessage(
  agent: { name: string; pauseReason: string | null; balance: number | null; senderUsername: string | null },
  mentions: Mentions = mentionTargets(),
) {
  return {
    username: "MOSHERBLOX",
    content: [
      ...mentions.roles.map((id) => `<@&${id}>`),
      ...mentions.users.map((id) => `<@${id}>`),
      `Agent pengiriman **${md(agent.name)}** berhenti sendiri.`,
    ].join(" "),
    allowed_mentions: { parse: [], roles: mentions.roles, users: mentions.users },
    embeds: [
      {
        title: `${agent.name} dijeda`,
        description: [
          agent.pauseReason ? md(agent.pauseReason) : null,
          "Pesanan di antrian tetap aman dan diambil agent lain (kalau ada). Cek HP-nya (aplikasi Roblox, login, tombol), lalu lanjutkan agent di admin.",
        ]
          .filter(Boolean)
          .join("\n"),
        color: PINK,
        fields: [
          { name: "Akun pengirim", value: agent.senderUsername ? `@${md(agent.senderUsername)}` : "-", inline: true },
          {
            name: "Saldo",
            value: agent.balance === null ? "-" : `${formatNumber(agent.balance, "id")} Robux`,
            inline: true,
          },
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function deliveryBacklogMessage(info: { waiting: number; oldestMinutes: number; agentsOnline: number }) {
  return {
    username: "MOSHERBLOX",
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: info.agentsOnline === 0 ? "Tidak ada agent pengiriman yang online" : "Antrian pengiriman lambat",
        description: `${formatNumber(info.waiting, "id")} pesanan menunggu, yang paling lama sudah ${info.oldestMinutes} menit. Agent online: ${info.agentsOnline}.`,
        color: PINK,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** The switcher moved on from an account: the team may want to top it up or check it. No tag. */
export function senderRefusedMessage(sender: {
  username: string;
  balance: number | null;
  limitedUntil: Date | null;
  limitReason: string | null;
}) {
  const limited = sender.limitedUntil !== null && sender.limitedUntil > new Date();
  return {
    username: "MOSHERBLOX",
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: `Akun pengirim @${sender.username} ${limited ? "kena limit" : "saldonya kurang"}`,
        description: limited
          ? `${sender.limitReason ? `${md(sender.limitReason)}. ` : ""}Akun ini diistirahatkan sampai <t:${Math.floor(sender.limitedUntil!.getTime() / 1000)}:f>, pesanan dikirim dari akun lain.`
          : `Saldo sekarang ${sender.balance === null ? "tidak diketahui" : `${formatNumber(sender.balance, "id")} Robux`}. Pesanan yang lebih besar dikirim dari akun lain. Isi ulang kalau perlu.`,
        color: PINK,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** The stored cookie no longer logs in: tags the team (the account may be logged out on the phone too). */
export function senderCookieMessage(username: string, mentions: Mentions = mentionTargets()) {
  return {
    username: "MOSHERBLOX",
    content: [
      ...mentions.roles.map((id) => `<@&${id}>`),
      ...mentions.users.map((id) => `<@${id}>`),
      `Cookie akun pengirim **@${md(username)}** tidak berlaku lagi.`,
    ].join(" "),
    allowed_mentions: { parse: [], roles: mentions.roles, users: mentions.users },
    embeds: [
      {
        title: `Cookie @${username} tidak berlaku`,
        description:
          "Roblox mengeluarkan sesi ini (logout, ganti password, atau dianggap login baru). Akun ini tidak dipakai mengirim sampai cookie baru dimasukkan di Admin → Pengiriman. Cek juga apakah HP-nya masih login.",
        color: PINK,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}
