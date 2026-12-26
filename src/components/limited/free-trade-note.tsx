import { ExternalLink } from "lucide-react";
import type { CSSProperties } from "react";

import { EditableText } from "@/components/content-edit/edit-mode";
import { ROBLOX_TRADES_URL } from "@/lib/limited-catalog";

/** Two round bites where the stub tears off, so the page shows through them. */
const notch = (y: string) => `radial-gradient(circle 0.625rem at 7rem ${y}, transparent 97%, #000)`;
const ticketShape: CSSProperties = {
  maskImage: `${notch("0")}, ${notch("100%")}`,
  maskComposite: "intersect",
};

/** Reminder next to the page title, as a ticket: no Roblox Plus needed while a free trade is left this month. */
export function FreeTradeNote({ newTab }: { newTab: string }) {
  return (
    <aside className="drop-shadow-xl drop-shadow-brand-900/10">
      <div
        style={ticketShape}
        className="grid grid-cols-[7rem_minmax(0,1fr)] overflow-hidden rounded-3xl bg-white dark:bg-brand-50"
      >
        <p className="flex flex-col items-center justify-center bg-brand-400 px-3 py-5 text-center text-coal">
          <span className="text-5xl leading-none font-bold tracking-tight">
            <EditableText path="limited.freeTrade.count" />
          </span>
          <span className="mt-2 text-xs leading-snug font-semibold text-balance">
            <EditableText path="limited.freeTrade.unit" />
          </span>
        </p>
        <div className="border-l-2 border-dashed border-brand-300 p-4 sm:p-5">
          <p className="font-bold text-balance text-ink-900 sm:text-lg sm:leading-snug">
            <EditableText path="limited.freeTrade.title" />
          </p>
          <p className="mt-1.5 text-sm text-pretty text-ink-700">
            <EditableText path="limited.freeTrade.text" />
          </p>
          <a
            href={ROBLOX_TRADES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3.5 inline-flex min-h-11 items-center gap-2 rounded-xl border-2 border-brand-300 px-3.5 text-sm font-semibold text-ink-900 transition-colors hover:border-brand-400 hover:bg-brand-100"
          >
            <EditableText path="limited.freeTrade.action" />
            <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="sr-only">{newTab}</span>
          </a>
        </div>
      </div>
    </aside>
  );
}
