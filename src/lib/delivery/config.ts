import { robuxConfig } from "@/data/robux";

/**
 * Automatic delivery switches (one JSON row in `settings`, key DELIVERY_CONFIG_KEY). Edited in
 * /admin/delivery ("Auto-kirim"); until saved the defaults below apply: off, and dry run on.
 */
export interface DeliveryConfig {
  /** Queue Send Username orders by themselves when an admin marks them paid. */
  enabled: boolean;
  /** Agents stop before the final Send and only report a screenshot (testing). */
  dryRun: boolean;
  /** Biggest order (Robux) that is queued by itself; bigger ones need an admin's "Kirim otomatis". */
  maxAmount: number;
  /** Seconds an agent waits between two sends (looks less like a bot, avoids Roblox rate limits). */
  gapSeconds: number;
}

export const DELIVERY_CONFIG_KEY = "delivery.config";

export const defaultDeliveryConfig: DeliveryConfig = {
  enabled: false,
  dryRun: true,
  maxAmount: 1000,
  gapSeconds: 5,
};

export const DELIVERY_LIMITS = {
  maxAmountMin: robuxConfig.minAmount,
  maxAmountMax: robuxConfig.maxAmount,
  gapSecondsMax: 120,
} as const;

const int = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fallback;

/** Stored value → config. Anything missing or wrong falls back to the default for that field. */
export function parseDeliveryConfig(value: unknown): DeliveryConfig {
  const raw = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const d = defaultDeliveryConfig;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : d.enabled,
    dryRun: typeof raw.dryRun === "boolean" ? raw.dryRun : d.dryRun,
    maxAmount: int(raw.maxAmount, DELIVERY_LIMITS.maxAmountMin, DELIVERY_LIMITS.maxAmountMax, d.maxAmount),
    gapSeconds: int(raw.gapSeconds, 0, DELIVERY_LIMITS.gapSecondsMax, d.gapSeconds),
  };
}
