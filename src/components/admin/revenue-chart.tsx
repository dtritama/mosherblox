import { adminCopy } from "@/app/admin/copy";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import { cn } from "@/lib/utils";

const t = adminCopy.dashboard.chart;

export interface ChartBar {
  key: string;
  /** Under the axis (may be empty to skip a label). */
  short: string;
  /** In the tooltip and the table. */
  long: string;
  revenue: number;
  orders: number;
}

const compact = new Intl.NumberFormat("id-ID", { notation: "compact", maximumFractionDigits: 1 });

/** A round number at or above `value` (1–6, 8 × 10^n; halves stay round), so grid labels read cleanly. */
function niceMax(value: number) {
  if (value <= 0) return 100_000;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 3, 4, 5, 6, 8, 10].find((s) => s * power >= value) ?? 10;
  return step * power;
}

/** Which axis labels to show so they never collide (every label up to 12 bars). */
function labelEvery(count: number) {
  if (count <= 12) return 1;
  if (count <= 24) return 3;
  if (count <= 31) return 5;
  return 10;
}

/**
 * Revenue per bucket as thin bars. Server-rendered: the tooltip is CSS (hover / keyboard focus),
 * and a table with the same numbers sits under it for screen readers and exact values.
 */
export function RevenueChart({ bars, unit }: { bars: ChartBar[]; unit: string }) {
  const top = niceMax(Math.max(0, ...bars.map((bar) => bar.revenue)));
  const empty = bars.every((bar) => bar.revenue === 0);
  const every = labelEvery(bars.length);
  const grid = [1, 0.5, 0];

  return (
    <figure className="rounded-[1.75rem] border border-brand-100 bg-white p-4 sm:p-6">
      <figcaption className="text-sm font-semibold text-ink-900">{interpolate(t.title, { unit })}</figcaption>

      <div className="relative mt-5 h-56 sm:h-64">
        {/* Grid + y labels (recessive). */}
        <div aria-hidden="true" className="absolute inset-0">
          {grid.map((share) => (
            <div
              key={share}
              className="absolute inset-x-0 flex items-center gap-2"
              style={{ bottom: `${share * 100}%`, transform: "translateY(50%)" }}
            >
              <span className="w-12 shrink-0 text-right text-[11px] text-ink-500 tabular-nums">
                {share === 0 ? "0" : compact.format(top * share)}
              </span>
              <span className={cn("h-px flex-1", share === 0 ? "bg-ink-300/60" : "bg-brand-100")} />
            </div>
          ))}
        </div>

        <ol className="absolute inset-y-0 right-0 left-14 flex items-end gap-0.5">
          {bars.map((bar, index) => {
            const height = (bar.revenue / top) * 100;
            const edge = index < bars.length * 0.2 ? "left" : index >= bars.length * 0.8 ? "right" : "center";
            return (
              <li
                key={bar.key}
                tabIndex={empty ? undefined : 0}
                aria-label={`${bar.long}: ${formatIDR(bar.revenue)}, ${interpolate(t.orders, { n: bar.orders })}`}
                className="group relative flex h-full min-w-0 flex-1 items-end rounded-t-md outline-none hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <span
                  className="mx-auto block w-full max-w-12 origin-bottom rounded-t-[4px] bg-brand-600 transition-colors group-hover:bg-brand-500 group-focus-visible:bg-brand-500 motion-safe:animate-dash-grow-y"
                  style={{
                    height: bar.revenue > 0 ? `max(${height}%, 3px)` : 0,
                    // Left to right, the whole row within ~0.6 s whatever the number of bars.
                    animationDelay: `${200 + Math.round((index / Math.max(1, bars.length - 1)) * 600)}ms`,
                  }}
                />
                {empty ? null : (
                  <span
                    role="presentation"
                    style={{ bottom: `calc(${Math.min(height, 100)}% + 8px)` }}
                    className={cn(
                      "pointer-events-none absolute z-10 w-max rounded-xl bg-ink-900 px-3 py-2 text-xs text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100",
                      edge === "left" && "left-0",
                      edge === "right" && "right-0",
                      edge === "center" && "left-1/2 -translate-x-1/2",
                    )}
                  >
                    <span className="block text-white/70">{bar.long}</span>
                    <span className="block font-bold tabular-nums">{formatIDR(bar.revenue)}</span>
                    <span className="block text-white/70">{interpolate(t.orders, { n: bar.orders })}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ol>

        {empty ? (
          <p className="absolute inset-x-0 top-1/2 left-14 -translate-y-1/2 text-center text-sm text-ink-500">
            {t.empty}
          </p>
        ) : null}
      </div>

      {/* X axis */}
      <div aria-hidden="true" className="mt-2 ml-14 flex gap-0.5">
        {bars.map((bar, index) => (
          <span key={bar.key} className="min-w-0 flex-1 text-center text-[11px] whitespace-nowrap text-ink-500">
            {index % every === 0 ? bar.short : ""}
          </span>
        ))}
      </div>

      <details className="mt-4 text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-xl font-semibold text-ink-700 hover:text-ink-900">
          {t.table}
        </summary>
        <div className="mt-2 max-h-80 overflow-auto rounded-2xl border border-brand-100">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-brand-50 text-xs text-ink-500">
              <tr>
                <th scope="col" className="px-4 py-2 font-semibold">
                  {t.time}
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  {adminCopy.dashboard.stats.orders}
                </th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">
                  {adminCopy.dashboard.revenue}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-brand-100">
              {bars.map((bar) => (
                <tr key={bar.key}>
                  <td className="px-4 py-2 text-ink-700">{bar.long}</td>
                  <td className="px-4 py-2 text-right text-ink-700 tabular-nums">{formatNumber(bar.orders, "id")}</td>
                  <td className="px-4 py-2 text-right font-semibold text-ink-900 tabular-nums">
                    {formatIDR(bar.revenue)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
