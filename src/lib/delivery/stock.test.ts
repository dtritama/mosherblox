import assert from "node:assert/strict";
import { test } from "node:test";
import type { SenderState } from "./senders";
import { computeAutoStock, type OpenOrder } from "./stock";

const now = new Date("2026-12-18T12:00:00Z");
const sender = (extra: Partial<SenderState> = {}): SenderState => ({
  id: "a",
  username: "SenderA",
  robloxUserId: 1,
  enabled: true,
  balance: 100,
  dailyLimit: 20,
  monthlyLimit: 10_000,
  sentDay: 0,
  sentMonth: 0,
  limitedUntil: null,
  cookieStatus: "ok",
  signedOut: false,
  ...extra,
});
const job = (status: NonNullable<OpenOrder["job"]>["status"], extra: Partial<NonNullable<OpenOrder["job"]>> = {}) => ({
  status,
  sentAmount: 0,
  partAmount: null,
  dryRun: false,
  ...extra,
});
const stock = (senders: SenderState[], orders: OpenOrder[] = []) => computeAutoStock(senders, orders, now);

test("stock = what all accounts can send today", () => {
  assert.equal(stock([sender(), sender()]).stock, 40);
  assert.equal(stock([sender({ sentDay: 20 }), sender()]).stock, 20);
  assert.equal(stock([sender({ enabled: false }), sender({ signedOut: true })]).stock, 0);
  assert.equal(stock([]).stock, 0);
  // 5 Robux left on an account is less than the smallest send.
  assert.equal(stock([sender({ balance: 5 }), sender()]).stock, 20);
});

test("an unknown balance counts as nothing, and is reported", () => {
  const result = stock([sender({ balance: null }), sender()]);
  assert.deepEqual([result.stock, result.unknown], [20, 1]);
});

test("orders on their way are taken off", () => {
  const two = [sender(), sender()];
  assert.equal(stock(two, [{ amount: 10, job: null }]).stock, 30);
  assert.equal(
    stock(two, [
      { amount: 10, job: job("queued") },
      { amount: 20, job: job("claimed") },
    ]).stock,
    10,
  );
  assert.equal(
    stock(two, [
      { amount: 30, job: null },
      { amount: 30, job: null },
    ]).stock,
    0,
  );
  // Half sent already: only the rest is still needed.
  assert.equal(stock(two, [{ amount: 50, job: job("queued", { sentAmount: 40 }) }]).stock, 30);
});

test("finished, cancelled and test-run orders are not taken off", () => {
  const two = [sender(), sender()];
  assert.equal(stock(two, [{ amount: 10, job: job("needs_check", { dryRun: true }) }]).stock, 40);
  assert.equal(
    stock(two, [
      { amount: 10, job: job("cancelled") },
      { amount: 10, job: job("sent") },
    ]).stock,
    40,
  );
  // Unclear send: that part is already in the account's sent total.
  assert.equal(stock(two, [{ amount: 30, job: job("needs_check", { partAmount: 20 }) }]).stock, 30);
});

test("an order bigger than everything the accounts can send doesn't empty the store", () => {
  const result = stock(
    [sender(), sender()],
    [
      { amount: 1000, job: job("queued") },
      { amount: 10, job: null },
    ],
  );
  assert.deepEqual([result.stock, result.tooBig], [30, 1]);
  // …unless part of it was sent: the rest has to follow.
  assert.equal(stock([sender()], [{ amount: 1000, job: job("queued", { sentAmount: 500 }) }]).stock, 0);
});
