# MOSHERBLOX

Roblox-only top-up store (Robux, Gamepass, Roblox Premium, gift cards, in-game items) for an
Indonesian audience. Freelance project: Devan builds it for a client. Target domain: mosherblox.com.

- Phase 1 — frontend: **done** (this repo).
- Phase 2 — backend inside this Next.js app + manual QRIS payment + admin: **next**. See `docs/roadmap.md`.
- History, decisions and client answers: `docs/decisions.md`. Read it before changing product behaviour.

@AGENTS.md

## Commands

```bash
npm run dev          # http://localhost:3000 → redirects to /id
npm run check        # typecheck + lint + build — run before saying a change is done
npm run typecheck | lint | lint:fix | format | build
npm run tokens       # regenerate design/tokens.json from src/app/globals.css
npm run db:up        # local Postgres 17 in Docker on port 5433 (5432 is taken on Devan's Mac)
npm run db:generate  # after editing src/server/db/schema.ts → new SQL file in drizzle/
npm run db:migrate   # apply migrations (drizzle-kit reads .env.local via @next/env)
npm run db:seed      # reset the 4 dev sample orders (refuses non-local databases)
npm run admin:create -- --email you@example.com --name "Name" [--role owner|staff]  # asks password; resets if exists
npm run agent:create -- --name "Redfinger 1"  # delivery agent token, printed once (auto-delivery)
npm test             # unit tests (node:test via tsx): src/**/*.test.ts
npm run reviews:discord [-- --example | --dry-run | --from N]  # post approved reviews (live site) to DISCORD_REVIEWS_WEBHOOK_URL
npm run worker       # background worker (expire unpaid orders, Discord pings) — run next to `npm run dev`
npm run worker:build # bundle → dist/worker.mjs, run with: node --conditions=react-server dist/worker.mjs
npm run db:studio | db:down
npm run deploy       # update https://mosherblox.com on the VPS — see docs/deploy.md
```

Node ≥ 20.9 (`.nvmrc` = 22). Must keep working on Windows and macOS (no bash-only npm scripts).
If CSS changes don't show up in dev, stop the server and delete `.next` (Turbopack cache).

## Stack

Next.js **16.4.6** (App Router, `src/`), React 19.3, TypeScript strict, Tailwind CSS v4 (tokens in
`@theme` inside `src/app/globals.css`, no tailwind.config), Motion 14 (`motion/react`), Poppins
self-hosted with `next/font/local` (`src/app/fonts`), lucide-react icons, simple-icons for brand
icons (Discord). PostgreSQL + Drizzle ORM (`postgres` driver, `drizzle-kit` migrations in `drizzle/`). Prettier + prettier-plugin-tailwindcss, ESLint 9 flat config.

### Next.js 16 specifics used here (not like older Next.js — read `node_modules/next/dist/docs/` first)

- `cacheComponents` + `partialPrefetching` are on (`next.config.ts`). Route segments are kept alive
  hidden with React `<Activity>` → **never reuse a DOM id across pages** (e.g. `#robux` on home vs
  `#robux-panel` on /robux, `passes-${slug}`).
- Anything reading params/searchParams/cookies must sit under `<Suspense>` (instant navigation).
  `new Date()` in a Server Component breaks prerendering — avoid it there.
- `src/proxy.ts` (not `middleware.ts`): locale redirect + rewrites unknown gamepass games to a real 404.
- Locale comes from `next/root-params` (`getI18n()`), `generateStaticParams` for `[lang]`,
  global `PageProps` / `LayoutProps` types.
- CSP + security headers are in `next.config.ts`; fonts/images are local — don't add third-party
  origins without updating the CSP.

## Architecture

```
src/
  app/[lang]/          pages: / (home), /robux, /gamepass, /gamepass/[game], /check-order,
                       /design-kit (dev only, 404 in prod unless DESIGN_KIT=1), not-found, error
  components/          layout/ sections/ robux/ checkout/ orders/ topup/ gamepass/ ui/ design-kit/
  config/site.ts       name, nav, contact (Discord, WhatsApp, WA group), ui show/hide flags
  data/                ALL content lives here: products, gamepasses, banners, payments, robux pricing
  i18n/                id (default, source of truth) + en; dictionaries/*.ts
  lib/                 pure logic: validation, robux-pricing, catalog, contact, orders/*
  server/db/           Drizzle schema + getDb() (server-only; import only from server code)
  server/orders/       order domain: quote (server pricing), service (create/find/transition), actions
  server/auth/         admin login: scrypt hashes (password-hash.mjs, shared with scripts), DB sessions
  server/admin/        admin read models (orders list/detail) + admin server actions
  server/jobs/         pg-boss queue names/options + enqueue() (web app only sends jobs)
  server/notify/       Discord webhook messages (Roblox account + avatar, amount; no WhatsApp/contact data)
  worker/index.mts     background worker process (schedules + job handlers)
  app/admin/           admin panel (own root layout, Indonesian only, noindex, `instant = false`)
  proxy.ts
design/                tokens.json, screens/*.png, README (Figma)
scripts/export-tokens.mjs
drizzle/               generated SQL migrations — commit them, never edit applied ones
docker-compose.yml     local Postgres
Dockerfile, deploy/    production (VPS): compose, Caddy, deploy + backup scripts — docs/deploy.md
```

Rules:

- **Content = data files.** Prices, products, banners, payment methods, Robux tiers/limits are edited
  in `src/data/*`, never hard-coded in components. **Exceptions — shop + gamepass catalogs (below) and admin settings**
  (`/admin/settings`, owner only) can override Robux tiers, the QRIS (image/merchant/NMID), the
  payment window and **stock** (sold-out Robux methods / products): `lib/settings.ts` (types, defaults = `src/data/*`, validation),
  `server/settings.ts` (`getSiteSettings()` = `"use cache"` + tag `settings` for pages,
  `getFreshSettings()` for pricing/creating orders; DB down → defaults, so builds work without a DB).
  The `[lang]` layout passes rates + QRIS to client components via `SettingsProvider` /
  `useStoreSettings()`; pricing functions take `rates` as an optional last argument. Saves call
  `updateTag("settings")`. Uploaded QRIS images live in `UPLOAD_DIR/qris`, served by
  `app/payments/qris/[file]` (immutable cache). The QR is rendered `unoptimized` (exact pixels).
- **Roblox Plus plans** (`plusPlans` setting, "Paket Roblox Plus" in /admin/settings, owner only, 1–10 plans: name id/en,
  price, optional crossed-out price = shown as a flash deal). Defaults = the `roblox-plus` options in `data/products.ts`;
  `parsePlusPlans()` in `lib/settings.ts` keeps plan ids (new ones `roblox-plus-<hex>`). The store reads
  `useStoreSettings().plusPlans` via `getShopProducts(plans)` / `getFlashDeals(plans)` / `getProductBySlug(slug, games, plans)`;
  `createPlusOrderAction` prices from the fresh setting.
- **Shop catalog** (`/admin/shop`, "Toko" in the admin nav, owner edits, staff view): shop products except Roblox Plus
  (name, category items/giftcard, delivery trade/voucher, id/en subtitle, icon or picture, colours, tag) and their items
  (id/en name, price, original price = flash deal, picture). Defaults = `src/data/products.ts` without Plus; once saved,
  one JSON row in `settings` (`catalog.shop`). `lib/shop-catalog.ts` (`parseShopCatalog`, `shopProductToProduct`),
  `server/shop.ts` (`getShopCatalog()` cached, tag `shop`; `getFreshShopCatalog()` for pricing / stock),
  `server/admin/shop-actions.ts`. New products get an internal slug from their name (locked after saving; never
  `roblox-plus` / `gamepass-*`); item ids are kept. Pictures reuse the gamepass upload (`UPLOAD_DIR/gamepass-images`,
  `/games/[file]`). Catalog helpers in `lib/catalog.ts` take `CatalogSources` `{ games, shop, plusPlans }`; client
  components read `useStoreSettings().shopProducts`.
- **Gamepass catalog** (`/admin/gamepasses`, owner edits, staff view): games (name, slug, id/en description,
  icon or an uploaded picture (`UPLOAD_DIR/gamepass-images`, served by `app/games/[file]`, shown by `ProductArt image`), two colours, tag) and their passes (name, Robux, price, original price, popular). Defaults =
  `src/data/gamepasses.ts`; once saved, the whole list is one JSON row in `settings` (`catalog.gamepasses`).
  Shared validation `lib/gamepass-catalog.ts` (`parseGamepassCatalog`, also re-run on read), `server/gamepasses.ts`
  (`getGamepassCatalog()` cached, tag `gamepasses`; `getFreshGamepassCatalog()` for pricing / stock),
  `server/admin/gamepass-actions.ts` (refuses a save if someone else saved in between). Client components read
  `useStoreSettings().gamepassGames`; `lib/catalog.ts` lookups take the list as an argument. Pass ids are kept
  (stock switches point at them); a saved game's slug can't change. `proxy.ts` checks game slugs against the DB
  (30 s cache) so new games don't 404. Stock ("Stok habis") stays in /admin/settings.
- **Store content** (`/admin/content`, owner only): banners, contact links, FAQ and the texts of every store page, each
  in id + en (empty en → id for FAQ/banner alt, built-in text for section texts). `lib/site-content.ts`
  (types, `TEXT_GROUPS` = the editable dictionary paths, shared validation), `server/site-content.ts`
  (`getSiteContent()` cached, tag `content`), `server/admin/content-actions.ts`. Defaults stay in code;
  only edits are stored (`settings` table, `content.*` keys). Texts/FAQ are laid over the dictionary
  in `getI18n()` / `getContentDictionary()`, so components keep reading `dict.*`; contact comes from
  `useStoreSettings().contact` / `getSiteContent()` — never read `siteConfig.contact` in components.
  Uploaded banners: `UPLOAD_DIR/banners`, served by `app/banners/[file]`. To make another text
  editable, add its path to `TEXT_GROUPS` (not texts with {placeholders}) **and** render it with
  `<EditableText path="…" />`. **Visual editor** (default tab; "Formulir" = the old form, `?mode=form`):
  `components/admin/visual-content-editor.tsx` shows the real store page (picker: `PAGES`; `/limited?item=preview` = the Limited steps) in `id` or `en` in an iframe (phone 390 / desktop 1440,
  scaled) and holds the draft; the page's edit mode (`components/content-edit/edit-mode.tsx`, `ContentEditMode` in
  the `[lang]` layout) switches on only inside `/admin/content` (same-origin parent), lays the draft over the built-in
  dictionary, makes `EditableText` typeable, shows FAQ / banner edit controls (`banner-edit-strip.tsx`) and blocks
  shop links. Messages: `lib/content-edit.ts` (postMessage, same origin). The preview never saves; the editor uses
  `saveContentAction` per changed part. Needs `frame-ancestors 'self'` / `X-Frame-Options: SAMEORIGIN` (next.config).
- **Transfer payments** (`/admin/payments`, owner edits, staff view; table `payment_methods`, max 20):
  brands + logos in `data/payment-brands.ts` (`public/payments/logos`, Wikimedia SVGs; DANA and
  ShopeePay have name badges), shared validation `lib/payment-methods.ts`, `server/payment-methods.ts`
  (`getPaymentOptions()` cached, tag `payment-methods`, no account numbers; `resolveCheckoutPayment()`
  fresh), `server/admin/payment-actions.ts`. An order copies the account into `payments.pay_to`, so
  edits/deletes never change existing orders; buyers get the number only with their order
  (`PaymentStep`). Own logos: `UPLOAD_DIR/payment-logos`, served by `app/payments/logo/[file]`, never deleted.
- **Validation & pricing are pure functions** (`lib/validation.ts`, `lib/robux-pricing.ts`) so the
  phase-2 server reuses them. The server must recompute every price — never trust a client total.
- **Orders go through `orderService`** (`lib/orders/service.ts`) → Server Actions
  (`server/orders/actions.ts`) → domain (`server/orders/service.ts`, `quote.ts`). The browser sends
  only choices (method, amount, product slug, option id, payment id) — **never a price**; the server
  re-validates, prices from `src/data/*`, adds a random unique code (`data/orders.ts`) and returns
  error codes, not rows. Status changes only via `transitionOrder()` (checks `lib/orders/status.ts`,
  locks the row, writes `order_events`). Lookup needs order ID **and** WhatsApp; pending orders past
  `expires_at` expire on lookup. Lookups/creates are rate-limited per IP (`server/rate-limit.ts`,
  in-memory: one instance only). Dev sample orders: `npm run db:seed` (`MB-PEND2026`, `MB-PROC2026`,
  `MB-DONE2026`, `MB-FAIL2026`, WhatsApp `081234567890`), listed on /check-order in dev only.
  Payment: manual QRIS (`server/payments/provider.ts`, image + merchant in `data/payments.ts`
  `manualQris`). After checkout and on Check Order a pending order shows `PaymentStep` (QR or transfer account, exact
  total, countdown, "Saya sudah bayar" + optional screenshot → payment `submitted`; only an admin
  marks it paid). **Live progress:** an open order (Check Order, success screen) polls `POST /api/order-live`
  every 6 s (`lib/orders/use-live-order.ts`; own rate limits, WhatsApp in the body). **Recent orders:** the success screen remembers the order on the device
  (`lib/orders/recent-orders.ts`, localStorage, max 5, 30 days) and sets `?order=MB-…` in the URL;
  a page loaded with it goes to Check Order (`components/orders/resume-order.tsx`), which opens a
  remembered order by itself and lists them ("Pesanan terakhir kamu"). Proofs go to `UPLOAD_DIR` (default `storage/uploads`, git-ignored, never public).
- **Admin panel** (`/admin`): every page, action and route calls `requireAdmin()` / `getAdmin()`
  itself (DAL pattern). Sessions: random token in an httpOnly cookie (`__Host-mb_admin` in prod),
  only its SHA-256 stored in `admin_sessions` (12 h). Login rate-limited per IP and per email.
  Status changes go through `transitionOrder()` with `expectedFrom` (stale clicks are refused) and
  notes on failed and completed orders are shown to the buyer on Check Order (`Order.adminNote`;
  completing prefills a thank-you, `order_events.buyer_note` keeps older completed notes private), all other notes are
  admin-only; they also update the payment (paid → confirmed + who, failed-from-pending → rejected). Proof images
  only via `/admin/proofs/[paymentId]` (no-store, nosniff, sandbox CSP). **Bukti pengiriman:** on
  a paid/processing/completed order the admin can add up to 6 / remove screenshots that the
  Robux / item was sent (`components/admin/delivery-proof.tsx`, `deliveryProofAction`, column
  `orders.delivery_proofs`; one image per action call). Stored as random UUID names in `UPLOAD_DIR/delivery`, served by
  `app/orders/delivery/[file]` (the unguessable name is the key; it only reaches the buyer through
  a Check Order lookup) and shown on Check Order. `/admin` is skipped by
  `proxy.ts` (no locale) and disallowed in robots. The order list updates itself: `components/admin/live-orders.tsx` polls
  `/admin/orders-version` (newest `order_events` row) every 5 s while visible and refreshes on change,
  so every order change must write an order event. **CSV export** ("Export CSV" → `/admin/orders-export`, any admin): columns in
  `copy.ts` `export.columns`, dates in WIB, `lib/csv.ts` (BOM, `;` by default for Indonesian Excel, formula-safe cells). Copy lives in `app/admin/copy.ts`.
- **Dashboard** (`/admin/dashboard`, any admin, "Dasbor" in the admin nav): revenue ("pendapatan") = `total` of
  paid / processing / completed orders, dated by `paid_at` (fallback `created_at`) in WIB. Periods Harian / Mingguan
  (7 days) / Bulanan / Tahunan / Semua / Pilih tanggal (own range, native date pickers) with ‹ › to browse (`?p=&d=`, pure logic in `lib/dashboard-period.ts`); a
  running period is compared with the same stretch of the previous one. Queries in `server/admin/dashboard.ts`
  (fresh, not cached); chart = `components/admin/revenue-chart.tsx` (server-rendered, CSS tooltip + table).
- **Background jobs** (pg-boss in the `pgboss` schema of the same Postgres): the worker
  (`src/worker/index.mts`) runs `orders.expire` every minute (`expireOverdueOrders()`; never expires
  an order whose buyer pressed "Saya sudah bayar") and `notify.discord` (retries with backoff).
  The web app only enqueues, via `after()` so a queue problem never slows or breaks a buyer's
  request. First "Saya sudah bayar" → Discord ping; `DISCORD_NOTIFY_NEW_ORDERS=1` adds new-order
  pings; `DISCORD_MENTION_ROLE_IDS` / `DISCORD_MENTION_USER_IDS` (comma-separated Discord role / user IDs) are tagged in the "Saya sudah
  bayar" ping only. **Vouch:** completing an order queues `orderCompleted` → `vouchMessage()` to `DISCORD_VOUCH_WEBHOOK_URL` (public channel: masked name + avatar, item, running number; sent silently; no order ID, price, email). Locally that variable points at the test channel. `DISCORD_WEBHOOK_URL` is a secret (only in `.env.local` / server env). The worker reuses
  `server-only` code, so it runs with Node's `--conditions=react-server` (tsx in dev, esbuild bundle
  in prod; `pg-boss` is in `serverExternalPackages`).
- **Group orders (several Roblox accounts, one payment)**: Send Username only, up to `MAX_GROUP_ACCOUNTS` (5)
  — "Tambah akun Roblox lain" in the Robux panel (`components/robux/extra-accounts.tsx`; account 1 = the panel's
  own username + amount). `createRobuxGroupOrderAction` prices / limits / looks up every account on its own (daily
  limit per account, no username twice, QRIS limit and stock on the sum) → `createOrderGroup()`: one order per
  account, `orders.group_id` = the lead's ID, `group_total` on every member; only the lead has the fee and unique
  code. Unique pending amounts use `coalesce(group_total, total)` counted once (index `orders_pending_pay_unique`).
  The buyer sees the lead's ID, pays `group.total` (`Order.group`), "Saya sudah bayar" marks every member
  submitted (one Discord ping); an admin marking one member paid / failed from pending moves the group's other
  pending orders too (`transitionGroupSiblings`). After that each order is sent and completed on its own.
  Check Order lists the group (`components/orders/group-members.tsx`); admin shows a "Grup" badge + group card.
- **Roblox Plus** (formerly Roblox Premium; product `roblox-plus`, `delivery: "login"`, "Roblox Plus" in the navbar):
  own page `/roblox-plus` (`components/plus/plus-panel.tsx`, built like the Robux panel): plan → username + Roblox
  check, WhatsApp, **password** and **5 backup codes or a photo of them** → payment. Shop cards / flash deals for it
  open that page (`TopUpProvider`), never the dialog; `createProductOrderAction` refuses it. `createPlusOrderAction`
  (FormData) encrypts the login with AES-256-GCM (`server/orders/login-vault.ts`, key `LOGIN_DATA_KEY`, made once by
  the deploy; no key → Plus orders refused) into `order_logins` + an encrypted photo in `UPLOAD_DIR/logins`, in the
  same transaction as the order. Admins see it on the order page only while paid / processing (`PlusLogin`, photo via
  `/admin/order-logins/[id]`, no-store); `transitionOrder()` wipes it on completed / failed / expired, the worker
  purges leftovers. Never put it in Discord, CSV, Check Order or logs. The FAQ answer about passwords says only Plus
  asks for it.
- **Roblox account check:** username fields (Robux panel, product dialog for username delivery)
  show `RobloxAccountCheck` — display name + avatar via `server/roblox/*` (Roblox public APIs,
  cached 1 h, rate-limited) and a required "Ya, ini akun Roblox saya" (`confirmedAccount`). The
  order action looks the account up again on the server: unknown username → refused
  (`robloxNotFound`); found → stores canonical `account`, `roblox_user_id`, `roblox_display_name`;
  Roblox unreachable → order still allowed. Avatars come from `tr.rbxcdn.com` (in the CSP).
- **Snow** (`snow` setting, "Efek salju" switch at the top of /admin/settings, owner only, off by default): the
  `[lang]` layout renders `components/layout/snowfall.tsx` (one canvas, z-30, no clicks; crystal flakes + a few soft
  blurred ones, no round dots (client request), from pre-drawn sprites; white in dark mode, icy blue in light; off for
  reduced motion). Store pages only, never /admin.
- **Open / closed = pre-order** (`storeOpen` setting, switch in the admin header; text = `closedMessage`): closed →
  buyers can still order and pay, as a **pre-order** (`orders.is_preorder`): `StoreClosedNotice` (fixed pre-order info
  - owner's text) on Robux page/home/product dialog, required `PreorderConsent`, "Pre-order" buttons. The server decides
    from the fresh setting: closed without `acceptedPreorder` → `storeClosed` (a page opened before then shows the consent);
    open → normal order. Marked on Check Order (`PreorderNote`), Discord, CSV and in admin (badge + "Pre-order" tab =
    paid/claimed pre-orders not finished). Sold-out and stock rules still apply.
- **Robux stock** (`robuxStock` setting, admin): shown on the Robux page/home; less than the minimum = every Robux
  method sold out; presets, slider and +/- stop at the stock (`getRobuxOrderMax()`); bigger orders are refused (`notEnoughStock`); completing a Robux order subtracts
  its amount inside `transitionOrder()`. **Automatic stock** (`robuxStockAuto` setting, "Ikuti akun pengirim bot", off by
  default): `robuxStock` becomes what the sender accounts can still send minus open Send Username orders, unpaid ones
  included (`lib/delivery/stock.ts`, `server/delivery/stock.ts`), 30 s cache on pages; order creation re-checks it under
  a lock (`takeAutoStock`). `getStoredSettings()` = the typed number. **Public stats / leaderboard / reviews** are cached
  (`server/stats.ts` tag `stats`, `server/leaderboard.ts`, `server/reviews.ts` tag `reviews`) and
  refreshed by admin actions (`updateTag`). Counter = real completed Send Username orders (always
  shown). Total Robux sold (`sections/robux-sold.tsx`, next to the leaderboard) = Robux in completed orders, all methods. Leaderboard = completed orders only, all time, masked names (`lib/mask.ts`), no voucher
  products. Reviews: one per completed order (Check Order, order ID + WhatsApp), shown only after
  admin approval in `/admin/reviews`; approving one queues `reviewApproved` → `reviewMessage()` to `DISCORD_REVIEWS_WEBHOOK_URL` (silent; stars, text, item, masked name; older ones were posted with `npm run reviews:discord`, same look — change both); home shows 9 per page (`sections/review-pages.tsx`, more from `GET /api/reviews?page=&category=`; category chips from what the order bought, `lib/review-categories.ts`, only categories that have reviews); the home sections hide themselves while empty — never add
  placeholder or invented reviews/numbers.
- **Automatic Robux delivery** (branch `feat/auto-delivery`, plan + agent API in `docs/auto-delivery.md`): an admin
  marking a Send Username order paid queues a `deliveries` job (`server/delivery/service.ts`, switches in `settings`
  `delivery.config`, default off + dry run). Delivery agents (phones, `delivery_agents`, token hash only) call
  `/api/agent/*`: claim (SKIP LOCKED, balance-aware; order → processing) → "sending" (never re-sent automatically
  after this) → result with screenshot; only a proven send completes the order (screenshot = bukti pengiriman).
  Unclear / refused → `needs_check` / `failed` + ping to `DISCORD_DELIVERY_WEBHOOK_URL` (empty = team channel); failed
  with nothing sent → order back to paid (`returnToPaid()`, the only processing → paid move). An admin handling the order by hand cancels jobs not yet
  at Send (`transitionOrder`). Worker `delivery.watch`: leases, stuck sends, backlog, sender cookie checks. Rules:
  `lib/delivery/status.ts`. **Admin → Auto-kirim** (`/admin/delivery`, owner edits, staff handle problem jobs): switches,
  phones, **sender accounts** (`sender_accounts`: limits 5.000/day (reset 07:05 WIB) + 10.000/30 days, optional `.ROBLOSECURITY` cookie
  encrypted with a key derived from `LOGIN_DATA_KEY`, write-only, never logged; **groups** `sender_groups`, max `SENDER_GROUP_MAX` = 10,
  "Aktifkan semua" / "Nonaktifkan semua" — only for the admin list, the queue ignores them) and the **switcher**
  (`lib/delivery/senders.ts`): each job gets the account that can still pay for it; Roblox refusing for the sender's
  limit/balance with an unchanged balance puts the job back for another account. Leftovers first (owner's choice): the account
  that can send the least goes first, whoever is logged in; the phone switches in the Roblox app (signed-out ones: `signed_out_at`)
  (`planPart()`, `delivery_parts`, `deliveries.sent_amount`; smallest part 10 Robux). Sent totals = our own deliveries
  (no Roblox API for them). Order page: "Auto-kirim" card (`order-auto-delivery.tsx`); order list: "Bot: …" badge,
  "Bot perlu dicek" filter (`bot`), and on "Perlu dicek" tick boxes + "Tandai dibayar" (`bulk-paid.tsx`,
  `markPaidBulkAction`, max `BULK_PAID_MAX` = 50) — each order goes through the same path as the single button.
- Order IDs: `MB-` + 8 chars from an unambiguous alphabet (`lib/orders/order-id.ts`).
- Server Components by default; `"use client"` only for interactivity. Motion via `LazyMotion` +
  `m.*` components, `MotionConfig reducedMotion="user"`.
- Shared checkout pieces in `components/checkout/` (Step, Field, SummaryRow, PaymentPicker,
  OrderSuccess) are used by both the Robux panel and the product dialog — reuse them.
- Robux icon comes from one component: `components/ui/robux-icon.tsx` — the official Robux symbol
  (Wikimedia Commons "Robux 2019 Logo gold.svg", public-domain shape, Roblox trademark). `tone="gold"`
  (default, Roblox's gradient) or `tone="ink"` (currentColor) on lime buttons/panels. Don't redraw it.

## i18n

- Bahasa Indonesia is default (`/id`), English at `/en`. `id.ts` is the source of truth; `en.ts` is
  typed against it (`Dictionary = Widen<typeof id>`) so a missing key is a type error.
- Server: `getI18n()`. Client: `useI18n()`. Placeholders: `interpolate(str, { key })`.
  Numbers: `formatNumber(n, locale)`; money: `formatIDR(n)` (always IDR).
- Every user-facing string goes in **both** dictionaries.

## Design system (client-approved — keep it)

- Theme: white + **lime green** (`brand-*`, logo green `#a5e34a` = brand-400) + **soft pink** accents
  (`blush-*`), dark text `ink-*`. Pink is an accent only — the client rejected "too much pink".
- Highlighted heading words: `.text-highlight` = lime fill, dark ink outline, pink underline.
  **No gradient text.**
- **Dark mode** (store and /admin, one shared choice; admin uses `ThemeButton` in its header and login): `<html data-theme="dark">`, light is the default; the
  choice is saved in localStorage `mb.theme` and applied before paint by `<ThemeScript />`
  (`components/layout/theme-toggle.tsx`, in the `[lang]` layout `<head>`). The toggle (navbar)
  grows the new theme in a circle from the button (View Transitions; instant under reduced motion).
  Dark works by **redefining the same tokens** in `globals.css` (`white`, `ink-*`, light `brand-*` /
  `blush-*` tints), so normal classes follow. Solid lime 300–500 stays lime. Where a colour must
  NOT flip use the fixed tokens: `text-coal` (dark text on lime), `bg-coal` (small dark badges),
  `text-snow` (white text). Use `text-snow`, never `text-white`, in store components;
  `dark:` variants for the rest.
- Primary buttons: lime background with **ink text** (`text-coal`). Radius scale: xl 12, 2xl 16, card 28, panel 32.
- **Two hero designs**, chosen by the owner in /admin/content ("Desain bagian atas", `content.hero`, default `defaultHero` in
  `lib/site-content.ts`, live in the visual editor's preview, rendered by `sections/home-hero.tsx`). Keep both working.
- Hero "Logo berayun" (`"pendulum"`, `sections/hero-pendulum.tsx`): the logo hangs from a long string and
  swings; the string wipes between a question and "MOSHERBLOX" (`hero.question` / `hero.answer`, editable in
  /admin/content), in the normal light / dark theme. The real h1 + description stand still below; under it slim
  pills (3 on desktop, 1 below `xl`) cycle the latest real completed orders (`order-ticker.tsx`, hidden while there are none); pause button; at rest on the answer under reduced motion.
- Hero "Kartu pesanan" (`"cards"`, `sections/hero.tsx`): centered text, two tilted "order cards" (Send Username = main/left, Gamepass = right) that
  drift. Each is a swipeable deck of the last 10 real completed orders of that method
  (`server/recent-deliveries.ts`, cached with tag `stats`: masked name, avatar, amount, finish date; no
  order ID or price): auto-swipe every 2.8 s (paused on hover / off screen / reduced motion), click or
  drag to swipe; no orders yet → `SAMPLE_DELIVERIES`. Full viewport height (`min-h-svh`). Badge, stats bar and hero buttons were removed by request.
- Section eyebrow pills and hero buttons are hidden via `siteConfig.ui` flags (`showEyebrows`,
  `showHeroButtons`) — flip to bring them back.
- Footer = rounded lime panel with a CTA card + orbit animation, link columns, order-lookup box.
- Mobile first; test at 390px and 1440px. No horizontal scroll (main has `overflow-x-clip`).
- Respect `prefers-reduced-motion`. Keyboard focus visible. Real `<button>`/`<a>`, labels on inputs.
- The `taste-skill` plugin (Leonxlnx/taste-skill) may be installed for design work: where its rules
  conflict with the approved design above, keep the approved design and mention the suggestion.

## Business rules (from the client)

- **Robux via Send Username (USN / "Visend") is the main, featured method** (default in the panel,
  promoted on home). Requirements: buyer must have **2-Step Verification ON** (confirmation checkbox
  required) and be age-verified 18+ (text only); limits **5.000 Robux/day and 10.000 Robux/month per account** — daily limit = max per order.
  Monthly limit can only be enforced server-side (phase 2). Values live in `src/data/robux.ts`; the
  FAQ repeats them, so update both (the owner may have edited the FAQ in /admin/content).
- Robux via Gamepass: shows the Gamepass price to set (`ceil(robux / 0.7)`, Roblox takes 30%).
- Robux prices/tiers in `src/data/robux.ts` are **placeholders** until the client confirms.
- **Do not advertise "no password required" / "tanpa password"** — the client asked to remove it.
  (Safety hint "never share your password" and the FAQ answer are fine.)
- Checkout always collects a WhatsApp number, any country (`PhoneInput` picker, Indonesia default):
  Indonesian → `628…`, others → `+<code>…` **with the plus** (`normalizeWhatsapp`; use `whatsappDigits()` for wa.me).
- **Stock:** the owner can mark a Robux method or a product / gamepass game "Stok habis" in
  /admin/settings. It stays visible with a badge, can't be selected or bought, flash deals hide it,
  and the server refuses the order (`soldOut` error) even from a stale page. Shop "Blox Fruits"
  items and the "Blox Fruits" gamepass game are separate switches.
- Payment today = the store's own static QRIS (merchant shown to buyers: "Kautsars, Gaming") plus the
  bank / e-wallet accounts the owner adds in /admin/payments (manual transfer, confirmed by an admin).
  VA / Alfamart / Indomaret are hidden (`availability: "later"`) until a payment gateway exists.
- **QRIS limit:** orders priced above Rp 500.000 (before unique code) can't use QRIS (`maxAmount` in `data/payments.ts`,
  `acceptsAmount()`; checked in the picker and in `server/orders/quote.ts`). Exactly 500.000 is fine.
- Contacts: Discord https://discord.gg/5Y82ZH7GgP · WhatsApp 081211980741 ·
  WA group https://chat.whatsapp.com/KqW18a2Li0YDZjwQccxHRY (in `config/site.ts`).

## Working conventions

- Run `npm run check` (typecheck + lint + build) before calling anything done; check the page in a
  browser at mobile and desktop width for UI changes; no console errors or hydration warnings.
- Keep the user's edits: read a file before rewriting it; prefer small focused edits.
- Explain changes to Devan in plain language (he relays them to the client); Indonesian UI copy
  should sound natural, casual-friendly ("kamu").
