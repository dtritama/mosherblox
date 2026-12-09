import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { adminCopy } from "@/app/admin/copy";
import { AdminShell } from "@/components/admin/admin-shell";
import { ShopEditor } from "@/components/admin/shop-editor";
import { formatAdminDate } from "@/components/admin/status-badge";
import { interpolate } from "@/i18n/format";
import { requireAdmin } from "@/server/auth/admin";
import { getShopCatalogForEditor } from "@/server/shop";

export const metadata: Metadata = { title: adminCopy.shop.title };

const t = adminCopy.shop;
const g = adminCopy.gamepasses;

export default function AdminShopPage() {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-6xl animate-pulse px-4 py-24" aria-busy="true" />}>
      <Shop />
    </Suspense>
  );
}

async function Shop() {
  const admin = await requireAdmin();
  const owner = admin.role === "owner";
  // Straight from the database: if it can't be read, show an error instead of the defaults
  // (saving those would wipe the real list).
  let catalog: Awaited<ReturnType<typeof getShopCatalogForEditor>>;
  try {
    catalog = await getShopCatalogForEditor();
  } catch (error) {
    console.error("[admin] shop catalog read failed", error);
    return (
      <AdminShell admin={admin} current="shop">
        <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
        <p className="mt-4 rounded-2xl bg-blush-50 p-4 text-sm text-blush-900">{g.unavailable}</p>
      </AdminShell>
    );
  }
  const { products, meta } = catalog;

  return (
    <AdminShell admin={admin} current="shop">
      <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
      <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.description}</p>
      <p className="mt-2 text-xs text-ink-500">
        {interpolate(t.productsCount, { count: products.length })} ·{" "}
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
      <ShopEditor products={products} updatedAt={meta?.updatedAt ?? null} owner={owner} />
    </AdminShell>
  );
}
