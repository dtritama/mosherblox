import { Lock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { adminCopy } from "@/app/admin/copy";
import { AdminShell } from "@/components/admin/admin-shell";
import { LimitedEditor } from "@/components/admin/limited-editor";
import { formatAdminDate } from "@/components/admin/status-badge";
import { acceptsAmount, getPaymentMethod } from "@/data/payments";
import { formatIDR, interpolate } from "@/i18n/format";
import { requireAdmin } from "@/server/auth/admin";
import { getLimitedCatalogForEditor, getLimitedOrders } from "@/server/limiteds";
import { listPaymentMethods } from "@/server/payment-methods";

export const metadata: Metadata = { title: adminCopy.limiteds.title };

const t = adminCopy.limiteds;
const g = adminCopy.gamepasses;

export default function AdminLimitedPage() {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-6xl animate-pulse px-4 py-24" aria-busy="true" />}>
      <Limited />
    </Suspense>
  );
}

async function Limited() {
  const admin = await requireAdmin();
  const owner = admin.role === "owner";
  // Straight from the database: if it can't be read, show an error instead of the defaults
  // (saving those would wipe the real list).
  let data;
  try {
    data = await Promise.all([getLimitedCatalogForEditor(), getLimitedOrders(), listPaymentMethods()]);
  } catch (error) {
    console.error("[admin] limited catalog read failed", error);
    return (
      <AdminShell admin={admin} current="limiteds">
        <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
        <p className="mt-4 rounded-2xl bg-blush-50 p-4 text-sm text-blush-900">{g.unavailable}</p>
      </AdminShell>
    );
  }
  const [{ catalog, meta }, orders, methods] = data;
  const qris = getPaymentMethod("qris");
  // Too expensive for QRIS and no transfer account: buyers could pick the item but not pay for it.
  const unpayable =
    qris?.maxAmount &&
    catalog.items.some((item) => !acceptsAmount(qris, item.price)) &&
    !methods.some((method) => method.active)
      ? qris.maxAmount
      : null;

  return (
    <AdminShell admin={admin} current="limiteds">
      <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
      <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.description}</p>
      <p className="mt-2 text-xs text-ink-500">
        {meta
          ? interpolate(g.lastSaved, { date: formatAdminDate(meta.updatedAt), name: meta.updatedBy ?? "—" })
          : g.neverSaved}
      </p>
      {!owner ? (
        <p className="mt-4 flex items-center gap-2 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">
          <Lock className="size-4 shrink-0" aria-hidden="true" />
          {t.ownerOnly}
        </p>
      ) : null}
      {unpayable ? (
        <p className="mt-4 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">
          {interpolate(t.noTransfer, { amount: formatIDR(unpayable) })}{" "}
          <Link href="/admin/payments" className="font-semibold underline underline-offset-4">
            {t.noTransferLink}
          </Link>
        </p>
      ) : null}
      <LimitedEditor catalog={catalog} orders={orders} updatedAt={meta?.updatedAt ?? null} owner={owner} />
    </AdminShell>
  );
}
