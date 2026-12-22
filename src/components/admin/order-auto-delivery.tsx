"use client";

import { Ban, Bot, Check, Image as ImageIcon, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { adminCopy } from "@/app/admin/copy";
import {
  JobDialog,
  jobProgress,
  jobWaitReason,
  JobStatus,
  smallButton,
  useRun,
  type JobChoice,
} from "@/components/admin/auto-delivery";
import { formatAdminDate } from "@/components/admin/status-badge";
import { SubmitError } from "@/components/checkout/submit-error";
import { Button } from "@/components/ui/button";
import { formatNumber, interpolate } from "@/i18n/format";
import { formatSeconds, restSeconds, RUN_STEPS, type DeliveryRun } from "@/lib/delivery/timings";
import { cn } from "@/lib/utils";
import type { AdminDeliveryJob, AdminDeliveryPart } from "@/server/admin/delivery";
import { queueOrderAction } from "@/server/admin/delivery-actions";

const t = adminCopy.autoDelivery;

/**
 * Order page, Send Username orders: what the delivery bot does with this order, and the buttons for
 * it — "Kirim otomatis" (also for pre-orders and amounts above the maximum), and for a job that
 * needs a person: retry, mark sent, cancel.
 */
export function OrderAutoDelivery({
  orderId,
  job,
  orderPaid,
  hasRobloxId,
  enabled,
}: {
  orderId: string;
  job: (AdminDeliveryJob & { parts: AdminDeliveryPart[]; runs: DeliveryRun[] }) | null;
  /** The order is "paid" (waiting to be sent): the only status the bot takes. */
  orderPaid: boolean;
  hasRobloxId: boolean;
  /** Auto-send switch. */
  enabled: boolean;
}) {
  const { busy, error, run } = useRun();
  const [choice, setChoice] = useState<JobChoice | null>(null);
  const canQueue = orderPaid && hasRobloxId && (!job || job.status === "cancelled");
  const problem = job?.status === "failed" || job?.status === "needs_check";
  const reason = job?.errorCode ? (t.jobs.codes[job.errorCode] ?? job.errorCode) : null;

  const note = !job
    ? !hasRobloxId
      ? t.order.noRobloxId
      : !orderPaid
        ? t.order.notPaid
        : t.order.none
    : job.status === "queued"
      ? (jobWaitReason(job) ?? t.order.waiting)
      : job.status === "claimed" || job.status === "sending"
        ? t.order.working
        : job.status === "sent"
          ? t.order.sent
          : null;

  return (
    <div className="grid gap-3">
      {job ? (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <JobStatus status={job.status} />
            <span className="text-xs text-ink-500">{formatAdminDate(job.finishedAt ?? job.queuedAt)}</span>
          </p>
          <p className="mt-1.5 text-xs break-words text-ink-500">
            {[
              job.senderUsername ? interpolate(t.jobs.from, { name: job.senderUsername }) : null,
              job.agentName ? interpolate(t.jobs.via, { name: job.agentName }) : null,
              job.attempts > 1 ? interpolate(t.jobs.attempts, { n: job.attempts }) : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {problem && (reason || job.errorMessage) ? (
            <p className="mt-1 text-sm break-words text-ink-700">
              {reason ? <span className="font-semibold">{reason}</span> : null}
              {reason && job.errorMessage ? " — " : null}
              {job.errorMessage}
            </p>
          ) : null}
          {problem && job.reachedSend ? (
            <p className="mt-2 rounded-xl bg-blush-50 px-3 py-2 text-sm text-blush-900">{t.jobs.reachedSend}</p>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="text-sm text-ink-700">{note}</p> : null}
      {job && (job.parts.length > 1 || jobProgress(job)) ? (
        <div className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-ink-700">
          <p className="font-semibold text-ink-900">{jobProgress(job) ?? t.order.split}</p>
          <ul className="mt-1 grid gap-1">
            {job.parts.map((part) => (
              <li key={part.id} className="break-words">
                <span className="font-semibold tabular-nums">{formatNumber(part.amount, "id")} Robux</span>{" "}
                {[
                  part.senderUsername ? interpolate(t.jobs.from, { name: part.senderUsername }) : null,
                  formatAdminDate(part.sentAt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {job && job.runs.length > 0 ? <RunLog job={job} /> : null}

      {canQueue ? (
        <div>
          <Button
            variant="soft"
            className="w-full"
            disabled={busy || !enabled}
            onClick={() => run(() => queueOrderAction(orderId))}
          >
            <Bot className="size-4" aria-hidden="true" />
            {job ? t.order.queueAgain : t.order.queue}
          </Button>
          <p className="mt-1.5 text-xs text-ink-500">{enabled ? t.order.queueHint : t.order.off}</p>
        </div>
      ) : null}

      {job && (problem || job.status === "queued") ? (
        <div className="-mx-2 flex flex-wrap gap-1">
          {problem && job.hasShot ? (
            <a href={`/admin/delivery-shots/${job.id}`} target="_blank" rel="noopener" className={smallButton}>
              <ImageIcon className="size-4" aria-hidden="true" />
              {t.jobs.shot}
            </a>
          ) : null}
          {problem ? (
            <button type="button" className={smallButton} onClick={() => setChoice({ job, kind: "retry" })}>
              <RotateCcw className="size-4" aria-hidden="true" />
              {t.jobs.retry}
            </button>
          ) : null}
          {job.status === "needs_check" ? (
            <button type="button" className={smallButton} onClick={() => setChoice({ job, kind: "sent" })}>
              <Check className="size-4" aria-hidden="true" />
              {t.jobs.markSent}
            </button>
          ) : null}
          <button
            type="button"
            className={cn(smallButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-800")}
            onClick={() => setChoice({ job, kind: "cancel" })}
          >
            <Ban className="size-4" aria-hidden="true" />
            {job.status === "queued" ? t.order.cancelQueued : t.jobs.cancel}
          </button>
        </div>
      ) : null}

      <SubmitError message={error ? t.errors[error] : null} />
      <Link
        href="/admin/delivery"
        className="text-sm font-semibold text-ink-700 underline decoration-brand-300 decoration-2 underline-offset-4 hover:decoration-brand-500"
      >
        {t.order.manage}
      </Link>
      {choice ? (
        <JobDialog key={`${choice.job.id}-${choice.kind}`} choice={choice} onClose={() => setChoice(null)} />
      ) : null}
    </div>
  );
}

/** How long every try took and where the time went. */
function RunLog({
  job,
}: {
  job: { status: string; queuedAt: string; finishedAt: string | null; runs: DeliveryRun[] };
}) {
  const whole =
    job.status === "sent" && job.finishedAt
      ? (new Date(job.finishedAt).getTime() - new Date(job.queuedAt).getTime()) / 1000
      : null;
  return (
    <div className="rounded-xl bg-brand-50 px-3 py-2 text-sm text-ink-700">
      <p className="font-semibold text-ink-900">{t.timing.title}</p>
      <ul className="mt-1 grid gap-2">
        {job.runs.map((run) => {
          const rest = restSeconds(run);
          return (
            <li key={run.at} className="break-words">
              <span className="font-semibold tabular-nums">{formatSeconds(run.total)}</span>{" "}
              {[
                `${formatNumber(run.amount, "id")} Robux`,
                run.sender ? interpolate(t.jobs.from, { name: run.sender }) : null,
                run.outcome === "sent" ? null : (t.timing.outcomes[run.outcome] ?? run.outcome),
              ]
                .filter(Boolean)
                .join(" · ")}
              {rest === null ? null : (
                <span className="mt-0.5 block text-xs text-ink-500 tabular-nums">
                  {[
                    ...RUN_STEPS.flatMap((step) =>
                      run.steps[step] === undefined
                        ? []
                        : [`${t.timing.steps[step]} ${formatSeconds(run.steps[step])}`],
                    ),
                    `${t.timing.rest} ${formatSeconds(rest)}`,
                  ].join(" · ")}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {whole === null ? null : (
        <p className="mt-2 text-xs text-ink-500">{interpolate(t.timing.whole, { time: formatSeconds(whole) })}</p>
      )}
    </div>
  );
}
