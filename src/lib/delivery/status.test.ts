import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDeliveryConfig } from "./config";
import {
  canMoveDelivery,
  judgeReport,
  markSentSplit,
  MAX_ATTEMPTS,
  type AgentOutcome,
  type DeliveryStatus,
} from "./status";

const report = (from: DeliveryStatus, outcome: AgentOutcome, extra: Partial<Parameters<typeof judgeReport>[0]> = {}) =>
  judgeReport({
    from,
    outcome,
    dryRun: false,
    attempts: 1,
    amount: 1000,
    balanceBefore: null,
    balanceAfter: null,
    hasScreenshot: true,
    ...extra,
  });

test("a job that reached Send never goes back to the queue by itself", () => {
  for (const outcome of ["sent", "refused", "unclear", "aborted", "dryRun"] as const) {
    assert.notEqual(report("sending", outcome)?.status, "queued");
    assert.notEqual(report("sending", outcome, { balanceBefore: 5000, balanceAfter: 5000 })?.status, "queued");
  }
});

test("switcher: a sender refusal with an unchanged balance goes to another account", () => {
  const limit = report("sending", "refused", { code: "SENDER_LIMIT", balanceBefore: 5000, balanceAfter: 5000 });
  assert.deepEqual(limit, {
    status: "queued",
    code: "SENDER_LIMIT",
    countsAsFailure: false,
    senderRefusal: "SENDER_LIMIT",
  });
  assert.equal(
    report("sending", "refused", { code: "SENDER_BALANCE", balanceBefore: 300, balanceAfter: 300 })?.status,
    "queued",
  );
  // No balance proof, or the balance moved: a person checks.
  assert.equal(report("sending", "refused", { code: "SENDER_LIMIT" })?.status, "failed");
  assert.equal(
    report("sending", "refused", { code: "SENDER_LIMIT", balanceBefore: 5000, balanceAfter: 4000 })?.status,
    "failed",
  );
  // The buyer's limit is not the sender's problem: no switch.
  assert.equal(
    report("sending", "refused", { code: "RECIPIENT_LIMIT", balanceBefore: 5000, balanceAfter: 5000 })?.status,
    "failed",
  );
});

test("finished jobs are final", () => {
  assert.equal(canMoveDelivery("sent", "queued"), false);
  assert.equal(canMoveDelivery("cancelled", "queued"), false);
});

test("a clean send with matching balance is sent", () => {
  assert.deepEqual(report("sending", "sent", { balanceBefore: 5000, balanceAfter: 4000 }), {
    status: "sent",
    countsAsFailure: false,
  });
  // Balance unreadable: the success screen + screenshot are enough.
  assert.equal(report("sending", "sent")?.status, "sent");
});

test("a send with the wrong balance drop or no screenshot goes to an admin", () => {
  assert.equal(report("sending", "sent", { balanceBefore: 5000, balanceAfter: 5000 })?.code, "BALANCE_MISMATCH");
  assert.equal(report("sending", "sent", { balanceBefore: 5000, balanceAfter: 3000 })?.status, "needs_check");
  assert.equal(report("sending", "sent", { hasScreenshot: false })?.code, "NO_SCREENSHOT");
});

test("a buyer at their limit goes to an admin, but never counts against the phone", () => {
  const buyer = report("sending", "refused", { code: "RECIPIENT_LIMIT", balanceBefore: 5000, balanceAfter: 5000 });
  assert.deepEqual(buyer, { status: "failed", code: "REFUSED", countsAsFailure: false });
  assert.equal(report("sending", "refused", { code: "OTHER" })?.countsAsFailure, true);
});

test("refused and unclear after Send", () => {
  assert.equal(report("sending", "refused")?.status, "failed");
  assert.equal(report("sending", "unclear")?.status, "needs_check");
});

test("giving up before Send queues again, until too many attempts", () => {
  assert.equal(report("claimed", "aborted", { attempts: 1 })?.status, "queued");
  assert.equal(report("claimed", "aborted", { attempts: MAX_ATTEMPTS })?.status, "failed");
});

test("reports that don't fit the job are refused", () => {
  assert.equal(report("claimed", "sent"), null); // never said it was sending
  assert.equal(report("claimed", "dryRun"), null); // not a dry-run job
  assert.equal(report("queued", "sent"), null);
  assert.equal(report("sent", "sent"), null);
  assert.equal(report("sending", "aborted"), null);
  // The phone never got our "ok", so it did not tap Send: safe to try again (but not forever).
  assert.equal(report("sending", "aborted", { code: "NOT_CLEARED" })?.status, "queued");
  assert.equal(report("sending", "aborted", { code: "NOT_CLEARED", attempts: MAX_ATTEMPTS })?.status, "failed");
  assert.equal(report("sending", "aborted", { code: "AGENT_ERROR" }), null);
});

test("dry run ends with an admin", () => {
  assert.equal(report("claimed", "dryRun", { dryRun: true })?.code, "DRY_RUN");
});

test("delivery config falls back per field", () => {
  assert.deepEqual(parseDeliveryConfig(null), { enabled: false, dryRun: true, maxAmount: 1000, gapSeconds: 5 });
  assert.deepEqual(parseDeliveryConfig({ enabled: true, dryRun: false, maxAmount: 2.5, gapSeconds: 999 }), {
    enabled: true,
    dryRun: false,
    maxAmount: 1000,
    gapSeconds: 5,
  });
});

test("mark sent: only the part the bot was sending counts", () => {
  const job = { amount: 200, sentAmount: 0, partAmount: 100, dryRun: false, sendingAt: new Date() };
  assert.deepEqual(markSentSplit(job), { rest: 200, part: 100, byBot: true });
  assert.deepEqual(markSentSplit({ ...job, sentAmount: 100 }), { rest: 100, part: 100, byBot: true });
  // Dry run / never reached Send: the admin sent everything by hand.
  assert.deepEqual(markSentSplit({ ...job, dryRun: true }), { rest: 200, part: 200, byBot: false });
  assert.deepEqual(markSentSplit({ ...job, sendingAt: null }), { rest: 200, part: 200, byBot: false });
});
