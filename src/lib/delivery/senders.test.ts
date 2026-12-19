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
  signedOut: false,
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
  // The one with the least that fits goes first (leftovers first), also when the phone is on the other.
  assert.deepEqual(plan([a, b], 400, "SenderB"), ["a", 400]);
  // A tie: the account the phone is on, no switch needed.
  assert.deepEqual(plan([a, { ...a, id: "c", username: "SenderC" }], 400, "senderc"), ["c", 400]);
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
  // Leftovers go first, also when another account could pay it all.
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

test("leftovers first: 100 Robux with 50 / 0 / 100 on the accounts → 50 + 50", () => {
  const kautsar = sender({ id: "kautsar", username: "Kautsar", balance: 50 });
  const jacob = sender({ id: "jacob", username: "Jacob", balance: 0 });
  const jessica = sender({ id: "jessica", username: "Jessica", balance: 100 });
  // Whoever is logged in, the smallest leftover goes first.
  for (const current of ["Kautsar", "Jacob", "Jessica", null]) {
    assert.deepEqual(plan([kautsar, jacob, jessica], 100, current, true), ["kautsar", 50]);
  }
  assert.deepEqual(plan([{ ...kautsar, balance: 0 }, jacob, jessica], 50, "Kautsar", true), ["jessica", 50]);
});

test("30 Robux: Nbcrgb may send 20 today, the phone is on Kautsar → 20 + 10", () => {
  const nbcrgb = sender({ id: "nbcrgb", username: "Nbcrgb", balance: 510, dailyLimit: 20 });
  const aswan = sender({ id: "aswan", username: "Aswan", balance: 5 });
  const kautsar = sender({ id: "kautsar", username: "Kautsar", balance: 138 });
  for (const current of ["Kautsar", "Aswan", "Nbcrgb"]) {
    assert.deepEqual(plan([kautsar, aswan, nbcrgb], 30, current, true), ["nbcrgb", 20]);
    assert.deepEqual(plan([kautsar, aswan, { ...nbcrgb, sentDay: 20 }], 10, current, true), ["kautsar", 10]);
  }
});

test("leftovers under 10 Robux stay: 5 on Aswan, 138 on Kautsar", () => {
  const aswan = sender({ id: "aswan", username: "Aswan", balance: 5 });
  const kautsar = sender({ id: "kautsar", username: "Kautsar", balance: 138 });
  assert.deepEqual(plan([aswan, kautsar], 10, "Aswan", true), ["kautsar", 10]);
  assert.deepEqual(plan([{ ...aswan, balance: 15 }, kautsar], 30, "Aswan", true), ["aswan", 15]);
});

test("signed-out accounts are skipped, unknown balances come last", () => {
  const signedOut = sender({ id: "x", username: "X", signedOut: true });
  const unknown = sender({ id: "u", username: "U", balance: null });
  const known = sender({ id: "k", username: "K", balance: 100 });
  assert.equal(plan([signedOut], 100, "X", true), null);
  assert.deepEqual(plan([unknown, known, signedOut], 100, "U"), ["k", 100]);
  assert.deepEqual(plan([unknown, known], 150, "K"), ["u", 150]);
});
