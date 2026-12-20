/** How long one try of a delivery took, step by step (timed by the phone; pure, tested). */

/**
 * account = check / switch the Roblox account, profile = open the buyer's profile and "Send Robux",
 * amount = type the amount, confirm = Next + read the confirm screen, send = server's ok, Send and
 * Roblox's answer.
 */
export const RUN_STEPS = ["account", "profile", "amount", "confirm", "send"] as const;
export type RunStep = (typeof RUN_STEPS)[number];
/** Seconds per step; a step it didn't reach is missing. */
export type RunTimings = Partial<Record<RunStep, number>>;

export interface DeliveryRun {
  /** When the result came in. */
  at: string;
  sender: string | null;
  amount: number;
  outcome: string;
  /** Seconds from taking the job to its result, including closing the sheet and uploading the screenshot. */
  total: number;
  steps: RunTimings;
}

export const MAX_RUNS = 20;

/** The phone's numbers, only the known steps (older agent versions send none). */
export function parseTimings(value: unknown): RunTimings {
  if (typeof value !== "object" || value === null) return {};
  const steps: RunTimings = {};
  for (const step of RUN_STEPS) {
    const seconds = (value as Record<string, unknown>)[step];
    if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 && seconds <= 3600) {
      steps[step] = Math.round(seconds * 10) / 10;
    }
  }
  return steps;
}

/** What the steps don't explain: closing the sheet and uploading the proof. Null without step times. */
export function restSeconds(run: Pick<DeliveryRun, "total" | "steps">): number | null {
  const known = Object.values(run.steps);
  if (known.length === 0) return null;
  return Math.max(0, Math.round(run.total - known.reduce((sum, seconds) => sum + seconds, 0)));
}

/** 154 → "2 mnt 34 dtk" */
export function formatSeconds(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  if (minutes === 0) return `${whole} dtk`;
  return whole % 60 ? `${minutes} mnt ${whole % 60} dtk` : `${minutes} mnt`;
}
