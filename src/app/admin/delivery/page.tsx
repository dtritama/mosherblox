import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { adminCopy } from "@/app/admin/copy";
import { AdminShell } from "@/components/admin/admin-shell";
import { AutoDelivery } from "@/components/admin/auto-delivery";
import { LiveOrders } from "@/components/admin/live-orders";
import { getDeliveryOverview } from "@/server/admin/delivery";
import { getOrdersVersion } from "@/server/admin/orders";
import { requireAdmin } from "@/server/auth/admin";

export const metadata: Metadata = { title: adminCopy.autoDelivery.title };

const t = adminCopy.autoDelivery;

export default function AdminDeliveryPage() {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-6xl animate-pulse px-4 py-24" aria-busy="true" />}>
      <Delivery />
    </Suspense>
  );
}

async function Delivery() {
  const admin = await requireAdmin();
  const [overview, version] = await Promise.all([getDeliveryOverview(), getOrdersVersion()]);
  const owner = admin.role === "owner";

  return (
    <AdminShell admin={admin} current="autoDelivery">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.description}</p>
        </div>
        {/* Job changes write a version too: the page refreshes itself while it is open. */}
        <LiveOrders version={version} />
      </div>
      {!owner ? (
        <p className="mt-4 flex items-center gap-2 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">
          <Lock className="size-4 shrink-0" aria-hidden="true" />
          {t.ownerOnly}
        </p>
      ) : null}
      <AutoDelivery data={overview} owner={owner} />
    </AdminShell>
  );
}
