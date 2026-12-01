import { CalendarRange, ChevronLeft, ChevronRight, RotateCcw, TrendingDown, TrendingUp } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { adminCopy } from "@/app/admin/copy";
import { AdminShell } from "@/components/admin/admin-shell";
import { CountUp } from "@/components/admin/count-up";
import { RevenueChart, type ChartBar } from "@/components/admin/revenue-chart";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import {
  DASHBOARD_SCOPES,
  dashboardPeriod,
  isDashboardScope,
  percentChange,
  type BucketUnit,
  type DashboardPeriod,
  type DashboardScope,
} from "@/lib/dashboard-period";
import type { OrderStatus } from "@/lib/orders/types";
import { cn } from "@/lib/utils";
import { getDashboard, type DashboardBreakdownRow } from "@/server/admin/dashboard";
import { requireAdmin } from "@/server/auth/admin";

export const metadata: Metadata = { title: adminCopy.dashboard.title };

const t = adminCopy.dashboard;
const DEFAULT_SCOPE: DashboardScope = "month";

function hrefFor(scope: DashboardScope, key = "") {
  const search = new URLSearchParams();
  if (scope !== DEFAULT_SCOPE) search.set("p", scope);
  if (key) search.set("d", key);
  const query = search.toString();
  return query ? `/admin/dashboard?${query}` : "/admin/dashboard";
}

export default function AdminDashboardPage({ searchParams }: PageProps<"/admin/dashboard">) {
  return (
    <Suspense fallback={<DashboardSkeleton />}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}

async function Dashboard({ searchParams }: { searchParams: PageProps<"/admin/dashboard">["searchParams"] }) {
  const admin = await requireAdmin();
  const params = await searchParams;
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const scopeParam = one(params.p);
  const scope = isDashboardScope(scopeParam) ? scopeParam : DEFAULT_SCOPE;
  const now = new Date();
  // The range form sends from / to (native date pickers); arrows and links send d = from_to.
  const from = one(params.from).slice(0, 10);
  const to = one(params.to).slice(0, 10);
  const raw = scope === "range" && (from || to) ? `${from}_${to}` : one(params.d).slice(0, 21);
  const period = dashboardPeriod(scope, raw, now);

  const data = await getDashboard(period, now);

  const { totals, previous } = data;
  const change = previous ? percentChange(totals.revenue, previous.revenue) : null;
  const previousLabel = t.previousLabel[scope];
  const bars: ChartBar[] = data.series.map((bucket) => ({
    ...bucket,
    ...bucketLabels(bucket.key, data.unit, scope),
  }));

  return (
    <AdminShell admin={admin} current="dashboard">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink-900">{t.title}</h1>
          <p className="mt-1 max-w-xl text-sm text-ink-500">{t.description}</p>
        </div>
        <ScopeTabs current={scope} />
      </div>

      <PeriodNav period={period} />
      {scope === "range" ? <RangeForm period={period} today={todayKey(now)} /> : null}

      {/* Keyed on the period: picking another one replays the entrance animations. */}
      <div key={`${scope}:${period.key}`}>
        {/* Headline: revenue in the picked period, with the main counts next to it. */}
        <section
          aria-label={t.revenue}
          className="mt-4 grid gap-6 rounded-[1.75rem] bg-brand-400 p-5 text-coal motion-safe:animate-dash-rise sm:p-7 lg:grid-cols-[1.1fr_1fr] lg:items-center"
        >
          <div>
            <p className="text-sm font-semibold">{t.revenue}</p>
            <p className="mt-1 text-4xl font-bold tracking-tight tabular-nums sm:text-5xl">
              <CountUp value={totals.revenue} as="idr" />
            </p>
            {scope === "all" ? null : (
              <Change
                change={change}
                label={previousLabel}
                soFar={period.isCurrent}
                previous={previous?.revenue ?? 0}
              />
            )}
          </div>
          <dl className="grid grid-cols-2 gap-2">
            <Stat label={t.stats.orders} value={<CountUp value={totals.orders} />} />
            <Stat
              label={t.stats.average}
              value={<CountUp value={totals.orders ? Math.round(totals.revenue / totals.orders) : 0} as="idr" />}
            />
            <Stat
              label={t.stats.robux}
              value={
                <span className="inline-flex items-center gap-1.5">
                  <RobuxIcon tone="ink" className="size-4" aria-hidden="true" />
                  <CountUp value={totals.robux} />
                </span>
              }
            />
            <Stat label={t.stats.buyers} value={<CountUp value={totals.buyers} />} />
          </dl>
        </section>

        <div className="mt-4 [animation-delay:80ms] motion-safe:animate-dash-rise">
          <RevenueChart bars={bars} unit={t.chart.units[data.unit]} />
        </div>

        <div className="mt-4 grid gap-4 [animation-delay:160ms] motion-safe:animate-dash-rise lg:grid-cols-2">
          <Breakdown title={t.items.title} empty={t.items.empty} rows={data.items} total={totals.revenue} />
          <Breakdown title={t.payments.title} empty={t.payments.empty} rows={data.payments} total={totals.revenue} />
        </div>

        <StatusMix statuses={data.statuses} />
      </div>
    </AdminShell>
  );
}

// --- Period controls -------------------------------------------------------------------------

function ScopeTabs({ current }: { current: DashboardScope }) {
  return (
    <nav aria-label={t.scopeLabel} className="w-full sm:w-auto">
      <ul className="grid grid-cols-3 gap-0.5 rounded-2xl border border-brand-100 bg-white p-1 sm:flex sm:gap-1">
        {DASHBOARD_SCOPES.map((scope) => (
          <li key={scope} className="sm:flex-none">
            <Link
              href={hrefFor(scope)}
              aria-current={scope === current ? "page" : undefined}
              className={cn(
                "flex h-10 items-center justify-center rounded-xl px-1 text-xs font-semibold whitespace-nowrap transition-colors active:scale-[0.97] sm:px-3.5 sm:text-sm",
                scope === current ? "bg-ink-900 text-white" : "text-ink-500 hover:bg-brand-50 hover:text-ink-900",
              )}
            >
              {t.scopes[scope]}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function PeriodNav({ period }: { period: DashboardPeriod }) {
  const arrow =
    "grid size-11 shrink-0 place-items-center rounded-xl border border-brand-100 bg-white text-ink-900 transition-colors";
  return (
    <div className="mt-6 flex items-center gap-2">
      {period.scope === "all" ? null : period.prevKey ? (
        <Link
          href={hrefFor(period.scope, period.prevKey)}
          aria-label={t.prev}
          className={cn(arrow, "hover:border-brand-400 active:scale-[0.97]")}
        >
          <ChevronLeft className="size-4" aria-hidden="true" />
        </Link>
      ) : null}
      <h2 className="min-w-0 truncate px-1 text-base font-bold text-ink-900 sm:text-xl">
        {period.scope === "day" ? (
          <>
            <span className="sm:hidden">{mediumDay.format(utc(period.key))}</span>
            <span className="hidden sm:inline">{periodTitle(period)}</span>
          </>
        ) : (
          periodTitle(period)
        )}
      </h2>
      {period.scope === "all" ? null : period.nextKey ? (
        <Link
          href={hrefFor(period.scope, period.nextKey)}
          aria-label={t.next}
          className={cn(arrow, "hover:border-brand-400 active:scale-[0.97]")}
        >
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      ) : (
        <span aria-hidden="true" className={cn(arrow, "opacity-35")}>
          <ChevronRight className="size-4" />
        </span>
      )}
      {period.isCurrent ? null : (
        <Link
          href={hrefFor(period.scope)}
          title={t.backToNow}
          className="ml-auto inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 hover:bg-brand-50 hover:text-ink-900"
        >
          <RotateCcw className="size-4" aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">{t.backToNow}</span>
        </Link>
      )}
    </div>
  );
}

/** Own dates: two native date pickers in a plain GET form (works without JavaScript). */
function RangeForm({ period, today }: { period: DashboardPeriod; today: string }) {
  const [from, to] = period.key.split("_");
  const input =
    "h-11 w-full min-w-0 rounded-xl border-2 border-brand-100 bg-white px-3 text-sm text-ink-900 outline-none [color-scheme:light] hover:border-brand-300 focus:border-brand-500 dark:[color-scheme:dark]";
  return (
    <form
      action="/admin/dashboard"
      className="mt-3 grid grid-cols-2 items-end gap-2 rounded-2xl border border-brand-100 bg-white p-3 sm:flex sm:w-max"
    >
      <input type="hidden" name="p" value="range" />
      <label className="grid min-w-0 gap-1 text-xs font-semibold text-ink-500">
        {t.range.from}
        <input type="date" name="from" required defaultValue={from} max={today} className={input} />
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold text-ink-500">
        {t.range.to}
        <input type="date" name="to" required defaultValue={to} max={today} className={input} />
      </label>
      <button
        type="submit"
        className="col-span-2 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-brand-400 px-5 text-sm font-semibold text-coal transition-colors hover:bg-brand-300 active:scale-[0.97]"
      >
        <CalendarRange className="size-4" aria-hidden="true" />
        {t.range.apply}
      </button>
    </form>
  );
}

// --- Labels ----------------------------------------------------------------------------------

/** Formatters read calendar values from Date.UTC(…) dates, so the time zone is UTC on purpose. */
const fmt = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("id-ID", { ...options, timeZone: "UTC" });
const fullDay = fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" });
const mediumDay = fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const shortDay = fmt({ day: "numeric", month: "short" });
const weekday = fmt({ weekday: "short" });
const monthYear = fmt({ month: "long", year: "numeric" });
const shortMonth = fmt({ month: "short" });
const shortMonthYear = fmt({ month: "short", year: "2-digit" });

/** Today's date (YYYY-MM-DD) in WIB, the latest day the pickers allow. */
const todayKey = (now: Date) => new Date(now.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

const utc = (key: string) => {
  const [y, m = 1, d = 1] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};

function periodTitle(period: DashboardPeriod) {
  switch (period.scope) {
    case "all":
      return t.allTime;
    case "year":
      return period.key;
    case "month":
      return monthYear.format(utc(period.key));
    case "day":
      return fullDay.format(utc(period.key));
    case "range": {
      const [a, b] = period.key.split("_").map(utc);
      if (a.getTime() === b.getTime()) return mediumDay.format(a);
      const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
      return interpolate(t.weekRange, {
        from: sameYear ? shortDay.format(a) : `${shortDay.format(a)} ${a.getUTCFullYear()}`,
        to: `${shortDay.format(b)} ${b.getUTCFullYear()}`,
      });
    }
    case "week": {
      const end = utc(period.key);
      const start = new Date(end.getTime() - 6 * 24 * 60 * 60 * 1000);
      return interpolate(t.weekRange, {
        from: shortDay.format(start),
        to: `${shortDay.format(end)} ${end.getUTCFullYear()}`,
      });
    }
  }
}

function bucketLabels(key: string, unit: BucketUnit, scope: DashboardScope): { short: string; long: string } {
  switch (unit) {
    case "hour":
      return { short: key, long: `${key}.00–${key}.59 WIB` };
    case "day": {
      const date = utc(key);
      return {
        short:
          scope === "week"
            ? `${weekday.format(date)} ${date.getUTCDate()}`
            : scope === "range"
              ? shortDay.format(date)
              : String(date.getUTCDate()),
        long: mediumDay.format(date),
      };
    }
    case "month": {
      const date = utc(key);
      return {
        short: scope === "all" || scope === "range" ? shortMonthYear.format(date) : shortMonth.format(date),
        long: monthYear.format(date),
      };
    }
    case "year":
      return { short: key, long: key };
  }
}

// --- Pieces ----------------------------------------------------------------------------------

function Change({
  change,
  label,
  soFar,
  previous,
}: {
  change: number | null;
  label: string;
  soFar: boolean;
  previous: number;
}) {
  if (change === null) return <p className="mt-3 text-sm text-coal/70">{t.noCompare}</p>;
  const up = change >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  const rounded = Math.abs(change) >= 10 ? Math.round(Math.abs(change)) : Math.round(Math.abs(change) * 10) / 10;
  return (
    <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
      <span
        className={cn(
          "inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-bold tabular-nums",
          up ? "bg-coal text-brand-300" : "bg-blush-200 text-coal dark:bg-blush-300",
        )}
      >
        <Icon className="size-4" aria-hidden="true" />
        <span className="sr-only">{up ? t.up : t.down}</span>
        {formatNumber(rounded, "id")}%
      </span>
      <span className="text-coal/75">
        {interpolate(soFar ? t.vsPreviousSoFar : t.vsPrevious, { label })} ({formatIDR(previous)})
      </span>
    </p>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-2xl bg-coal/[0.07] px-4 py-3">
      <dt className="text-xs font-semibold text-coal/70">{label}</dt>
      <dd className="mt-0.5 truncate text-lg font-bold tabular-nums">{value}</dd>
    </div>
  );
}

function Breakdown({
  title,
  empty,
  rows,
  total,
}: {
  title: string;
  empty: string;
  rows: DashboardBreakdownRow[];
  total: number;
}) {
  const max = Math.max(1, ...rows.map((row) => row.revenue));
  return (
    <section className="rounded-[1.75rem] border border-brand-100 bg-white p-4 sm:p-6">
      <h2 className="text-sm font-semibold text-ink-900">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-6 mb-2 text-center text-sm text-ink-500">{empty}</p>
      ) : (
        <ul className="mt-4 grid gap-4">
          {rows.map((row, index) => (
            <li key={row.label}>
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-medium text-ink-900">{row.label}</span>
                <span className="shrink-0 font-bold text-ink-900 tabular-nums">{formatIDR(row.revenue)}</span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-brand-100">
                <div
                  className="h-full origin-left rounded-full bg-brand-600 motion-safe:animate-dash-grow-x"
                  style={{ width: `${(row.revenue / max) * 100}%`, animationDelay: `${300 + index * 70}ms` }}
                />
              </div>
              <p className="mt-1 text-xs text-ink-500 tabular-nums">
                {interpolate(t.ordersCount, { n: formatNumber(row.orders, "id") })}
                {row.robux > 0 ? ` · ${formatNumber(row.robux, "id")} Robux` : ""}
                {total > 0
                  ? ` · ${interpolate(t.share, { n: formatNumber(Math.round((row.revenue / total) * 100), "id") })}`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const STATUS_ORDER: OrderStatus[] = ["completed", "processing", "paid", "pending", "expired", "failed"];

/** One solid fill per status: the bar segment and its legend dot. */
const STATUS_FILL: Record<OrderStatus, string> = {
  completed: "bg-brand-600",
  processing: "bg-sky-500 dark:bg-sky-400",
  paid: "bg-indigo-500 dark:bg-indigo-400",
  pending: "bg-amber-400",
  expired: "bg-ink-300",
  failed: "bg-blush-500 dark:bg-blush-400",
};

function StatusMix({ statuses }: { statuses: Record<OrderStatus, number> }) {
  const all = STATUS_ORDER.reduce((sum, status) => sum + statuses[status], 0);
  const paid = statuses.paid + statuses.processing + statuses.completed;
  const decided = all - statuses.pending;
  const rate = decided > 0 ? Math.round((paid / decided) * 100) : null;
  const share = (n: number) => (all > 0 ? Math.round((n / all) * 100) : 0);
  return (
    <section className="mt-4 rounded-[1.75rem] border border-brand-100 bg-white p-4 [animation-delay:240ms] motion-safe:animate-dash-rise sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-ink-900">{t.statuses.title}</h2>
          <p className="mt-1 max-w-md text-xs text-ink-500">{t.statuses.hint}</p>
        </div>
        <div className="flex shrink-0 items-baseline gap-4 sm:text-right">
          <p>
            <span className="block text-2xl font-bold text-ink-900 tabular-nums">{formatNumber(all, "id")}</span>
            <span className="block text-xs text-ink-500">{t.statuses.created}</span>
          </p>
          {rate === null ? null : (
            <p>
              <span className="block text-2xl font-bold text-ink-900 tabular-nums">{rate}%</span>
              <span className="block text-xs text-ink-500" title={t.statuses.paidRateHint}>
                {t.statuses.paidRate}
              </span>
            </p>
          )}
        </div>
      </div>

      {/* Share of each status as one bar; the list below names every segment. */}
      <div
        aria-hidden="true"
        className="mt-5 flex h-3 origin-left gap-0.5 overflow-hidden rounded-full bg-brand-50 [animation-delay:400ms] motion-safe:animate-dash-grow-x"
      >
        {all > 0
          ? STATUS_ORDER.filter((status) => statuses[status] > 0).map((status) => (
              <span
                key={status}
                className={cn("h-full first:rounded-l-full last:rounded-r-full", STATUS_FILL[status])}
                style={{ width: `${(statuses[status] / all) * 100}%` }}
              />
            ))
          : null}
      </div>

      <ul className="mt-4 grid gap-x-8 sm:grid-cols-2 lg:grid-cols-3">
        {STATUS_ORDER.map((status) => (
          <li key={status} className="flex items-center gap-3 border-b border-brand-100 py-2.5 text-sm">
            <span aria-hidden="true" className={cn("size-2.5 shrink-0 rounded-full", STATUS_FILL[status])} />
            <span className="min-w-0 flex-1 truncate text-ink-700">{adminCopy.status[status]}</span>
            <span className="font-bold text-ink-900 tabular-nums">{formatNumber(statuses[status], "id")}</span>
            <span className="w-10 text-right text-xs text-ink-500 tabular-nums">{share(statuses[status])}%</span>
          </li>
        ))}
      </ul>
      {rate === null ? null : <p className="mt-3 text-xs text-ink-500">{t.statuses.paidRateNote}</p>}
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-24 sm:px-6" aria-busy="true">
      <div className="h-8 w-40 animate-pulse rounded-xl bg-brand-100" />
      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-20 animate-pulse rounded-2xl bg-white" />
        ))}
      </div>
      <div className="mt-12 h-48 animate-pulse rounded-[1.75rem] bg-brand-100" />
      <div className="mt-4 h-72 animate-pulse rounded-[1.75rem] bg-white" />
    </div>
  );
}
