/**
 * Periods for the admin dashboard, in the store's time zone (WIB = UTC+7, no daylight saving).
 * Pure functions: the page turns `?p=…&d=…` into a range, the server sums orders inside it.
 *
 *   day    d = YYYY-MM-DD   chart per hour
 *   week   d = YYYY-MM-DD   7 days ending on that day, chart per day
 *   month  d = YYYY-MM      chart per day
 *   year   d = YYYY         chart per month
 *   all    (no d)           chart per month (per year after 3 years), from the first order
 *   range  d = YYYY-MM-DD_YYYY-MM-DD   own dates (both inclusive); per day up to 62 days, then
 *                           per month, per year after 3 years
 */

export const DASHBOARD_SCOPES = ["day", "week", "month", "year", "all", "range"] as const;
export type DashboardScope = (typeof DASHBOARD_SCOPES)[number];
export const isDashboardScope = (value: string): value is DashboardScope =>
  (DASHBOARD_SCOPES as readonly string[]).includes(value);

/** How the chart groups orders; also the Postgres `to_char` format of a bucket key. */
export type BucketUnit = "hour" | "day" | "month" | "year";
export const BUCKET_FORMAT: Record<BucketUnit, string> = {
  hour: "HH24",
  day: "YYYY-MM-DD",
  month: "YYYY-MM",
  year: "YYYY",
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const WIB = 7 * HOUR;

/** Calendar parts of a moment, as seen in WIB. */
function wibParts(date: Date) {
  const local = new Date(date.getTime() + WIB);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate() };
}
/** Midnight WIB of that calendar day (month / day may overflow, like Date.UTC). */
const wibMidnight = (y: number, m: number, d = 1) => new Date(Date.UTC(y, m, d) - WIB);
const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

export interface DashboardPeriod {
  scope: DashboardScope;
  /** The `d` URL value of this period ("" for all). */
  key: string;
  /** Inclusive / exclusive; null = no limit (all time). */
  from: Date | null;
  until: Date | null;
  /** Same length just before, cut to the same point when this period is still running. */
  previous: { from: Date; until: Date } | null;
  prevKey: string | null;
  /** Null when the next period hasn't started yet. */
  nextKey: string | null;
  /** True when "now" falls inside this period. */
  isCurrent: boolean;
  unit: BucketUnit;
  /** Bucket keys in order (for "all" the server fills them from the first order). */
  buckets: string[];
}

/** The period for `?p=&d=`; a wrong or future `d` falls back to the one containing now. */
export function dashboardPeriod(scope: DashboardScope, raw: string, now: Date): DashboardPeriod {
  const today = wibParts(now);

  if (scope === "all") {
    return {
      scope,
      key: "",
      from: null,
      until: null,
      previous: null,
      prevKey: null,
      nextKey: null,
      isCurrent: true,
      unit: "month",
      buckets: [],
    };
  }

  if (scope === "year") {
    const year = /^20\d{2}$/.test(raw) && Number(raw) <= today.y ? Number(raw) : today.y;
    const from = wibMidnight(year, 0);
    const until = wibMidnight(year + 1, 0);
    return finish({
      scope,
      key: String(year),
      from,
      until,
      prevFrom: wibMidnight(year - 1, 0),
      prevKey: String(year - 1),
      nextKey: year + 1 <= today.y ? String(year + 1) : null,
      unit: "month",
      buckets: Array.from({ length: 12 }, (_, m) => `${year}-${pad(m + 1)}`),
      now,
    });
  }

  if (scope === "month") {
    const match = /^(20\d{2})-(\d{2})$/.exec(raw);
    let y = today.y;
    let m = today.m;
    if (match) {
      const ry = Number(match[1]);
      const rm = Number(match[2]) - 1;
      if (rm >= 0 && rm < 12 && (ry < today.y || (ry === today.y && rm <= today.m))) [y, m] = [ry, rm];
    }
    const days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const prev = new Date(Date.UTC(y, m - 1, 1));
    const next = new Date(Date.UTC(y, m + 1, 1));
    const nextStarted =
      next.getUTCFullYear() < today.y || (next.getUTCFullYear() === today.y && next.getUTCMonth() <= today.m);
    return finish({
      scope,
      key: `${y}-${pad(m + 1)}`,
      from: wibMidnight(y, m),
      until: wibMidnight(y, m + 1),
      prevFrom: wibMidnight(y, m - 1),
      prevKey: `${prev.getUTCFullYear()}-${pad(prev.getUTCMonth() + 1)}`,
      nextKey: nextStarted ? `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}` : null,
      unit: "day",
      buckets: Array.from({ length: days }, (_, i) => dayKey(y, m, i + 1)),
      now,
    });
  }

  const todayStart = wibMidnight(today.y, today.m, today.d);
  const keyOf = (date: Date) => {
    const p = wibParts(date);
    return dayKey(p.y, p.m, p.d);
  };

  if (scope === "range") {
    const [rawFrom = "", rawTo = ""] = raw.split("_");
    let end = parseDay(rawTo) ?? todayStart;
    if (end > todayStart) end = todayStart;
    let start = parseDay(rawFrom) ?? new Date(end.getTime() - 29 * DAY);
    if (start > end) [start, end] = [end, start];
    const days = Math.round((end.getTime() - start.getTime()) / DAY) + 1;
    const until = new Date(end.getTime() + DAY);
    const key = (a: Date, b: Date) => `${keyOf(a)}_${keyOf(b)}`;
    const nextEnd = new Date(end.getTime() + days * DAY);
    return finish({
      scope,
      key: key(start, end),
      from: start,
      until,
      prevFrom: new Date(start.getTime() - days * DAY),
      prevKey: key(new Date(start.getTime() - days * DAY), new Date(end.getTime() - days * DAY)),
      nextKey: nextEnd <= todayStart ? key(new Date(start.getTime() + days * DAY), nextEnd) : null,
      ...rangeBuckets(start, end, days),
      now,
    });
  }

  // day / week: anchored on one calendar day (the last day of a week).
  let anchor = todayStart;
  const picked = parseDay(raw);
  if (picked && picked <= todayStart) anchor = picked;
  const length = scope === "day" ? 1 : 7;
  const until = new Date(anchor.getTime() + DAY);
  const from = new Date(until.getTime() - length * DAY);
  const nextAnchor = new Date(anchor.getTime() + length * DAY);
  return finish({
    scope,
    key: keyOf(anchor),
    from,
    until,
    prevFrom: new Date(from.getTime() - length * DAY),
    prevKey: keyOf(new Date(anchor.getTime() - length * DAY)),
    nextKey: nextAnchor <= todayStart ? keyOf(nextAnchor) : null,
    unit: scope === "day" ? "hour" : "day",
    buckets:
      scope === "day"
        ? Array.from({ length: 24 }, (_, h) => pad(h))
        : Array.from({ length: 7 }, (_, i) => keyOf(new Date(from.getTime() + i * DAY))),
    now,
  });
}

/** Midnight WIB of a YYYY-MM-DD day; null when it isn't a real date. */
function parseDay(raw: string): Date | null {
  const match = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const date = wibMidnight(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const p = wibParts(date);
  return dayKey(p.y, p.m, p.d) === raw ? date : null;
}

/** Chart buckets for an own range: days up to 62, then months up to 36, then years. */
function rangeBuckets(start: Date, end: Date, days: number): { unit: BucketUnit; buckets: string[] } {
  if (days <= 62) {
    return {
      unit: "day",
      buckets: Array.from({ length: days }, (_, i) => {
        const p = wibParts(new Date(start.getTime() + i * DAY));
        return dayKey(p.y, p.m, p.d);
      }),
    };
  }
  const a = wibParts(start);
  const b = wibParts(end);
  const months = (b.y - a.y) * 12 + (b.m - a.m) + 1;
  if (months <= 36) {
    return {
      unit: "month",
      buckets: Array.from({ length: months }, (_, i) => {
        const date = new Date(Date.UTC(a.y, a.m + i, 1));
        return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
      }),
    };
  }
  return { unit: "year", buckets: Array.from({ length: b.y - a.y + 1 }, (_, i) => String(a.y + i)) };
}

function finish(input: {
  scope: DashboardScope;
  key: string;
  from: Date;
  until: Date;
  prevFrom: Date;
  prevKey: string;
  nextKey: string | null;
  unit: BucketUnit;
  buckets: string[];
  now: Date;
}): DashboardPeriod {
  const { from, until, prevFrom, now } = input;
  const isCurrent = from <= now && now < until;
  // A running period is compared with the same stretch of the one before ("so far" vs "so far").
  const prevUntil = isCurrent ? new Date(prevFrom.getTime() + (now.getTime() - from.getTime())) : from;
  return {
    scope: input.scope,
    key: input.key,
    from,
    until,
    previous: { from: prevFrom, until: prevUntil },
    prevKey: input.prevKey,
    nextKey: input.nextKey,
    isCurrent,
    unit: input.unit,
    buckets: input.buckets,
  };
}

/** Bucket keys from the first month (YYYY-MM) to now, for "all time". Per year after 36 months. */
export function allTimeBuckets(firstMonth: string | null, now: Date): { unit: BucketUnit; buckets: string[] } {
  const today = wibParts(now);
  const match = firstMonth ? /^(\d{4})-(\d{2})$/.exec(firstMonth) : null;
  const startY = match ? Number(match[1]) : today.y;
  const startM = match ? Number(match[2]) - 1 : today.m;
  const months = (today.y - startY) * 12 + (today.m - startM) + 1;
  if (months > 36) {
    return { unit: "year", buckets: Array.from({ length: today.y - startY + 1 }, (_, i) => String(startY + i)) };
  }
  return {
    unit: "month",
    buckets: Array.from({ length: Math.max(1, months) }, (_, i) => {
      const date = new Date(Date.UTC(startY, startM + i, 1));
      return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
    }),
  };
}

/** Relative change in %, or null when there is nothing to compare with. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}
