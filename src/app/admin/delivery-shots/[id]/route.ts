import { getJobShot } from "@/server/admin/delivery";
import { getAdmin } from "@/server/auth/admin";
import { readAgentShot } from "@/server/payments/proof-storage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The delivery agent's screenshot of a job that did not end cleanly (refused, unclear…), for
 * logged-in admins only. Same headers as payment proofs: fixed type, no sniffing, no caching.
 */
export async function GET(_request: Request, { params }: RouteContext<"/admin/delivery-shots/[id]">) {
  if (!(await getAdmin())) return new Response("Unauthorized", { status: 401 });
  const { id } = await params;
  const file = UUID.test(id) ? await getJobShot(id) : null;
  const shot = file ? await readAgentShot(file) : null;
  if (!shot) return new Response("Not found", { status: 404 });
  return new Response(shot.bytes, {
    headers: {
      "Content-Type": shot.type,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
    },
  });
}
