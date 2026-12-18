import assert from "node:assert/strict";
import { test } from "node:test";
import { largestCapacity, pickSender, senderCapacity, type SenderState } from "./senders";

const now = new Date("2026-12-18T12:00:00Z");
const sender = (extra: Partial<SenderState> = {}): SenderState => ({
  id: "a",
  username: "SenderA",
  enabled: true,
  balance: 20_000,
  dailyLimit: 5000,
  monthlyLimit: 10_000,
  sentDay: 0,
  sentMonth: 0,
  limitedUntil: null,
  cookieStatus: "ok",
  ...extra,
});

test("capacity is the smallest of balance, day left and month left", () => {
  assert.equal(senderCapacity(sender(), now), 5000);
  assert.equal(senderCapacity(sender({ sentDay: 4200 }), now), 800);
  assert.equal(senderCapacity(sender({ sentMonth: 9700 }), now), 300);
  assert.equal(senderCapacity(sender({ balance: 150 }), now), 150);
  assert.equal(senderCapacity(sender({ balance: null, dailyLimit: null, monthlyLimit: null }), now), Infinity);
});

test("blocked accounts can't send", () => {
  assert.equal(senderCapacity(sender({ enabled: false }), now), 0);
  assert.equal(senderCapacity(sender({ cookieStatus: "invalid" }), now), 0);
  assert.equal(senderCapacity(sender({ limitedUntil: new Date(now.getTime() + 60_000) }), now), 0);
  // A rest that is over no longer blocks.
  assert.equal(senderCapacity(sender({ limitedUntil: new Date(now.getTime() - 60_000) }), now), 5000);
});

test("switcher: the job goes to an account that can still pay for it", () => {
  const a = sender({ id: "a", username: "SenderA", sentDay: 4500 }); // 500 left today
  const b = sender({ id: "b", username: "SenderB", sentDay: 1000 }); // 4000 left
  assert.equal(pickSender([a, b], 1000, now, "SenderA")?.id, "b");
  // The account the phone is on wins when it can pay (no switch needed)…
  assert.equal(pickSender([a, b], 400, now, "sendera")?.id, "a");
  // …otherwise the one with the most room.
  assert.equal(pickSender([a, b], 400, now, null)?.id, "b");
  assert.equal(pickSender([a, b], 4500, now, null), null);
  assert.equal(largestCapacity([a, b], now), 4000);
});
