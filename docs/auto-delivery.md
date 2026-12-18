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
2. An agent claims the oldest job it can pay for (its reported balance ≥ amount). Locked with
   `FOR UPDATE SKIP LOCKED`: two agents never get the same job. Lease: 2 minutes.
3. Right before the final Send the agent calls **sending**. From here the job is never sent again
   automatically. The order moves paid → processing (actor `system`).
4. The agent reports the result with a screenshot:
   - **sent** + screenshot (+ balance dropped by exactly the amount, when readable) → screenshot added
     to `orders.delivery_proofs`, order → completed (stock, stats, Discord vouch as usual).
   - **refused** (Roblox said no, nothing sent) → `failed`, team ping.
   - **unclear**, balance mismatch, no screenshot → `needs_check` ("Cek manual"), team ping.
   - **aborted** before Send → back in the queue (max 3 attempts, then `failed`).
   - **dryRun** (dry-run mode: stopped before Send) → `needs_check` with the screenshot.
5. Worker every minute (`delivery.watch`): expired leases back to the queue; `sending` for more than
   5 minutes → `needs_check`; backlog ping (jobs waiting 10+ min or no agent online, max every 30 min).

Safety rules: an admin handling the order by hand (processing / completed / failed) cancels jobs not
yet at Send (`transitionOrder`). An agent that fails 3 jobs in a row pauses itself (team ping); its
jobs go to other agents. Agents only receive Roblox user ID, username and amount.

Statuses: `queued → claimed → sending → sent`, plus `failed`, `needs_check`, `cancelled`
(`src/lib/delivery/status.ts`, tested in `status.test.ts`, `npm test`).

## Volume (dashboard, 2026-12-18)

243 paid orders / 78.396 Robux in a day, nearly all between 12:00 and 20:00 WIB, peak ≈ 35–40
orders/hour. One phone ≈ 60–100 sends/hour (30–60 s each) → start with **2 phones, 2 sender
accounts** for headroom, a fallback and half the Robux per account. Real bottleneck after this: the
admin confirming payments by hand → bulk "paid" (phase 2) and a payment gateway (next project).

## Code

| What                                        | Where                                                                                  |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| Tables `deliveries`, `delivery_agents`      | `src/server/db/schema.ts`, `drizzle/0011_auto_delivery.sql`                            |
| Statuses, verdict rules                     | `src/lib/delivery/status.ts`                                                           |
| Switches (`settings` key `delivery.config`) | `src/lib/delivery/config.ts` — default: off, dry run on, max 1.000, 5 s gap            |
| Queue, claim, sending, result, watch        | `src/server/delivery/service.ts`                                                       |
| Agent auth, rate limit                      | `src/server/delivery/agent-api.ts`                                                     |
| Agent API                                   | `src/app/api/agent/*`                                                                  |
| Queue on "paid"                             | `setOrderStatusAction` (`src/server/admin/actions.ts`)                                 |
| Cancel on manual handling                   | `transitionOrder` (`src/server/orders/service.ts`)                                     |
| Worker + Discord                            | `src/worker/index.mts`, `src/server/notify/discord.ts`                                 |
| New agent token                             | `npm run agent:create -- --name "Redfinger 1"` (printed once; only the hash is stored) |

Until the admin settings UI exists (phase 2), the switches are a row in `settings`:

```sql
insert into settings (key, value) values ('delivery.config', '{"enabled":true,"dryRun":true,"maxAmount":1000,"gapSeconds":5}')
on conflict (key) do update set value = excluded.value;
```

## Agent API

All calls: `POST`, `Authorization: Bearer <token>`, JSON unless noted. Up to 600 calls / 10 min per
agent; wrong tokens are rate-limited per IP.

| Call                                      | Body                                                                                                           | Answer                                                                                             |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `/api/agent/heartbeat` (every ~30 s)      | `{ balance?, senderUsername?, appVersion? }`                                                                   | `{ ok, enabled, paused, pauseReason, dryRun, gapSeconds }`                                         |
| `/api/agent/claim` (every ~3 s when idle) | `{ balance? }`                                                                                                 | `{ job: { id, robloxUserId, username, amount, dryRun, leaseUntil } \| null, reason?, gapSeconds }` |
| `/api/agent/jobs/:id/sending`             | `{ balanceBefore? }`                                                                                           | `{ ok: true }` → tap Send. Anything else (or no answer) → **don't tap**, report `aborted`          |
| `/api/agent/jobs/:id/result`              | multipart (`outcome`, `code?`, `message?`, `balanceAfter?`, `screenshot` file) or JSON with `screenshotBase64` | `{ ok, status }`; sending it twice is harmless                                                     |

`outcome`: `sent` (Roblox success screen), `refused` (Roblox refusal screen after Send), `unclear`,
`aborted` (gave up before Send), `dryRun`. The agent must only say `sent` when it saw the success
screen — never "no error found".

## Phases

1. ✅ Backend: tables, delivery logic, agent API, worker checks, Discord pings, tests (2026-12-18).
2. Admin UI: order card ("Kirim otomatis", "Coba lagi", "Sudah saya kirim manual", "Batalkan"),
   "Cek manual" tab, settings switches, agents (add, pause/resume, balance, sends today), queue panel
   with low-balance warning, bulk "paid", agent screenshots route (admin only).
3. Mac ADB agent + emulator: local end-to-end, dry run then real sends.
4. Redfinger AutoX.js agent: dry run on production → admin-triggered 10 Robux to an own account →
   automatic after "paid" with a low maximum.
5. Go live + docs (`CLAUDE.md`, `decisions.md`, `deploy.md`).

## Open decisions (client)

1. Sending starts automatically when an admin marks paid (recommended) or only on "Kirim otomatis".
2. Accepting the Roblox terms risk: automating the app can get a sender account banned.
3. Two Redfinger plans + two dedicated sender accounts with Roblox Plus.
4. Pre-orders: queue when the store reopens, or always manual (now: manual).
5. Starting maximum per automatic order (now: 1.000 Robux).
