import { json, readJson, robuxNumber, shortText, withAgent } from "@/server/delivery/agent-api";
import { markSending, touchAgent } from "@/server/delivery/service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The agent is about to tap the final Send. It may tap only after `{ ok: true }`; any other answer
 * (or no answer) means: don't send, report "aborted". Body: { balanceBefore?, senderUsername } — the
 * account the phone is on now; it must be the job's `sender` ("wrongSender" = switch accounts, try again).
 */
export async function POST(request: Request, { params }: RouteContext<"/api/agent/jobs/[id]/sending">) {
  return withAgent(request, async (agent) => {
    const { id } = await params;
    const body = await readJson(request);
    if (!body || !UUID.test(id)) return json({ error: "invalid" }, 400);
    const balanceBefore = robuxNumber(body.balanceBefore);
    const senderUsername = shortText(body.senderUsername, 40);
    await touchAgent(agent.id, { balance: balanceBefore, senderUsername });
    const result = await markSending(agent.id, id, balanceBefore, senderUsername);
    return json(result, result.ok ? 200 : 409);
  });
}
