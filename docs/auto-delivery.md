# Automatic Robux delivery (Send Username)

Branch `feat/auto-delivery`. Goal: once an admin marks a Send Username order **paid**, a bot sends the
Robux by itself and the order completes with a real screenshot as "bukti pengiriman".

## Design

**MOSHERBLOX is the brain, a delivery agent is the hands.** MOSHERBLOX keeps the queue, the rules and
the order statuses. An agent is a phone (Redfinger cloud phone, or the Android emulator for testing)
logged in to a Roblox sender account; it asks MOSHERBLOX for jobs over HTTPS, taps through "Send
Robux" in the Roblox app and reports back. Why separate (decided 2026-12-18):

- The Roblox app needs an Android device; the VPS (2 GB, no KVM, no GPU) can't run an emulator.
- A broken phone only stops sending; checkout, payments and admin keep working, orders wait.
- The sender account's login stays on the phone, never on the public web server.
- More orders = one more phone (own sender account) — nothing else changes.

Reused from Devan's `automatic-visend` bot: the ADB / AutoX.js "Send Robux" automation only. Not
reused: its Discord store, the drawn "proof" image (not a real record), the automatic 5-star vouch.

## Flow

1. Admin marks the order paid (as today) → if auto-send is on, a delivery job is queued
   (`queueDeliveries`): Send Username, Roblox user ID known, not a pre-order, amount ≤ the maximum.
2. An agent claims the oldest job one of its sender accounts can pay for (see **Sender accounts**
   below; a phone without sender accounts uses its reported balance). Locked with
   `FOR UPDATE SKIP LOCKED`: two agents never get the same job. Lease: 5 minutes (`LEASE_SECONDS`). The job names the
   account to send from (`sender`); the agent switches to it in the Roblox app first.
3. Right before the final Send the agent calls **sending**. From here the job is never sent again
   automatically. The order is already "processing" since the claim.
4. The agent reports the result with a screenshot:
   - **sent** + screenshot (+ balance dropped by exactly the amount, when readable) → screenshot added
     to `orders.delivery_proofs`, order → completed (stock, stats, Discord vouch as usual).
   - **refused** with `code` `SENDER_LIMIT` / `SENDER_BALANCE` **and** an unchanged balance
     (`balanceAfter` = `balanceBefore`) → back in the queue for another account (the switcher); the
     account rests until 07:05 WIB (limit) or gets its real balance; not an agent failure; team ping (no tag).
   - **refused** otherwise (Roblox said no, nothing sent) → `failed`, team ping.
   - **unclear**, balance mismatch, no screenshot → `needs_check` ("Cek manual"), team ping.
   - **aborted** before Send → back in the queue (max 3 attempts, then `failed`). The other online phones
     get it first for 2 minutes (`HAND_OFF_SECONDS`; the waiting job keeps the last phone's `agent_id`),
     then the same phone may try again. Same after an expired lease.
   - **aborted** with `NOT_CLEARED` while `sending`: our ok never arrived, so Send wasn't tapped → queue.
   - A report that comes after the job was flagged `STUCK_SENDING` still counts until an admin decides.
     The phone keeps a result it couldn't deliver and takes no new job before it is in (max 1 hour).
   - **dryRun** (dry-run mode: stopped before Send) → `needs_check` with the screenshot.
5. Worker every minute (`delivery.watch`): expired leases back to the queue; `sending` for more than
   5 minutes → `needs_check`; backlog ping (jobs waiting 10+ min or no agent online, max every 30 min).
   Paid orders that never reached the queue (paid 2–60 min ago, and after the switches were last
   saved) are queued now (`queueMissed()`).

Order status: claim → `processing`; everything sent → `completed`; job `failed` or a finished test run with
nothing sent → back to `paid` (`returnToPaid()`, keeps `paid_at`), and a ping in `DISCORD_DELIVERY_WEBHOOK_URL`
(empty = team channel). Between two tries it stays `processing`. It also stays `processing` when Robux may have
left (`needs_check` after Send) or a part was sent, so nobody sends the full amount again; the ping says what to do.

Safety rules: an admin handling the order by hand (processing / completed / failed) cancels jobs not
yet at Send (`transitionOrder`). An agent that fails 3 jobs in a row pauses itself (team ping; a buyer's or sender's Roblox limit doesn't count); its
jobs go to other agents. Agents only receive Roblox user ID, username and amount.

Statuses: `queued → claimed → sending → sent`, plus `failed`, `needs_check`, `cancelled`
(`src/lib/delivery/status.ts`, tested in `status.test.ts`, `npm test`). `sending → queued` only for
the proven sender refusal above.

## Sender accounts (the switcher)

- **Daily reset:** Roblox's day starts at 07:00 WIB; the new day's limit is used from **07:05 WIB**
  (`limitDayStart()` / `nextDailyReset()`). The monthly limit is a rolling 30 days.
- **Which account (leftovers first):** the account that can send the least goes first, whoever is
  logged in (100 Robux with 50 / 0 / 100 → 50 + 50); a tie goes to the account in use. Known balances
  before unknown; leftovers under 10 Robux stay.
- **Split orders:** when the account in turn can't pay it alone, it sends what it has left and the next
  account sends the rest (200 Robux = 100 + 100). It starts only when the accounts on phones that
  are online now can pay all of it together (known balances only → use cookies and keep the worker
  running); no part or rest is smaller than 10 Robux. One `deliveries` row per order: `sent_amount`
  grows, `part_amount` is what the phone sends now, every proven send is a `delivery_parts` row
  (limits and Robux totals count those). The order completes after the last part. "Tandai terkirim"
  on an unclear part counts only that part; the rest goes back to the queue.
- **Several accounts on one phone:** the script opens Roblox's Switch accounts list once (More →
  scroll down) and reads who is logged in (the check mark) and who is signed out. Only when the list
  can't be read does it open the profiles (your own shows "Edit profile"). For a job of another
  account it taps the @username there and only goes on when that account's own profile shows "Edit
  profile", or else when the check mark moved to it. It never
  switches without a job; when it doesn't recognise the account, the server picks one with room left.
  It taps "Switch accounts" by its text, or right above a readable "Sign out". Texts may have misread
  letters: themed fonts make "a" look like "o" (`foldText`). Accounts with the "Signed out" label, or
  that refused a switch in the last 10 minutes, are reported
  in the heartbeat → `sender_accounts.signed_out_at`, skipped, and shown as "HP belum bisa ganti ke akun ini".
- **Opening Send Robux:** since script 1.13 with one link (`roblox://navigation/currency_transfer?…`, the
  same as the admin's button, `lib/roblox-links.ts`): user ID and amount filled in, no profile or "..." menu.
  If the form doesn't open in 15 s the script goes through the buyer's profile as before; after two misses
  in a row it skips the link for an hour. The confirm screen check (buyer + amount) is the same either way.
  The result note says "Dibuka lewat link langsung" or "Dibuka lewat profil" (dry runs). Off: `OPEN_SEND_DIRECTLY: false`.
- **Screens are read by text, not colour** (accounts can have a themed Roblox: green buttons, other
  font). Roblox opens the number keyboard by itself, which pushes the sheet up; the script only types
  when it sees that layout (`KEYPADS`: two Redfinger models, both 720x1280, told apart by the height of Next; another keyboard is worked out from the digits read on it), checks the number on screen before Next (no keyboard on that phone: since 1.14 it puts the amount into Roblox's text field and does the same check), and proves the logged-in account again before a job
  when the last proof is older than a minute (someone may have switched by hand).
- If the balance read right before Send is lower than the job, the server answers `lowBalance`:
  nothing is sent and the job is planned again.
- The phone often can't read its balance; the server then reads it with the account's cookie right
  before Send and after a refusal. Without that proof a refused job goes to "Perlu dicek"/failed.

Admin → Auto-kirim → Akun pengirim (owner): Roblox username, the phone it is logged in on, limits
(default 5.000 / day and 10.000 / 30 days — Roblox's Send Robux limits with 2-Step Verification),
on/off, and optionally its `.ROBLOSECURITY` cookie.

- **Capacity** of an account = min(balance, daily limit − sent today, monthly limit − sent in 30
  days); 0 when off, resting after a Roblox limit (`limitedUntil`) or its cookie stopped working.
  A job goes to the account the phone is on now if it fits, otherwise to the one with most room
  (`src/lib/delivery/senders.ts`, tested in `senders.test.ts`).
- **Sent totals** come from our own `deliveries` (sent + possibly sent), rolling windows — stricter
  than Roblox's calendar day / month. Roblox has no official API for an account's sent totals, so
  Robux sent by hand from that account are not counted: keep sender accounts for the bot only.
- **Groups** (`sender_groups`, optional): a name + up to 10 accounts, switched on or off together. Only
  for the admin list; the queue looks at each account's own `enabled`. Deleting a group keeps its accounts.
- **Cookie** (optional): checked with Roblox on save, on "Cek sekarang" and by the worker every ~3
  min → login still valid, real username / user ID, Robux balance. Encrypted (AES-256-GCM, key derived
  from `LOGIN_DATA_KEY`, `src/server/delivery/sender-cookie.ts`), never shown again, never logged,
  only sent to roblox.com. Refreshed cookies from Roblox are kept. Roblox logs it out → account
  blocked + tagged ping. Risk: a cookie used from the VPS IP may be logged out by Roblox or flag the
  account; without a cookie the balance comes from the agent.

## Volume (dashboard, 2026-12-18)

243 paid orders / 78.396 Robux in a day, nearly all between 12:00 and 20:00 WIB, peak ≈ 35–40
orders/hour. One phone ≈ 60–100 sends/hour (30–60 s each) → start with **2 phones, 2 sender
accounts** for headroom, a fallback and half the Robux per account. Real bottleneck after this: the
admin confirming payments by hand → bulk "paid" (phase 2) and a payment gateway (next project).

## Code

| What                                        | Where                                                                              |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| Tables `deliveries`, `delivery_agents`      | `src/server/db/schema.ts`, `drizzle/0011_auto_delivery.sql`                        |
| Table `sender_accounts`                     | `drizzle/0012_sender_accounts.sql`; logic `src/server/delivery/senders.ts`         |
| Table `sender_groups`                       | `drizzle/0016_sender_groups.sql`                                                   |
| Admin page `/admin/delivery`                | `src/components/admin/auto-delivery.tsx`, `src/server/admin/delivery*.ts`          |
| Statuses, verdict rules                     | `src/lib/delivery/status.ts`                                                       |
| Switches (`settings` key `delivery.config`) | `src/lib/delivery/config.ts` — default: off, dry run on, max 1.000, 5 s gap        |
| Parts of split orders (`delivery_parts`)    | `drizzle/0013_split_deliveries.sql`; `planPart()` in `src/lib/delivery/senders.ts` |
| Queue, claim, sending, result, watch        | `src/server/delivery/service.ts`                                                   |
| Agent auth, rate limit                      | `src/server/delivery/agent-api.ts`                                                 |
| Agent API                                   | `src/app/api/agent/*`                                                              |
| Timing log ("Catatan waktu" on the order)   | `deliveries.runs`, `src/lib/delivery/timings.ts`; steps timed by the agent (1.10+) |
| Queue on "paid"                             | `setOrderStatusAction` (`src/server/admin/actions.ts`)                             |
| Cancel on manual handling                   | `transitionOrder` (`src/server/orders/service.ts`)                                 |
| Worker + Discord                            | `src/worker/index.mts`, `src/server/notify/discord.ts`                             |
| New agent token                             | Admin → Auto-kirim → Tambah HP, or `npm run agent:create -- --name "Redfinger 1"`  |

Switches, phones, sender accounts and jobs that need a person: **Admin → Auto-kirim**
(`/admin/delivery`; owner edits, staff handle problem jobs). Agent screenshots of unclear / refused
jobs: `/admin/delivery-shots/[id]` (admins only).

## Agent API

All calls: `POST`, `Authorization: Bearer <token>`, JSON unless noted. Up to 600 calls / 10 min per
agent; wrong tokens are rate-limited per IP.

| Call                                      | Body                                                                                                           | Answer                                                                                                                                  |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/agent/heartbeat` (every ~30 s)      | `{ balance?, senderUsername?, appVersion?, signedOut?: [username] }`                                           | `{ ok, enabled, paused, pauseReason, dryRun, gapSeconds, senders: [{ username, robloxUserId }] }`                                       |
| `/api/agent/claim` (every ~3 s when idle) | `{ balance?, senderUsername?, canSwitch? }` (`canSwitch: false` = only jobs for this account)                  | `{ job: { id, robloxUserId, username, amount, dryRun, leaseUntil, sender: { id, username } \| null } \| null, reason?, gapSeconds }`    |
| `/api/agent/jobs/:id/sending`             | `{ balanceBefore?, senderUsername }`                                                                           | `{ ok: true }` → tap Send. `wrongSender` → switch to `job.sender` first. Anything else (or no answer) → **don't tap**, report `aborted` |
| `/api/agent/jobs/:id/result`              | multipart (`outcome`, `code?`, `message?`, `balanceAfter?`, `screenshot` file) or JSON with `screenshotBase64`, `timings?` | `{ ok, status }`; sending it twice is harmless                                                                                          |

`outcome`: `sent` (Roblox success screen), `refused` (Roblox refusal screen after Send), `unclear`,
`aborted` (gave up before Send), `dryRun`. The agent must only say `sent` when it saw the success
screen — never "no error found". For `refused`, `code` `SENDER_LIMIT` (the sender account's send
limit) or `SENDER_BALANCE` (not enough Robux) lets another account take the job — only with
`balanceAfter` read after the refusal; `RECIPIENT_LIMIT` and others are the buyer's side (no switch).
Claim `reason`: `off`, `paused`, `empty`, `noSender` (every account of this phone is full / resting).

## Phases

1. ✅ Backend: tables, delivery logic, agent API, worker checks, Discord pings, tests (2026-12-18).
2. ✅ Admin page "Auto-kirim": switches, queue, phones (add with token, pause/resume, new token),
   sender accounts with cookie + switcher, jobs that need a person ("Coba lagi", "Tandai terkirim",
   "Batalkan"), agent screenshots route (2026-12-18).
   2b. ✅ Order page card "Auto-kirim" (status, "Kirim otomatis" also for pre-orders / above the
   maximum, retry / mark sent / cancel), "Bot: …" badge and "Bot perlu dicek" tab in the order list,
   bulk "Tandai dibayar" on "Perlu dicek" (max 50, same path as one order: groups, bot queue)
   (2026-12-18).
3. ✅ Redfinger AutoX.js agent (the Mac emulator step was skipped: Redfinger is the phone):
   `scripts/mosherblox-agent.js` in the automatic-visend repo, one Roblox account per phone
   (switching accounts since 1.2), checks buyer + amount on the confirm screen before Send, "sent" only on the
   success screen, results kept on the phone until the server has them. Tested with a fake phone
   (unit tests) and against a local server (dry run, send, sender limit → other phone) (2026-12-18).
4. On Redfinger: dry run on production (check that the screen text is readable) → admin-triggered
   10 Robux to an own account (tune the success text if needed) → automatic after "paid" with a low
   maximum.
5. Go live + docs (`CLAUDE.md`, `decisions.md`, `deploy.md`).

## Open decisions (client)

1. Sending starts automatically when an admin marks paid (recommended) or only on "Kirim otomatis".
2. Accepting the Roblox terms risk: automating the app can get a sender account banned.
3. Two Redfinger plans + two dedicated sender accounts with Roblox Plus.
4. Pre-orders: queue when the store reopens, or always manual (now: manual).
5. Starting maximum per automatic order (now: 1.000 Robux).

## Automatic stock

Admin → Pengaturan → Stok Robux → "Ikuti akun pengirim bot" (`robux.stockAuto`, off by default). Store stock =
balance / day / 30-day room of all enabled accounts on enabled phones (`totalRoom`), minus open Send Username
orders the bot still has to send, including unpaid ones until their payment time is over. An offline phone still
counts (its orders wait). Not subtracted: test runs, cancelled jobs, and a waiting order bigger than everything the
accounts can send (it waits, smaller orders go past it; the order page and Auto-kirim say why).
