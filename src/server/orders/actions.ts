"use server";

import type {
  ClaimPaymentResult,
  CreateOrderResult,
  FindOrderResult,
  LimitedOrderInput,
  ProductOrderInput,
  RobuxGroupOrderInput,
  RobuxOrderInput,
} from "@/lib/orders/types";
import { MAX_GROUP_ACCOUNTS } from "@/lib/orders/types";
import type { OrderErrorCode } from "@/lib/validation";
import { acceptsAmount } from "@/data/payments";
import type { RobuxMethodId } from "@/data/robux";
import {
  LIMITS,
  normalizeWhatsapp,
  PLUS_BACKUP_CODES,
  sanitizeBackupCode,
  validatePlusOrder,
} from "@/lib/validation";
import { PLUS_SLUG } from "@/data/products";
import {
  deleteLoginImage,
  loginVaultReady,
  saveLoginImage,
  sealLogin,
  type PlusLogin,
} from "@/server/orders/login-vault";
import { quoteProductOrder, quoteRobuxOrder, type OrderQuote, type QuoteResult } from "@/server/orders/quote";
import { claimPayment, createOrder, createOrderGroup, findOrder, ItemTakenError } from "@/server/orders/service";
import { deleteProof, saveProof } from "@/server/payments/proof-storage";
import { rateLimit } from "@/server/rate-limit";
import { resolveCheckoutPayment } from "@/server/payment-methods";
import { getFreshSettings } from "@/server/settings";
import { NotEnoughStockError } from "@/server/delivery/stock";
import { notifyTeam } from "@/server/jobs/queue";
import { after } from "next/server";
import { updateTag } from "next/cache";
import { LIMITED_SLUG } from "@/data/limiteds";
import { acceptsTradeTerms, cleanLimitedNote } from "@/lib/limited-catalog";
import { getFreshLimitedCatalog, LIMITEDS_TAG } from "@/server/limiteds";
import { isProductSoldOut, isRobuxMethodSoldOut, type SiteSettings } from "@/lib/settings";
import { getProductBySlug, type CatalogSources } from "@/lib/catalog";
import { getFreshGamepassCatalog } from "@/server/gamepasses";
import { getFreshShopCatalog } from "@/server/shop";
import { lookupRobloxUser } from "@/server/roblox/users";
import { hasReview } from "@/server/reviews";

/**
 * Server Actions the checkout and Check Order page call (through `orderService`).
 * Anyone can POST to these, so every argument is treated as untrusted: shapes are checked
 * here, values by the shared validation rules, and prices are computed on the server.
 * Errors come back as codes — never stack traces or raw rows.
 */

const str = (value: unknown, max = 300) => (typeof value === "string" ? value.slice(0, max) : "");

async function create(
  quote: QuoteResult,
  settings: SiteSettings,
  acceptedPreorder: boolean,
  /** Roblox Plus: the login to store (encrypted) with the order. */
  login?: { data: PlusLogin; image: File | null },
  catalog?: CatalogSources,
  /** Limited items: the buyer's note to the admin. */
  note?: string,
  itemStock?: number,
): Promise<CreateOrderResult> {
  // Closed by the owner: only as a pre-order the buyer agreed to (a page opened before shows the
  // disclaimer after this error). Open again meanwhile = a normal order, whatever the page showed.
  const isPreorder = !settings.storeOpen;
  if (isPreorder && !acceptedPreorder) return { ok: false, error: "storeClosed" };
  if (!quote.ok) return { ok: false, error: "invalid", fields: quote.fields };
  // Out of stock (admin settings), checked on the server whatever the page showed.
  const { kind, robuxMethod, productSlug } = quote.quote;
  const soldOut =
    kind === "robux"
      ? robuxMethod !== null && isRobuxMethodSoldOut(settings.soldOut, robuxMethod)
      : productSlug !== null && isProductSoldOut(settings.soldOut, productSlug);
  if (soldOut) return { ok: false, error: "soldOut" };
  if (kind === "robux" && settings.robuxStock !== null && (quote.quote.robuxAmount ?? 0) > settings.robuxStock) {
    return { ok: false, error: "notEnoughStock" };
  }
  if (!(await rateLimit("createOrder"))) return { ok: false, error: "rateLimited" };
  if (productSlug === LIMITED_SLUG && !(await rateLimit("limitedOrder"))) return { ok: false, error: "rateLimited" };

  // The Roblox account the order is for: looked up here, whatever the browser showed.
  const deliversToUsername =
    kind === "robux" || (productSlug !== null && getProductBySlug(productSlug, catalog)?.delivery !== "voucher");
  let roblox: Pick<typeof quote.quote, "account" | "robloxUserId" | "robloxDisplayName"> = {
    account: quote.quote.account,
  };
  if (deliversToUsername) {
    try {
      const user = await lookupRobloxUser(quote.quote.account.toLowerCase());
      if (!user) return { ok: false, error: "invalid", fields: { account: "robloxNotFound" } };
      roblox = { account: user.name, robloxUserId: user.id, robloxDisplayName: user.displayName };
    } catch (error) {
      // Roblox down: don't block sales; the admin sees the order without a Roblox ID.
      console.warn("[orders] Roblox lookup failed, continuing:", error instanceof Error ? error.message : error);
    }
  }

  // Roblox Plus: the backup-code photo is encrypted to disk first (removed again if the order fails).
  let image: { file: string; type: string } | null = null;
  if (login?.image) {
    const saved = await saveLoginImage(login.image);
    if (!saved.ok) return { ok: false, error: "invalid", fields: { backupCodes: "codesImageInvalid" } };
    image = { file: saved.file, type: saved.type };
  }

  try {
    const order = await createOrder({ ...quote.quote, ...roblox }, {
      expiryMinutes: settings.orderExpiryMinutes,
      isPreorder,
      autoStock: kind === "robux" && settings.robuxStockAuto,
      note,
      itemStock,
      ...(login ? { login: (orderId: string) => sealLogin(orderId, login.data, image) } : {}),
    });
    // Optional ping for every new order (DISCORD_NOTIFY_NEW_ORDERS=1); after the response is sent.
    if (process.env.DISCORD_NOTIFY_NEW_ORDERS === "1") after(() => notifyTeam({ kind: "newOrder", orderId: order.id }));
    return { ok: true, order };
  } catch (error) {
    if (image) await deleteLoginImage(image.file).catch(() => undefined);
    if (error instanceof NotEnoughStockError) return { ok: false, error: "notEnoughStock" };
    if (error instanceof ItemTakenError) return { ok: false, error: "itemTaken" };
    console.error("[orders] create failed", error);
    return { ok: false, error: "unavailable" };
  }
}

/** The payment method as it is now (a deleted or switched-off one → null → "pick a payment"). */
async function paymentChoice(id: unknown) {
  try {
    return await resolveCheckoutPayment(str(id, 40));
  } catch (error) {
    console.error("[orders] payment method lookup failed", error);
    return "unavailable" as const;
  }
}

export async function createRobuxOrderAction(input: RobuxOrderInput): Promise<CreateOrderResult> {
  const raw = (input ?? {}) as Partial<Record<keyof RobuxOrderInput, unknown>>;
  // Prices and expiry come from the admin settings, read fresh (never the cached copy the page used).
  const [settings, payment] = await Promise.all([getFreshSettings(), paymentChoice(raw.paymentId)]);
  if (payment === "unavailable") return { ok: false, error: "unavailable" };
  return create(
    quoteRobuxOrder(
      {
        method: str(raw.method, 32) as RobuxMethodId,
        amount: typeof raw.amount === "number" ? raw.amount : Number.NaN,
        account: str(raw.account),
        whatsapp: str(raw.whatsapp, 32),
        paymentId: str(raw.paymentId, 40),
        confirmed2sv: raw.confirmed2sv === true,
        confirmedAccount: raw.confirmedAccount === true,
        acceptedPreorder: raw.acceptedPreorder === true,
      },
      payment,
      settings.robuxRates,
    ),
    settings,
    raw.acceptedPreorder === true,
  );
}

/**
 * One Robux checkout for several Roblox accounts (Send Username only, up to MAX_GROUP_ACCOUNTS):
 * every account is priced, limited and looked up on its own, then all orders are created
 * together with one payment. Field errors for account n (0 = the main one) come back as
 * `account`, `amount`, `confirmAccount` for the first and `account-n`, `amount-n`,
 * `confirmAccount-n` for the others.
 */
export async function createRobuxGroupOrderAction(input: RobuxGroupOrderInput): Promise<CreateOrderResult> {
  const raw = (input ?? {}) as Partial<Record<keyof RobuxGroupOrderInput, unknown>>;
  const lines = Array.isArray(raw.lines) ? raw.lines.slice(0, MAX_GROUP_ACCOUNTS + 1) : [];
  if (lines.length < 2 || lines.length > MAX_GROUP_ACCOUNTS || raw.method !== "send-username") {
    return { ok: false, error: "invalid" };
  }
  const [settings, payment] = await Promise.all([getFreshSettings(), paymentChoice(raw.paymentId)]);
  if (payment === "unavailable") return { ok: false, error: "unavailable" };
  const isPreorder = !settings.storeOpen;
  if (isPreorder && raw.acceptedPreorder !== true) return { ok: false, error: "storeClosed" };

  const fields: Partial<Record<string, OrderErrorCode>> = {};
  const suffix = (index: number) => (index === 0 ? "" : `-${index}`);
  const quotes: OrderQuote[] = [];
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const item = (line ?? {}) as Record<string, unknown>;
    const quote = quoteRobuxOrder(
      {
        method: "send-username",
        amount: typeof item.amount === "number" ? item.amount : Number.NaN,
        account: str(item.account),
        whatsapp: str(raw.whatsapp, 32),
        paymentId: str(raw.paymentId, 40),
        confirmed2sv: raw.confirmed2sv === true,
        confirmedAccount: item.confirmedAccount === true,
        acceptedPreorder: raw.acceptedPreorder === true,
      },
      payment,
      settings.robuxRates,
    );
    if (!quote.ok) {
      for (const [field, code] of Object.entries(quote.fields)) {
        // Shared fields once; per-account fields with the account's number.
        const key = ["account", "amount", "confirmAccount"].includes(field) ? `${field}${suffix(index)}` : field;
        fields[key] ??= code;
      }
      continue;
    }
    const name = quote.quote.account.toLowerCase();
    if (seen.has(name)) fields[`account${suffix(index)}`] = "duplicateAccount";
    seen.add(name);
    quotes.push(quote.quote);
  }
  // One payment: the QRIS limit counts the whole group.
  const sum = quotes.reduce((total, quote) => total + quote.subtotal, 0);
  if (payment && !acceptsAmount(payment, sum)) fields.payment = "pickPayment";
  if (Object.keys(fields).length > 0 || quotes.length !== lines.length) return { ok: false, error: "invalid", fields };

  if (isRobuxMethodSoldOut(settings.soldOut, "send-username")) return { ok: false, error: "soldOut" };
  const robux = quotes.reduce((total, quote) => total + (quote.robuxAmount ?? 0), 0);
  if (settings.robuxStock !== null && robux > settings.robuxStock) return { ok: false, error: "notEnoughStock" };
  if (!(await rateLimit("createOrder"))) return { ok: false, error: "rateLimited" };

  // Every account looked up on Roblox, whatever the browser showed (Roblox down: still allowed).
  const found = await Promise.all(
    quotes.map((quote) =>
      lookupRobloxUser(quote.account.toLowerCase()).catch((error: unknown) => {
        console.warn("[orders] Roblox lookup failed, continuing:", error instanceof Error ? error.message : error);
        return undefined;
      }),
    ),
  );
  for (const [index, user] of found.entries()) {
    if (user === null) fields[`account${suffix(index)}`] = "robloxNotFound";
    else if (user)
      Object.assign(quotes[index], { account: user.name, robloxUserId: user.id, robloxDisplayName: user.displayName });
  }
  if (Object.keys(fields).length > 0) return { ok: false, error: "invalid", fields };

  try {
    const order = await createOrderGroup(quotes, {
      expiryMinutes: settings.orderExpiryMinutes,
      isPreorder,
      autoStock: settings.robuxStockAuto,
    });
    if (process.env.DISCORD_NOTIFY_NEW_ORDERS === "1") after(() => notifyTeam({ kind: "newOrder", orderId: order.id }));
    return { ok: true, order };
  } catch (error) {
    if (error instanceof NotEnoughStockError) return { ok: false, error: "notEnoughStock" };
    console.error("[orders] group create failed", error);
    return { ok: false, error: "unavailable" };
  }
}

export async function createProductOrderAction(input: ProductOrderInput): Promise<CreateOrderResult> {
  const raw = (input ?? {}) as Partial<Record<keyof ProductOrderInput, unknown>>;
  // Roblox Plus needs the login and has its own action (createPlusOrderAction).
  if (getProductBySlug(str(raw.productSlug, 100))?.delivery === "login") return { ok: false, error: "invalid" };
  // Gamepass games, shop products and prices as the admin set them, read fresh (never the page's copy).
  const [settings, payment, games, shop] = await Promise.all([
    getFreshSettings(),
    paymentChoice(raw.paymentId),
    getFreshGamepassCatalog(),
    getFreshShopCatalog(),
  ]);
  if (payment === "unavailable") return { ok: false, error: "unavailable" };
  const catalog: CatalogSources = { games, shop };
  return create(
    quoteProductOrder({
      productSlug: str(raw.productSlug, 100),
      optionId: str(raw.optionId, 100),
      account: str(raw.account),
      whatsapp: str(raw.whatsapp, 32),
      paymentId: str(raw.paymentId, 40),
      confirmedAccount: raw.confirmedAccount === true,
      acceptedPreorder: raw.acceptedPreorder === true,
    }, payment, catalog),
    settings,
    raw.acceptedPreorder === true,
    undefined,
    catalog,
  );
}

/** A Roblox Limited item (/limited): one copy each, sent by an admin as a Roblox trade. */
export async function createLimitedOrderAction(input: LimitedOrderInput): Promise<CreateOrderResult> {
  const raw = (input ?? {}) as Partial<Record<keyof LimitedOrderInput, unknown>>;
  const itemId = str(raw.itemId, 100);
  const [settings, payment, limiteds] = await Promise.all([
    getFreshSettings(),
    paymentChoice(raw.paymentId),
    getFreshLimitedCatalog().catch((error: unknown) => {
      console.error("[orders] limited catalog read failed", error);
      return null;
    }),
  ]);
  if (payment === "unavailable" || !limiteds) return { ok: false, error: "unavailable" };
  const item = limiteds.items.find((entry) => entry.id === itemId);
  if (item?.soldOut) return { ok: false, error: "soldOut" };
  const catalog: CatalogSources = { limiteds: limiteds.items };
  const quote = quoteProductOrder(
    {
      productSlug: LIMITED_SLUG,
      optionId: itemId,
      account: str(raw.account),
      whatsapp: str(raw.whatsapp, 32),
      paymentId: str(raw.paymentId, 40),
      confirmedAccount: raw.confirmedAccount === true,
      acceptedPreorder: raw.acceptedPreorder === true,
    },
    payment,
    catalog,
  );
  if (!acceptsTradeTerms(raw.terms)) {
    return { ok: false, error: "invalid", fields: { ...(quote.ok ? {} : quote.fields), terms: "confirmTrade" } };
  }
  const result = await create(
    quote,
    settings,
    raw.acceptedPreorder === true,
    undefined,
    catalog,
    cleanLimitedNote(raw.note),
    item?.stock,
  );
  // One copy less now (this order's or someone else's): show that to everyone.
  if (result.ok || result.error === "itemTaken") updateTag(LIMITEDS_TAG);
  return result;
}

/**
 * Roblox Plus: FormData with optionId, account, password, backupCode (×5, may be empty),
 * whatsapp, paymentId, confirmedAccount, acceptedPreorder ("1") and an optional `codesImage`
 * (photo of the backup codes instead of typing them). The login is encrypted and stored with
 * the order; it is never logged or sent back.
 */
export async function createPlusOrderAction(formData: FormData): Promise<CreateOrderResult> {
  if (!(formData instanceof FormData)) return { ok: false, error: "invalid" };
  // No encryption key = never store a password in plain text: refuse instead.
  if (!loginVaultReady()) {
    console.error("[orders] LOGIN_DATA_KEY is not set: Roblox Plus orders are refused");
    return { ok: false, error: "unavailable" };
  }
  const text = (name: string, max = 300) => str(formData.get(name), max);
  const image = formData.get("codesImage");
  const codesImage = image instanceof File && image.size > 0 ? image : null;
  const draft = {
    optionId: text("optionId", 100),
    account: text("account"),
    password: text("password", LIMITS.passwordMax + 1),
    backupCodes: Array.from({ length: PLUS_BACKUP_CODES }, (_, index) =>
      sanitizeBackupCode(str(formData.getAll("backupCode")[index], 40)),
    ),
    hasCodesImage: codesImage !== null,
    whatsapp: text("whatsapp", 32),
    paymentId: text("paymentId", 40),
    confirmedAccount: formData.get("confirmedAccount") === "1",
    acceptedPreorder: formData.get("acceptedPreorder") === "1",
  };
  const [settings, payment] = await Promise.all([getFreshSettings(), paymentChoice(draft.paymentId)]);
  if (payment === "unavailable") return { ok: false, error: "unavailable" };
  // Plans and prices as the admin set them, read fresh.
  const product = getProductBySlug(PLUS_SLUG, { plusPlans: settings.plusPlans });
  if (!product) return { ok: false, error: "unavailable" };

  const quote = quoteProductOrder({ ...draft, productSlug: PLUS_SLUG }, payment, { plusPlans: settings.plusPlans });
  // The login fields, with the same rules as the page.
  const loginFields = validatePlusOrder(
    product.options.map((option) => option.id),
    { ...draft, paymentId: draft.paymentId || "-" },
  );
  const loginErrors = { password: loginFields.password, backupCodes: loginFields.backupCodes };
  if (loginErrors.password || loginErrors.backupCodes) {
    const fields = { ...(quote.ok ? {} : quote.fields) };
    if (loginErrors.password) fields.password = loginErrors.password;
    if (loginErrors.backupCodes) fields.backupCodes = loginErrors.backupCodes;
    return { ok: false, error: "invalid", fields };
  }
  return create(quote, settings, draft.acceptedPreorder, {
    data: { password: draft.password, backupCodes: draft.backupCodes.filter(Boolean) },
    image: codesImage,
  });
}

export async function findOrderAction(id: string, whatsapp: string): Promise<FindOrderResult> {
  if (!(await rateLimit("lookup"))) return { ok: false, error: "rateLimited" };
  const phone = normalizeWhatsapp(str(whatsapp, 32));
  if (!phone) return { ok: true, order: null };
  try {
    const order = await findOrder(str(id, 32), phone);
    // Completed orders can be reviewed once: tell Check Order whether that already happened.
    if (order?.status === "completed") order.hasReview = await hasReview(order.id);
    return { ok: true, order };
  } catch (error) {
    console.error("[orders] lookup failed", error);
    return { ok: false, error: "unavailable" };
  }
}

/**
 * "Saya sudah bayar": FormData with `orderId`, `whatsapp` and an optional `proof` image.
 * The proof is saved first (outside public/) and removed again if the order can't take it.
 */
export async function claimPaymentAction(formData: FormData): Promise<ClaimPaymentResult> {
  if (!(formData instanceof FormData)) return { ok: false, error: "notFound" };
  if (!(await rateLimit("claimPayment"))) return { ok: false, error: "rateLimited" };
  const orderId = str(formData.get("orderId"), 32);
  const phone = normalizeWhatsapp(str(formData.get("whatsapp"), 32));
  if (!orderId || !phone) return { ok: false, error: "notFound" };

  const proof = formData.get("proof");
  let proofPath: string | null = null;
  try {
    if (proof instanceof File && proof.size > 0) {
      const saved = await saveProof(proof, orderId.replace(/[^A-Z0-9-]/gi, "").slice(0, 16));
      if (!saved.ok) return { ok: false, error: "badProof" };
      proofPath = saved.path;
    }
    const result = await claimPayment(orderId, phone, proofPath);
    if (!result.ok) {
      if (proofPath) await deleteProof(proofPath);
      return result;
    }
    // The team's to-do: check the money. Queued after the response, so it never slows the buyer down.
    if (result.firstClaim) after(() => notifyTeam({ kind: "paymentClaimed", orderId: result.order.id }));
    return { ok: true, order: result.order };
  } catch (error) {
    if (proofPath) await deleteProof(proofPath).catch(() => undefined);
    console.error("[orders] claim payment failed", error);
    return { ok: false, error: "unavailable" };
  }
}
