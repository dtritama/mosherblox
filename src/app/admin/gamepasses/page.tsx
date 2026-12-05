import { Lock } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";

import { adminCopy } from "@/app/admin/copy";
import { AdminShell } from "@/components/admin/admin-shell";
import { GamepassEditor } from "@/components/admin/gamepass-editor";
import { formatAdminDate } from "@/components/admin/status-badge";
import { interpolate } from "@/i18n/format";
import { requireAdmin } from "@/server/auth/admin";
import { getGamepassCatalogForEditor } from "@/server/gamepasses";

export const metadata: Metadata = { title: adminCopy.gamepasses.title };

const t = adminCopy.gamepasses;

export default function AdminGamepassesPage() {
  return (
    <Suspense fallback={<div className="mx-auto h-96 max-w-6xl animate-pulse px-4 py-24" aria-busy="true" />}>
      <Gamepasses />
    </Suspense>
  );
}

async function Gamepasses() {
  const admin = await requireAdmin();
  const owner = admin.role === "owner";
  // Straight from the database: if it can't be read, show an error instead of the defaults
  // (saving those would wipe the real list).
  let catalog: Awaited<ReturnType<typeof getGamepassCatalogForEditor>>;
  try {
    catalog = await getGamepassCatalogForEditor();
  } catch (error) {
    console.error("[admin] gamepass catalog read failed", error);
    return (
      <AdminShell admin={admin} current="gamepasses">
        <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
        <p className="mt-4 rounded-2xl bg-blush-50 p-4 text-sm text-blush-900">{t.unavailable}</p>
      </AdminShell>
    );
  }
  const { games, meta } = catalog;

  return (
    <AdminShell admin={admin} current="gamepasses">
      <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
      <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.description}</p>
      <p className="mt-2 text-xs text-ink-500">
        {interpolate(t.gamesCount, { count: games.length })} ·{" "}
        {meta
          ? interpolate(t.lastSaved, { date: formatAdminDate(meta.updatedAt), name: meta.updatedBy ?? "—" })
          : t.neverSaved}
      </p>
      {!owner ? (
        <p className="mt-4 flex items-center gap-2 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">
          <Lock className="size-4 shrink-0" aria-hidden="true" />
          {t.ownerOnly}
        </p>
      ) : null}
      <GamepassEditor games={games} updatedAt={meta?.updatedAt ?? null} owner={owner} />
    </AdminShell>
  );
}
