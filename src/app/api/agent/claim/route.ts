import { json, readJson, robuxNumber, withAgent } from "@/server/delivery/agent-api";
import { claimJob, getDeliveryConfig, touchAgent } from "@/server/delivery/service";

/**
 * Delivery agent asks for its next job. Body: { balance? } (the sender's Robux right now; the agent
 * only gets a job it can pay for). Answer: { job: { id, robloxUserId, username, amount, dryRun,
 * leaseUntil } } or { job: null, reason } — then ask again after a few seconds.
 */
export async function POST(request: Request) {
  return withAgent(request, async (agent) => {
    const body = await readJson(request);
    if (!body) return json({ error: "invalid" }, 400);
    const balance = robuxNumber(body.balance);
    await touchAgent(agent.id, { balance });
    const [result, config] = await Promise.all([claimJob(agent, balance), getDeliveryConfig()]);
    return json({ ...result, gapSeconds: config.gapSeconds });
  });
}
