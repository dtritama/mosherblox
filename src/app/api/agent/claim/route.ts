import { json, readJson, robuxNumber, shortText, withAgent } from "@/server/delivery/agent-api";
import { claimJob, getDeliveryConfig, touchAgent } from "@/server/delivery/service";

/**
 * Delivery agent asks for its next job. Body: { balance?, senderUsername? } (the account the phone is
 * logged in on and its Robux right now). Answer: { job: { id, robloxUserId, username, amount, dryRun,
 * leaseUntil, sender } } — `sender` = the account to send from (switch to it first) — or
 * { job: null, reason } — then ask again after a few seconds.
 */
export async function POST(request: Request) {
  return withAgent(request, async (agent) => {
    const body = await readJson(request);
    if (!body) return json({ error: "invalid" }, 400);
    const balance = robuxNumber(body.balance);
    const senderUsername = shortText(body.senderUsername, 40);
    await touchAgent(agent.id, { balance, senderUsername });
    const [result, config] = await Promise.all([claimJob(agent, balance, senderUsername), getDeliveryConfig()]);
    return json({ ...result, gapSeconds: config.gapSeconds });
  });
}
