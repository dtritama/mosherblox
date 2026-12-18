import { json, readJson, robuxNumber, shortText, withAgent } from "@/server/delivery/agent-api";
import { sendersForAgent } from "@/server/delivery/senders";
import { getDeliveryConfig, touchAgent } from "@/server/delivery/service";

/**
 * Delivery agent check-in (every ~30 s, and at start): "I'm alive" + the sender's Robux balance.
 * Answers with the switches the agent follows (paused, dry run, pause between sends).
 * Body: { balance?, senderUsername?, appVersion? }; senderUsername null = the phone doesn't know yet.
 * `senders` = the accounts assigned to this phone: it finds out which one is logged in by opening
 * their profiles (only your own profile has "Edit profile").
 */
export async function POST(request: Request) {
  return withAgent(request, async (agent) => {
    const body = await readJson(request);
    if (!body) return json({ error: "invalid" }, 400);
    await touchAgent(agent.id, {
      balance: robuxNumber(body.balance),
      senderUsername: shortText(body.senderUsername, 40),
      senderUnknown: body.senderUsername === null,
      appVersion: shortText(body.appVersion, 40),
    });
    const [config, senders] = await Promise.all([getDeliveryConfig(), sendersForAgent(agent.id)]);
    return json({
      ok: true,
      agent: agent.name,
      enabled: config.enabled,
      paused: Boolean(agent.pausedAt),
      pauseReason: agent.pauseReason,
      dryRun: config.dryRun,
      gapSeconds: config.gapSeconds,
      senders: senders
        .filter((sender) => sender.robloxUserId !== null)
        .map(({ username, robloxUserId }) => ({ username, robloxUserId })),
    });
  });
}
