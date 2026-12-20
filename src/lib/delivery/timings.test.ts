import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSeconds, parseTimings, restSeconds } from "./timings";

test("only known steps with sane numbers are kept", () => {
  assert.deepEqual(parseTimings({ account: 45.26, profile: 12, amount: "9", send: -1, hack: 3, confirm: Infinity }), {
    account: 45.3,
    profile: 12,
  });
  assert.deepEqual(parseTimings(undefined), {});
  assert.deepEqual(parseTimings("x"), {});
});

test("the rest is what the steps don't explain", () => {
  assert.equal(restSeconds({ total: 60, steps: { account: 10, send: 42.4 } }), 8);
  assert.equal(restSeconds({ total: 10, steps: { account: 12 } }), 0);
  assert.equal(restSeconds({ total: 60, steps: {} }), null);
});

test("seconds read naturally", () => {
  assert.equal(formatSeconds(54.4), "54 dtk");
  assert.equal(formatSeconds(120), "2 mnt");
  assert.equal(formatSeconds(154), "2 mnt 34 dtk");
});
