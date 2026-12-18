import { json, readJson, robuxNumber, shortText, withAgent } from "@/server/delivery/agent-api";
import { getDeliveryConfig, touchAgent } from "@/server/delivery/service";

/**
 * Delivery agent check-in (every ~30 s, and at start): "I'm alive" + the sender's Robux balance.
 * Answers with the switches the agent follows (paused, dry run, pause between sends).
 * Body: { balance?, senderUsername?, appVersion? }
 */
export async function POST(request: Request) {
  return withAgent(request, async (agent) => {
    const body = await readJson(request);
    if (!body) return json({ error: "invalid" }, 400);
    await touchAgent(agent.id, {
      balance: robuxNumber(body.balance),
      senderUsername: shortText(body.senderUsername, 40),
      appVersion: shortText(body.appVersion, 40),
    });
    const config = await getDeliveryConfig();
    return json({
      ok: true,
      agent: agent.name,
      enabled: config.enabled,
      paused: Boolean(agent.pausedAt),
      pauseReason: agent.pauseReason,
      dryRun: config.dryRun,
      gapSeconds: config.gapSeconds,
    });
  });
}
