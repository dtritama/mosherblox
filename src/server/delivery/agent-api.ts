import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import type { DeliveryAgentRow } from "@/server/db/schema";
import { hit, isOverLimit, rateLimit } from "@/server/rate-limit";

/**
 * Shared plumbing for the delivery agents' API (/api/agent/*): token check, rate limits, JSON
 * answers. An agent sends `Authorization: Bearer <token>`; only the token's SHA-256 is stored
 * (delivery_agents.token_hash), made with `npm run agent:create`.
 */

/** Calls one agent may make: it asks for work every few seconds, so this is generous. */
const AGENT_CALLS = { limit: 600, windowMs: 10 * 60_000 } as const;

export const hashAgentToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

type Handler = (agent: DeliveryAgentRow) => Promise<Response>;

/** Runs `handler` for a known, enabled agent; everything else gets 401/429 and no details. */
export async function withAgent(request: Request, handler: Handler): Promise<Response> {
  if (await isOverLimit("agentAuthMiss")) return json({ error: "rateLimited" }, 429);
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  let agent: DeliveryAgentRow | undefined;
  try {
    if (token.length >= 20 && token.length <= 200) {
      [agent] = await getDb()
        .select()
        .from(schema.deliveryAgents)
        .where(and(eq(schema.deliveryAgents.tokenHash, hashAgentToken(token)), eq(schema.deliveryAgents.enabled, true)))
        .limit(1);
    }
  } catch (error) {
    console.error("[agent] auth failed", error);
    return json({ error: "unavailable" }, 503);
  }
  if (!agent) {
    await rateLimit("agentAuthMiss");
    return json({ error: "unauthorized" }, 401);
  }
  if (!hit(`agent:${agent.id}`, AGENT_CALLS.limit, AGENT_CALLS.windowMs)) return json({ error: "rateLimited" }, 429);
  try {
    return await handler(agent);
  } catch (error) {
    console.error(`[agent] ${new URL(request.url).pathname} failed for ${agent.name}`, error);
    return json({ error: "unavailable" }, 503);
  }
}

/** JSON body (small: agents send a few fields). */
export async function readJson(request: Request, maxLength = 2000): Promise<Record<string, unknown> | null> {
  try {
    const text = await request.text();
    if (text.length > maxLength) return null;
    const value: unknown = text ? JSON.parse(text) : {};
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A whole, non-negative number of Robux (or null when missing / wrong). */
export const robuxNumber = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

export const shortText = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
