import { eq } from "drizzle-orm";

import { normalizeOrderId } from "@/lib/orders/order-id";
import { getAdmin } from "@/server/auth/admin";
import { getDb, schema } from "@/server/db";
import { readOrderLoginImage } from "@/server/orders/login-vault";

/**
 * Roblox Plus: the buyer's backup-code photo, decrypted for logged-in admins while the order is
 * paid or being processed. Fixed image type, no sniffing, never cached, sandboxed.
 */
export async function GET(_request: Request, { params }: RouteContext<"/admin/order-logins/[orderId]">) {
  if (!(await getAdmin())) return new Response("Unauthorized", { status: 401 });
  const id = normalizeOrderId((await params).orderId);
  if (!id) return new Response("Not found", { status: 404 });
  const [order] = await getDb()
    .select({ status: schema.orders.status })
    .from(schema.orders)
    .where(eq(schema.orders.id, id))
    .limit(1);
  const image =
    order && (order.status === "paid" || order.status === "processing") ? await readOrderLoginImage(id) : null;
  if (!image) return new Response("Not found", { status: 404 });
  return new Response(image.bytes, {
    headers: {
      "Content-Type": image.type,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; sandbox",
    },
  });
}
