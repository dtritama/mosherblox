import assert from "node:assert/strict";
import { test } from "node:test";
import {
  largestCapacity,
  limitDayStart,
  nextDailyReset,
  planPart,
  senderCapacity,
  sureCapacity,
  type SenderState,
} from "./senders";

const now = new Date("2026-12-18T12:00:00Z");
const sender = (extra: Partial<SenderState> = {}): SenderState => ({
  id: "a",
  username: "SenderA",
  robloxUserId: 1,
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

const plan = (senders: SenderState[], left: number, current: string | null, split = false) => {
  const result = planPart(senders, left, now, current, split);
  return result && [result.sender.id, result.amount];
};

test("switcher: the job goes to an account that can still pay for it", () => {
  const a = sender({ id: "a", username: "SenderA", sentDay: 4500 }); // 500 left today
  const b = sender({ id: "b", username: "SenderB", sentDay: 1000 }); // 4000 left
  assert.deepEqual(plan([a, b], 1000, "SenderA"), ["b", 1000]);
  // The account the phone is on wins when it can pay (no switch needed)…
  assert.deepEqual(plan([a, b], 400, "sendera"), ["a", 400]);
  // …otherwise the one with the most room.
  assert.deepEqual(plan([a, b], 400, null), ["b", 400]);
  assert.equal(plan([a, b], 4500, null), null);
  assert.equal(largestCapacity([a, b], now), 4000);
});

test("split: 200 Robux with 100 left on the first account", () => {
  const a = sender({ id: "a", username: "SenderA", sentDay: 4900 });
  const b = sender({ id: "b", username: "SenderB", balance: 100 });
  assert.deepEqual(plan([a], 200, "SenderA", true), ["a", 100]);
  assert.deepEqual(plan([b], 100, "SenderB", true), ["b", 100]);
  // Not allowed (the other accounts can't pay the rest): nothing is sent.
  assert.equal(plan([a], 200, "SenderA", false), null);
  // The current account is used up first, also when another one could pay it all.
  assert.deepEqual(plan([a, sender({ id: "c", username: "C" })], 200, "SenderA", true), ["a", 100]);
});

test("split: never sends or leaves less than 10 Robux", () => {
  const with_ = (balance: number) => sender({ balance });
  assert.deepEqual(plan([with_(100)], 105, "SenderA", true), ["a", 95]);
  assert.equal(plan([with_(9)], 200, "SenderA", true), null);
  assert.equal(plan([with_(12)], 15, "SenderA", true), null);
  assert.equal(sureCapacity(sender({ balance: null }), now), 0);
});

test("daily limit: new day from 07:05 WIB, counting from 07:00", () => {
  const wib = (time: string) => new Date(`2026-12-19T${time}+07:00`);
  const start = (time: string) => limitDayStart(wib(time)).toISOString();
  assert.equal(start("06:59:00"), "2026-12-18T00:00:00.000Z");
  assert.equal(start("07:04:59"), "2026-12-18T00:00:00.000Z");
  assert.equal(start("07:05:00"), "2026-12-19T00:00:00.000Z");
  assert.equal(start("23:30:00"), "2026-12-19T00:00:00.000Z");
  assert.equal(nextDailyReset(wib("06:00:00")).getTime(), wib("07:05:00").getTime());
  assert.equal(nextDailyReset(wib("22:00:00")).toISOString(), "2026-12-20T00:05:00.000Z");
});
