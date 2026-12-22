import { Check } from "lucide-react";

import { adminCopy } from "@/app/admin/copy";
import { HERO_DESIGNS, type HeroDesign } from "@/lib/site-content";
import { cn } from "@/lib/utils";

const t = adminCopy.content.hero;

/** Choose the home hero: one button per design with a tiny sketch (visual editor and form). */
export function HeroDesignPicker({
  value,
  disabled,
  onChange,
  className,
}: {
  value: HeroDesign;
  disabled?: boolean;
  onChange: (value: HeroDesign) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={t.title} className={cn("grid grid-cols-2 gap-2", className)}>
      {HERO_DESIGNS.map((design) => {
        const active = value === design;
        return (
          <button
            key={design}
            type="button"
            aria-pressed={active}
            disabled={disabled}
            onClick={() => onChange(design)}
            className={cn(
              "min-w-0 rounded-2xl border-2 p-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none disabled:cursor-not-allowed",
              active ? "border-brand-500 bg-brand-50" : "border-brand-100 enabled:hover:border-brand-300",
            )}
          >
            <Sketch design={design} />
            <span className="mt-2 flex items-center justify-between gap-1 px-1 text-xs font-semibold text-ink-900">
              {t.designs[design]}
              {active ? <Check className="size-4 shrink-0 text-brand-700" aria-hidden="true" /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Sketch({ design }: { design: HeroDesign }) {
  return (
    <svg viewBox="0 0 120 68" aria-hidden="true" className="w-full rounded-lg border border-brand-100 bg-white">
      {design === "pendulum" ? (
        <>
          <path d="M66 0 88 42" strokeWidth="1.5" className="stroke-ink-700" />
          <rect x="78" y="41" width="24" height="14" rx="4" transform="rotate(-18 90 48)" className="fill-brand-400" />
          <rect x="16" y="22" width="52" height="9" rx="3" className="fill-ink-900" />
          <rect x="16" y="33" width="52" height="3" className="fill-blush-300" />
          <rect x="30" y="58" width="60" height="4" rx="2" className="fill-ink-300" />
        </>
      ) : (
        <>
          <rect x="8" y="18" width="24" height="32" rx="4" transform="rotate(-9 20 34)" className="fill-brand-400" />
          <rect x="88" y="20" width="24" height="32" rx="4" transform="rotate(8 100 36)" className="fill-brand-300" />
          <rect x="38" y="22" width="44" height="7" rx="3" className="fill-ink-900" />
          <rect x="42" y="32" width="36" height="7" rx="3" className="fill-brand-500" />
          <rect x="42" y="46" width="36" height="3" rx="1.5" className="fill-ink-300" />
        </>
      )}
    </svg>
  );
}
