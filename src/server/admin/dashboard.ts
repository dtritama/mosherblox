import "server-only";
import { and, count, countDistinct, inArray, min, sql, type SQL } from "drizzle-orm";

import { getPaymentBrand } from "@/data/payment-brands";
import { getPaymentMethod } from "@/data/payments";
import { allTimeBuckets, BUCKET_FORMAT, type BucketUnit, type DashboardPeriod } from "@/lib/dashboard-period";
import type { OrderStatus } from "@/lib/orders/types";
import { getDb, schema } from "@/server/db";

/**
 * Numbers for the admin dashboard. Callers must have checked `requireAdmin()` first.
 *
 * Revenue ("pendapatan") = the total the buyer paid (incl. unique code) of every order an admin
 * marked paid that didn't fail afterwards: paid, processing and completed. It counts on the day
 * it was paid (`paid_at`, older rows without one: `created_at`), in WIB.
 */

const { orders } = schema;

const EARNING: OrderStatus[] = ["paid", "processing", "completed"];
const paidAt = sql`coalesce(${orders.paidAt}, ${orders.createdAt})`;
const money = (expr: SQL) => sql<number>`coalesce(${expr}, 0)::bigint`.mapWith(Number);
const robuxSum = money(sql`sum(${orders.robuxAmount}) filter (where ${orders.kind} = 'robux')`);

/** Raw SQL expressions don't carry a column type, so dates go in as ISO text cast to timestamptz. */
function within(column: SQL, from: Date | null, until: Date | null) {
  return and(
    from ? sql`${column} >= ${from.toISOString()}::timestamptz` : undefined,
    until ? sql`${column} < ${until.toISOString()}::timestamptz` : undefined,
  );
}
const earning = (from: Date | null, until: Date | null) =>
  and(inArray(orders.status, EARNING), within(paidAt, from, until));

export interface DashboardTotals {
  revenue: number;
  orders: number;
  robux: number;
  buyers: number;
}

async function totals(from: Date | null, until: Date | null): Promise<DashboardTotals> {
  const [row] = await getDb()
    .select({
      revenue: money(sql`sum(${orders.total})`),
      orders: count(),
      robux: robuxSum,
      buyers: countDistinct(orders.account),
    })
    .from(orders)
    .where(earning(from, until));
  return row ?? { revenue: 0, orders: 0, robux: 0, buyers: 0 };
}

export interface DashboardBucket {
  key: string;
  revenue: number;
  orders: number;
}

export interface DashboardBreakdownRow {
  label: string;
  revenue: number;
  orders: number;
  /** Robux in these orders (Robux rows only). */
  robux: number;
}

export interface DashboardData {
  totals: DashboardTotals;
  previous: DashboardTotals | null;
  unit: BucketUnit;
  series: DashboardBucket[];
  items: DashboardBreakdownRow[];
  payments: DashboardBreakdownRow[];
  /** Orders created in the period, by current status. */
  statuses: Record<OrderStatus, number>;
}

const ROBUX_LABEL = { "send-username": "Robux · Send Username", gamepass: "Robux · Gamepass" } as const;

function paymentLabel(id: string) {
  if (id === "qris") return "QRIS";
  if (id === "other") return "Transfer lain";
  return getPaymentBrand(id)?.name ?? getPaymentMethod(id)?.name ?? id;
}

/** Top rows by revenue; the rest folded into one "Lainnya" row. */
function topRows(rows: DashboardBreakdownRow[], limit: number) {
  const merged = new Map<string, DashboardBreakdownRow>();
  for (const row of rows) {
    const seen = merged.get(row.label);
    if (seen) {
      seen.revenue += row.revenue;
      seen.orders += row.orders;
      seen.robux += row.robux;
    } else merged.set(row.label, { ...row });
  }
  const sorted = [...merged.values()].sort((a, b) => b.revenue - a.revenue || b.orders - a.orders);
  if (sorted.length <= limit) return sorted;
  const rest = sorted.slice(limit - 1).reduce(
    (sum, row) => ({
      label: "Lainnya",
      revenue: sum.revenue + row.revenue,
      orders: sum.orders + row.orders,
      robux: sum.robux + row.robux,
    }),
    { label: "Lainnya", revenue: 0, orders: 0, robux: 0 },
  );
  return [...sorted.slice(0, limit - 1), rest];
}

export async function getDashboard(period: DashboardPeriod, now: Date): Promise<DashboardData> {
  const db = getDb();
  const { from, until } = period;

  let unit = period.unit;
  let buckets = period.buckets;
  if (period.scope === "all") {
    const [first] = await db
      .select({ at: min(paidAt) })
      .from(orders)
      .where(inArray(orders.status, EARNING));
    const firstAt = first?.at ? new Date(first.at as string | Date) : null;
    const firstMonth = firstAt ? new Date(firstAt.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 7) : null;
    ({ unit, buckets } = allTimeBuckets(firstMonth, now));
  }

  const bucket = sql<string>`to_char(${paidAt} at time zone 'Asia/Jakarta', ${sql.raw(`'${BUCKET_FORMAT[unit]}'`)})`;

  const [current, previous, seriesRows, itemRows, paymentRows, statusRows] = await Promise.all([
    totals(from, until),
    period.previous ? totals(period.previous.from, period.previous.until) : Promise.resolve(null),
    db
      .select({ key: bucket, revenue: money(sql`sum(${orders.total})`), orders: count() })
      .from(orders)
      .where(earning(from, until))
      .groupBy(bucket),
    db
      .select({
        kind: orders.kind,
        method: orders.robuxMethod,
        name: orders.productName,
        revenue: money(sql`sum(${orders.total})`),
        orders: count(),
        robux: robuxSum,
      })
      .from(orders)
      .where(earning(from, until))
      .groupBy(orders.kind, orders.robuxMethod, orders.productName),
    db
      .select({ method: orders.paymentMethod, revenue: money(sql`sum(${orders.total})`), orders: count() })
      .from(orders)
      .where(earning(from, until))
      .groupBy(orders.paymentMethod),
    db
      .select({ status: orders.status, n: count() })
      .from(orders)
      .where(within(sql`${orders.createdAt}`, from, until))
      .groupBy(orders.status),
  ]);

  const byKey = new Map(seriesRows.map((row) => [row.key, row]));
  const statuses: Record<OrderStatus, number> = {
    pending: 0,
    paid: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    expired: 0,
  };
  for (const { status, n } of statusRows) statuses[status] = n;

  return {
    totals: current,
    previous,
    unit,
    series: buckets.map((key) => ({ key, revenue: byKey.get(key)?.revenue ?? 0, orders: byKey.get(key)?.orders ?? 0 })),
    items: topRows(
      itemRows.map((row) => ({
        label: row.kind === "robux" && row.method ? ROBUX_LABEL[row.method] : row.name,
        revenue: row.revenue,
        orders: row.orders,
        robux: row.robux,
      })),
      6,
    ),
    payments: topRows(
      paymentRows.map((row) => ({
        label: paymentLabel(row.method),
        revenue: row.revenue,
        orders: row.orders,
        robux: 0,
      })),
      5,
    ),
    statuses,
  };
}
