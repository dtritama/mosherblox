import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { orderConfig } from "@/data/orders";
import { AGENT_OUTCOMES, type AgentOutcome } from "@/lib/delivery/status";
import { parseTimings } from "@/lib/delivery/timings";
import { json, readJson, robuxNumber, shortText, withAgent } from "@/server/delivery/agent-api";
import { reportResult, touchAgent, type AgentReport } from "@/server/delivery/service";
import { notifyTeam } from "@/server/jobs/queue";
import { SETTINGS_TAG } from "@/server/settings";
import { STATS_TAG } from "@/server/stats";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Screenshot + a few fields; base64 makes a screenshot about a third bigger. */
const MAX_BODY = Math.ceil(orderConfig.proofMaxBytes * 1.4) + 4096;

/**
 * The agent's result for a job. Either multipart form data (fields below + `screenshot` file) or
 * JSON with `screenshotBase64` (AutoX.js). Fields: outcome = sent | refused | unclear | aborted |
 * dryRun, code?, message?, balanceAfter?, timings? (JSON only: seconds per step). Sending the same result twice is harmless.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/agent/jobs/[id]/result">) {
  return withAgent(request, async (agent) => {
    const { id } = await params;
    if (!UUID.test(id)) return json({ error: "invalid" }, 400);
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "tooBig" }, 413);

    const report = await readReport(request);
    if (!report) return json({ error: "invalid" }, 400);
    if (typeof report.balanceAfter === "number") await touchAgent(agent.id, { balance: report.balanceAfter });

    const result = await reportResult(agent, id, report);
    if (!result.ok) return json(result, result.error === "notFound" ? 404 : result.error === "conflict" ? 409 : 400);

    if (result.completed) {
      // Stock, the success counter, leaderboard and hero cards changed (as when an admin completes).
      revalidateTag(SETTINGS_TAG, { expire: 0 });
      revalidateTag(STATS_TAG, { expire: 0 });
    }
    after(async () => {
      if (result.completed) await notifyTeam({ kind: "orderCompleted", orderId: result.orderId });
      if (result.problem) await notifyTeam({ kind: "deliveryProblem", deliveryId: id });
      if (result.agentPaused) await notifyTeam({ kind: "agentPaused", agentId: agent.id });
      if (result.senderRefused) await notifyTeam({ kind: "senderRefused", senderId: result.senderRefused });
    });
    return json({ ok: true, status: result.status });
  });
}

const isOutcome = (value: unknown): value is AgentOutcome =>
  typeof value === "string" && (AGENT_OUTCOMES as readonly string[]).includes(value);

async function readReport(request: Request): Promise<AgentReport | null> {
  const type = request.headers.get("content-type") ?? "";
  if (type.startsWith("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return null;
    }
    const outcome = form.get("outcome");
    if (!isOutcome(outcome)) return null;
    const file = form.get("screenshot");
    const balance = form.get("balanceAfter");
    return {
      outcome,
      code: shortText(form.get("code"), 60),
      message: shortText(form.get("message"), 500),
      balanceAfter: typeof balance === "string" && balance !== "" ? robuxNumber(Number(balance)) : null,
      screenshot: file instanceof File && file.size > 0 ? file : null,
    };
  }
  const body = await readJson(request, MAX_BODY);
  if (!body || !isOutcome(body.outcome)) return null;
  let screenshot: File | null = null;
  if (typeof body.screenshotBase64 === "string" && body.screenshotBase64) {
    const bytes = Buffer.from(body.screenshotBase64.replace(/^data:image\/\w+;base64,/, ""), "base64");
    screenshot = new File([bytes], "screenshot.png");
  }
  return {
    outcome: body.outcome,
    code: shortText(body.code, 60),
    message: shortText(body.message, 500),
    balanceAfter: robuxNumber(body.balanceAfter),
    screenshot,
    timings: parseTimings(body.timings),
  };
}
