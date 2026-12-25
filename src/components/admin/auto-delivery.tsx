"use client";

import {
  Ban,
  Check,
  ChevronDown,
  CircleCheck,
  Copy,
  FolderPlus,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Timer,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";

import { adminCopy } from "@/app/admin/copy";
import { formatAdminDate } from "@/components/admin/status-badge";
import { SubmitError } from "@/components/checkout/submit-error";
import { Button } from "@/components/ui/button";
import { interpolate } from "@/i18n/format";
import { DELIVERY_LIMITS } from "@/lib/delivery/config";
import { SENDER_DEFAULT_LIMITS, SENDER_GROUP_MAX } from "@/lib/delivery/senders";
import { cn } from "@/lib/utils";
import type {
  AdminAgent,
  AdminDeliveryJob,
  AdminSender,
  AdminSenderGroup,
  DeliveryOverview,
} from "@/server/admin/delivery";
import {
  cancelDeliveryAction,
  checkSenderAction,
  clearSenderLimitAction,
  createAgentAction,
  deleteAgentAction,
  deleteSenderAction,
  deleteSenderGroupAction,
  markDeliverySentAction,
  newAgentTokenAction,
  retryDeliveryAction,
  saveDeliveryConfigAction,
  saveSenderAction,
  saveSenderGroupAction,
  setAgentPausedAction,
  setSenderEnabledAction,
  setSenderGroupEnabledAction,
  type DeliveryActionState,
} from "@/server/admin/delivery-actions";

const t = adminCopy.autoDelivery;
const card = "rounded-[1.75rem] border border-brand-100 bg-white";
const dialogClass =
  "m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg translate-y-0 rounded-[1.75rem] bg-white p-0 text-ink-900 opacity-100 shadow-2xl transition-[opacity,translate] duration-200 backdrop:bg-coal/50 backdrop:backdrop-blur-sm dark:border dark:border-brand-100 dark:backdrop:bg-black/60 starting:open:translate-y-3 starting:open:opacity-0";
const control =
  "h-12 w-full min-w-0 rounded-xl border-2 border-brand-100 bg-white px-4 text-base text-ink-900 outline-none placeholder:text-ink-300 hover:border-brand-300 focus:border-brand-500 sm:text-sm";
export const smallButton =
  "inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold text-ink-700 transition-colors enabled:hover:bg-brand-50 enabled:hover:text-ink-900 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none";

const robux = (n: number) => n.toLocaleString("id-ID");
const failed = (): DeliveryActionState => ({ error: "unavailable" });

/** Runs an action, shows its error, refreshes the page data. */
export function useRun() {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [error, setError] = useState<DeliveryActionState["error"] | null>(null);
  const run = (action: () => Promise<DeliveryActionState>, then?: (result: DeliveryActionState) => void) =>
    start(async () => {
      const result = await action().catch(failed);
      setError(result.error ?? null);
      then?.(result);
      router.refresh();
    });
  return { busy, error, setError, run };
}

/** /admin/delivery: switches, queue, phones, sender accounts and jobs that need a person. */
export function AutoDelivery({ data, owner }: { data: DeliveryOverview; owner: boolean }) {
  return (
    <div className="mt-6 grid gap-5">
      {owner && !data.vaultReady ? (
        <p className="rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">{t.noKey}</p>
      ) : null}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <ConfigCard config={data.config} owner={owner} />
        <QueueCard data={data} />
      </div>
      <ProblemJobs jobs={data.problems} />
      <Senders senders={data.senders} groups={data.senderGroups} agents={data.agents} owner={owner} />
      <Agents agents={data.agents} owner={owner} />
      <RecentJobs jobs={data.recent} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Switches + queue
// ---------------------------------------------------------------------------------------------

function ConfigCard({ config, owner }: { config: DeliveryOverview["config"]; owner: boolean }) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [draft, setDraft] = useState(config);
  const [saved, setSaved] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(config);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    run(
      () => saveDeliveryConfigAction(draft),
      (result) => setSaved(Boolean(result.ok)),
    );
  };

  return (
    <section aria-labelledby={`${id}-title`} className={cn(card, "p-4 sm:p-5")}>
      <h2 id={`${id}-title`} className="text-lg font-bold text-ink-900">
        {t.config.title}
      </h2>
      <form onSubmit={submit} className="mt-3 grid gap-3">
        <Switch
          label={t.config.enabled}
          hint={t.config.enabledHint}
          on={draft.enabled}
          disabled={!owner || busy}
          onChange={(enabled) => (setSaved(false), setDraft({ ...draft, enabled }))}
        />
        <Switch
          label={t.config.dryRun}
          hint={t.config.dryRunHint}
          on={draft.dryRun}
          disabled={!owner || busy}
          onChange={(dryRun) => (setSaved(false), setDraft({ ...draft, dryRun }))}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField
            id={`${id}-max`}
            label={t.config.maxAmount}
            hint={t.config.maxAmountHint}
            value={draft.maxAmount}
            min={DELIVERY_LIMITS.maxAmountMin}
            max={DELIVERY_LIMITS.maxAmountMax}
            disabled={!owner || busy}
            onChange={(maxAmount) => (setSaved(false), setDraft({ ...draft, maxAmount }))}
          />
          <NumberField
            id={`${id}-gap`}
            label={t.config.gapSeconds}
            hint={t.config.gapSecondsHint}
            value={draft.gapSeconds}
            min={0}
            max={DELIVERY_LIMITS.gapSecondsMax}
            disabled={!owner || busy}
            onChange={(gapSeconds) => (setSaved(false), setDraft({ ...draft, gapSeconds }))}
          />
        </div>
        <SubmitError message={error ? t.errors[error] : null} />
        {owner ? (
          <div className="flex items-center gap-3">
            <Button type="submit" disabled={busy || !changed}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t.config.save}
            </Button>
            {saved && !changed ? (
              <span role="status" className="inline-flex items-center gap-1 text-sm text-brand-700">
                <Check className="size-4" aria-hidden="true" />
                {t.config.saved}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
    </section>
  );
}

function QueueCard({ data }: { data: DeliveryOverview }) {
  const id = useId();
  const { queue } = data;
  const balance = data.senders
    .filter((sender) => !sender.block)
    .reduce((total, sender) => total + (sender.balance ?? 0), 0);
  const perHour = queue.robuxLast3h / 3;
  const hours = perHour > 0 ? Math.floor((balance / perHour) * 10) / 10 : null;

  return (
    <section aria-labelledby={`${id}-title`} className={cn(card, "p-4 sm:p-5")}>
      <h2 id={`${id}-title`} className="text-lg font-bold text-ink-900">
        {t.queue.title}
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat
          label={t.queue.waiting}
          value={queue.waiting}
          note={
            queue.oldestWaitingAt
              ? interpolate(t.queue.oldest, { time: formatAdminDate(queue.oldestWaitingAt) })
              : undefined
          }
        />
        <Stat label={t.queue.working} value={queue.working} />
        <Stat label={t.queue.needsAdmin} value={queue.needsAdmin} alert={queue.needsAdmin > 0} />
        <Stat
          label={t.queue.sentToday}
          value={queue.sentToday}
          note={interpolate(t.queue.robuxToday, { n: robux(queue.robuxToday) })}
        />
      </dl>
      {data.senders.length > 0 ? (
        <p className="mt-4 rounded-xl bg-brand-50 px-4 py-3 text-sm text-ink-700">
          <span className="font-semibold text-ink-900">{t.queue.balance}: </span>
          <span className="tabular-nums">{robux(balance)} Robux</span>
          {hours !== null ? (
            <span className="text-ink-500">
              {" "}
              · {interpolate(t.queue.lasts, { hours: hours.toLocaleString("id-ID") })}
            </span>
          ) : null}
        </p>
      ) : null}
      {data.tooBig.length > 0 ? (
        <div className="mt-3 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">
          <p>{interpolate(t.queue.tooBig, { n: data.tooBig.length, can: robux(data.tooBig[0].onlyCanSend ?? 0) })}</p>
          <ul className="mt-1 flex flex-wrap gap-x-4">
            {data.tooBig.map((job) => (
              <li key={job.id}>
                <Link
                  href={`/admin/orders/${job.orderId}`}
                  className="inline-flex min-h-11 items-center gap-1.5 underline-offset-4 hover:underline"
                >
                  <span className="font-mono font-semibold">{job.orderId}</span>
                  <span className="tabular-nums">{robux(job.amount - job.sentAmount)} Robux</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function Stat({ label, value, note, alert }: { label: string; value: number; note?: string; alert?: boolean }) {
  return (
    <div className={cn("min-w-0 rounded-2xl p-3", alert ? "bg-blush-50" : "bg-brand-50")}>
      <dt className="text-xs font-semibold text-ink-500">{label}</dt>
      <dd className={cn("text-2xl font-bold tabular-nums", alert ? "text-blush-800" : "text-ink-900")}>{value}</dd>
      {note ? <dd className="text-xs break-words text-ink-500">{note}</dd> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------------------------

export type JobChoice = { job: AdminDeliveryJob; kind: "retry" | "sent" | "cancel" };

function ProblemJobs({ jobs }: { jobs: AdminDeliveryJob[] }) {
  const id = useId();
  const [choice, setChoice] = useState<JobChoice | null>(null);

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="p-4 text-lg font-bold text-ink-900 sm:p-5">
        {t.jobs.title}
        {jobs.length ? <span className="ml-2 text-ink-500 tabular-nums">({jobs.length})</span> : null}
      </h2>
      {jobs.length === 0 ? (
        <p className="flex items-center justify-center gap-2 border-t border-brand-100 px-6 py-8 text-center text-sm text-ink-500">
          <CircleCheck className="size-4 text-brand-600" aria-hidden="true" />
          {t.jobs.empty}
        </p>
      ) : (
        <ul className="divide-y divide-brand-100 border-t border-brand-100">
          {jobs.map((job) => (
            <li key={job.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 p-4 sm:px-5">
              <JobSummary job={job} />
              <div className="flex flex-wrap gap-1 max-sm:w-full">
                {job.hasShot ? (
                  <a href={`/admin/delivery-shots/${job.id}`} target="_blank" rel="noopener" className={smallButton}>
                    <ImageIcon className="size-4" aria-hidden="true" />
                    {t.jobs.shot}
                  </a>
                ) : null}
                <button type="button" className={smallButton} onClick={() => setChoice({ job, kind: "retry" })}>
                  <RotateCcw className="size-4" aria-hidden="true" />
                  {t.jobs.retry}
                </button>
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
                  {t.jobs.cancel}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {choice ? (
        <JobDialog key={`${choice.job.id}-${choice.kind}`} choice={choice} onClose={() => setChoice(null)} />
      ) : null}
    </section>
  );
}

function JobSummary({ job }: { job: AdminDeliveryJob }) {
  const reason = job.errorCode ? (t.jobs.codes[job.errorCode] ?? job.errorCode) : null;
  return (
    <div className="min-w-0 flex-1 basis-72">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link
          href={`/admin/orders/${job.orderId}`}
          className="font-mono font-semibold text-ink-900 underline-offset-4 hover:underline"
        >
          {job.orderId}
        </Link>
        <JobStatus status={job.status} />
        <span className="font-semibold text-ink-900 tabular-nums">{robux(job.amount)} Robux</span>
        <span className="text-sm text-ink-500">{interpolate(t.jobs.to, { name: job.account })}</span>
      </p>
      <p className="mt-1 text-xs break-words text-ink-500">
        {[
          formatAdminDate(job.finishedAt ?? job.queuedAt),
          job.senderUsername ? interpolate(t.jobs.from, { name: job.senderUsername }) : null,
          job.agentName ? interpolate(t.jobs.via, { name: job.agentName }) : null,
          job.attempts > 1 ? interpolate(t.jobs.attempts, { n: job.attempts }) : null,
          jobProgress(job),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {reason || job.errorMessage ? (
        <p className="mt-1 text-sm break-words text-ink-700">
          {reason ? <span className="font-semibold">{reason}</span> : null}
          {reason && job.errorMessage ? " — " : null}
          {job.errorMessage}
        </p>
      ) : null}
      {job.onlyCanSend !== null ? <p className="mt-1 text-sm text-ink-700">{jobWaitReason(job)}</p> : null}
    </div>
  );
}

/** Why a big order waits: more Robux than all sender accounts can send now. */
export const jobWaitReason = (job: AdminDeliveryJob) =>
  job.onlyCanSend === null
    ? null
    : interpolate(t.jobs.tooBig, { need: robux(job.amount - job.sentAmount), can: robux(job.onlyCanSend) });

/** "100 dari 200 Robux sudah terkirim" while an order is shared by several accounts. */
export const jobProgress = (job: AdminDeliveryJob) =>
  job.sentAmount > 0 && job.sentAmount < job.amount
    ? interpolate(t.jobs.progress, { sent: robux(job.sentAmount), total: robux(job.amount) })
    : null;

/** "Tandai terkirim" while the bot was sending only a part: what is left goes back to the bot. */
function restAfterPart(job: AdminDeliveryJob) {
  if (!job.reachedSend || job.partAmount === null) return 0;
  return job.amount - job.sentAmount - job.partAmount;
}

export function JobStatus({ status }: { status: AdminDeliveryJob["status"] }) {
  const tone =
    status === "sent"
      ? "bg-brand-100 text-brand-800"
      : status === "failed" || status === "needs_check"
        ? "bg-blush-100 text-blush-800"
        : status === "cancelled"
          ? "bg-ink-100 text-ink-600"
          : "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200";
  return <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", tone)}>{t.jobs.statuses[status]}</span>;
}

export function JobDialog({ choice, onClose }: { choice: JobChoice; onClose: () => void }) {
  const { job, kind } = choice;
  const { busy, error, run } = useRun();
  const [checked, setChecked] = useState(false);
  const needsCheck = kind === "retry" && job.reachedSend;
  const title =
    kind === "retry" ? t.jobs.confirmRetryTitle : kind === "sent" ? t.jobs.confirmSentTitle : t.jobs.confirmCancelTitle;

  return (
    <ModalShell title={interpolate(title, { id: job.orderId })} busy={busy} onClose={onClose}>
      {(close) => (
        <>
          {kind === "sent" ? (
            <p className="mt-2 text-sm text-ink-700">
              {restAfterPart(job) > 0
                ? interpolate(t.jobs.confirmSentPart, {
                    part: robux(job.partAmount ?? 0),
                    rest: robux(restAfterPart(job)),
                  })
                : t.jobs.confirmSent}
            </p>
          ) : null}
          {kind === "cancel" ? <p className="mt-2 text-sm text-ink-700">{t.jobs.confirmCancel}</p> : null}
          {needsCheck ? (
            <>
              <p className="mt-3 rounded-xl bg-blush-50 px-4 py-3 text-sm text-blush-900">{t.jobs.reachedSend}</p>
              <label className="mt-3 flex min-h-11 cursor-pointer items-start gap-3 text-sm text-ink-900">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => setChecked(event.target.checked)}
                  className="mt-0.5 size-5 shrink-0 accent-brand-500"
                />
                {t.jobs.confirmChecked}
              </label>
            </>
          ) : null}
          <SubmitError message={error ? t.errors[error] : null} className="mt-4" />
          <DialogButtons
            busy={busy}
            disabled={needsCheck && !checked}
            confirm={t.jobs.confirm}
            cancel={t.jobs.back}
            onCancel={close}
            onConfirm={() =>
              run(
                () =>
                  kind === "retry"
                    ? retryDeliveryAction(job.id, checked)
                    : kind === "sent"
                      ? markDeliverySentAction(job.id)
                      : cancelDeliveryAction(job.id),
                (result) => result.ok && close(),
              )
            }
          />
        </>
      )}
    </ModalShell>
  );
}

function RecentJobs({ jobs }: { jobs: AdminDeliveryJob[] }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <h2 id={`${id}-title`} className="p-4 text-lg font-bold text-ink-900 sm:p-5">
        {t.jobs.recent}
      </h2>
      {jobs.length === 0 ? (
        <p className="border-t border-brand-100 px-6 py-8 text-center text-sm text-ink-500">{t.jobs.recentEmpty}</p>
      ) : (
        <ul className="divide-y divide-brand-100 border-t border-brand-100">
          {jobs.map((job) => (
            <li key={job.id} className="p-4 sm:px-5">
              <JobSummary job={job} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Sender accounts
// ---------------------------------------------------------------------------------------------

function Senders({
  senders,
  groups,
  agents,
  owner,
}: {
  senders: AdminSender[];
  groups: AdminSenderGroup[];
  agents: AdminAgent[];
  owner: boolean;
}) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [editing, setEditing] = useState<{ key: number; sender: AdminSender | null; groupId?: string } | null>(null);
  const [removing, setRemoving] = useState<AdminSender | null>(null);
  const [editingGroup, setEditingGroup] = useState<{ key: number; group: AdminSenderGroup | null } | null>(null);
  const [removingGroup, setRemovingGroup] = useState<AdminSenderGroup | null>(null);
  const membersOf = (groupId: string | null) => senders.filter((sender) => sender.groupId === groupId);
  const ungrouped = membersOf(null);
  const list = (rows: AdminSender[]) => (
    <ul className="divide-y divide-brand-100">
      {rows.map((sender) => (
        <SenderRow
          key={sender.id}
          sender={sender}
          phone={agents.find((agent) => agent.id === sender.agentId)?.name ?? null}
          owner={owner}
          busy={busy}
          run={run}
          onEdit={() => setEditing({ key: Date.now(), sender })}
          onRemove={() => setRemoving(sender)}
        />
      ))}
    </ul>
  );

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5">
        <div className="min-w-0 flex-1 basis-72">
          <h2 id={`${id}-title`} className="text-lg font-bold text-ink-900">
            {t.senders.title}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-500">{t.senders.hint}</p>
        </div>
        {owner ? (
          <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">
            <Button variant="soft" onClick={() => setEditingGroup({ key: Date.now(), group: null })}>
              <FolderPlus className="size-4" aria-hidden="true" />
              {t.senders.groups.add}
            </Button>
            <Button onClick={() => setEditing({ key: Date.now(), sender: null })}>
              <Plus className="size-4" aria-hidden="true" />
              {t.senders.add}
            </Button>
          </div>
        ) : null}
      </div>
      <SubmitError message={error ? t.errors[error] : null} className="mx-4 mb-4 sm:mx-5" />

      {senders.length === 0 && groups.length === 0 ? (
        <p className="border-t border-brand-100 px-6 py-10 text-center text-sm text-ink-500">{t.senders.empty}</p>
      ) : (
        <div className="divide-y divide-brand-100 border-t border-brand-100">
          {groups.map((group) => {
            const members = membersOf(group.id);
            return (
              <SenderGroup
                key={group.id}
                group={group}
                members={members}
                owner={owner}
                busy={busy}
                onEnable={(enabled) => run(() => setSenderGroupEnabledAction(group.id, enabled))}
                onAdd={() => setEditing({ key: Date.now(), sender: null, groupId: group.id })}
                onEdit={() => setEditingGroup({ key: Date.now(), group })}
                onRemove={() => setRemovingGroup(group)}
              >
                {list(members)}
              </SenderGroup>
            );
          })}
          {ungrouped.length > 0 ? (
            <div>
              {groups.length > 0 ? (
                <h3 className="border-b border-brand-100 px-4 py-3 text-sm font-semibold text-ink-500 sm:px-5">
                  {t.senders.groups.none} ({ungrouped.length})
                </h3>
              ) : null}
              {list(ungrouped)}
            </div>
          ) : null}
        </div>
      )}
      {senders.length > 0 ? (
        <p className="border-t border-brand-100 px-4 py-3 text-xs text-ink-500 sm:px-5">{t.senders.sentNote}</p>
      ) : null}

      {editing ? (
        <SenderDialog
          key={editing.key}
          sender={editing.sender}
          groupId={editing.groupId}
          groups={groups.map((group) => ({ ...group, size: membersOf(group.id).length }))}
          agents={agents}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {removing ? (
        <ConfirmDialog
          key={removing.id}
          title={interpolate(t.senders.confirmRemove, { name: removing.username })}
          confirm={t.senders.remove}
          action={() => deleteSenderAction(removing.id)}
          onClose={() => setRemoving(null)}
        />
      ) : null}
      {editingGroup ? (
        <SenderGroupDialog
          key={editingGroup.key}
          group={editingGroup.group}
          groups={groups}
          senders={senders}
          onClose={() => setEditingGroup(null)}
        />
      ) : null}
      {removingGroup ? (
        <ConfirmDialog
          key={removingGroup.id}
          title={interpolate(t.senders.groups.confirmRemove, { name: removingGroup.name })}
          confirm={t.senders.groups.remove}
          action={() => deleteSenderGroupAction(removingGroup.id)}
          onClose={() => setRemovingGroup(null)}
        />
      ) : null}
    </section>
  );
}

/** A group: its on/off buttons always in reach, its accounts folded away until opened. */
function SenderGroup({
  group,
  members,
  owner,
  busy,
  onEnable,
  onAdd,
  onEdit,
  onRemove,
  children,
}: {
  group: AdminSenderGroup;
  members: AdminSender[];
  owner: boolean;
  busy: boolean;
  onEnable: (enabled: boolean) => void;
  onAdd: () => void;
  onEdit: () => void;
  onRemove: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const on = members.filter((sender) => sender.enabled).length;
  const canSend = members.reduce((total, sender) => total + (sender.capacity ?? 0), 0);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 bg-brand-50/60 p-4 sm:px-5">
        <h3 className="min-w-0 flex-1 basis-60">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-accounts`}
            onClick={() => setOpen(!open)}
            className="flex min-h-11 w-full items-center gap-3 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none"
          >
            <ChevronDown
              className={cn(
                "size-5 shrink-0 text-ink-500 transition-transform motion-reduce:transition-none",
                !open && "-rotate-90",
              )}
              aria-hidden="true"
            />
            <span className="min-w-0">
              <span className="block font-bold break-words text-ink-900">{group.name}</span>
              <span className="block text-xs font-normal text-ink-500 tabular-nums">
                {interpolate(t.senders.groups.active, { on, n: members.length })}
                {on > 0 ? ` · ${interpolate(t.senders.groups.canSend, { n: robux(canSend) })}` : null}
              </span>
            </span>
          </button>
        </h3>
        {owner && members.length > 0 ? (
          <div className="flex flex-wrap gap-2 max-sm:w-full max-sm:flex-col">
            {on > 0 ? (
              <Button variant="outline" disabled={busy} onClick={() => onEnable(false)}>
                <Pause className="size-4" aria-hidden="true" />
                {t.senders.groups.disableAll}
              </Button>
            ) : null}
            {on < members.length ? (
              <Button disabled={busy} onClick={() => onEnable(true)}>
                <Play className="size-4" aria-hidden="true" />
                {t.senders.groups.enableAll}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div id={`${id}-accounts`} hidden={!open} className="border-t border-brand-100">
        {owner ? (
          <div className="flex flex-wrap gap-1 border-b border-brand-100 px-2 py-1 sm:px-3">
            <button
              type="button"
              className={smallButton}
              disabled={busy || members.length >= SENDER_GROUP_MAX}
              onClick={onAdd}
            >
              <Plus className="size-4" aria-hidden="true" />
              {t.senders.groups.addAccount}
            </button>
            <button type="button" className={smallButton} disabled={busy} onClick={onEdit}>
              <Pencil className="size-4" aria-hidden="true" />
              {t.senders.groups.edit}
            </button>
            <button
              type="button"
              className={cn(smallButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-800")}
              disabled={busy}
              onClick={onRemove}
            >
              <Trash2 className="size-4" aria-hidden="true" />
              {t.senders.groups.remove}
            </button>
          </div>
        ) : null}
        {members.length > 0 ? (
          children
        ) : (
          <p className="px-6 py-8 text-center text-sm text-ink-500">{t.senders.groups.empty}</p>
        )}
      </div>
    </div>
  );
}

function SenderGroupDialog({
  group,
  groups,
  senders,
  onClose,
}: {
  group: AdminSenderGroup | null;
  groups: AdminSenderGroup[];
  senders: AdminSender[];
  onClose: () => void;
}) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [name, setName] = useState(group?.name ?? "");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(() =>
    senders.filter((sender) => group && sender.groupId === group.id).map((sender) => sender.id),
  );
  // This group's accounts, then the ones without a group (newest first), then the rest. Fixed while open.
  const [order] = useState(() => {
    const rank = (sender: AdminSender) => (group && sender.groupId === group.id ? 0 : sender.groupId ? 2 : 1);
    return senders
      .map((sender, index) => ({ id: sender.id, rank: rank(sender), index }))
      .sort((a, b) => a.rank - b.rank || b.index - a.index)
      .map((row) => row.id);
  });
  const search = query.trim().replace(/^@/, "").toLowerCase();
  const rows = order
    .map((senderId) => senders.find((sender) => sender.id === senderId))
    .filter((sender) => sender !== undefined)
    .filter((sender) => sender.username.toLowerCase().includes(search));
  const full = picked.length >= SENDER_GROUP_MAX;

  return (
    <ModalShell
      title={group ? interpolate(t.senders.groups.editTitle, { name: group.name }) : t.senders.groups.addTitle}
      busy={busy}
      onClose={onClose}
    >
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            run(
              () => saveSenderGroupAction({ id: group?.id, name, senderIds: picked }),
              (result) => result.ok && close(),
            );
          }}
          className="mt-4 grid gap-4"
        >
          <Field id={`${id}-name`} label={t.senders.groups.name}>
            <input
              id={`${id}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t.senders.groups.namePlaceholder}
              maxLength={40}
              autoComplete="off"
              className={control}
            />
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-1.5 flex w-full items-baseline justify-between gap-3 text-sm font-semibold text-ink-900">
              {t.senders.groups.pick}
              <span aria-live="polite" className="text-xs font-semibold text-ink-500 tabular-nums">
                {interpolate(t.senders.groups.picked, { n: picked.length, max: SENDER_GROUP_MAX })}
              </span>
            </legend>
            {senders.length === 0 ? (
              <p className="text-sm text-ink-500">{t.senders.groups.pickEmpty}</p>
            ) : (
              <>
                {senders.length > 8 ? (
                  <input
                    type="search"
                    aria-label={t.senders.groups.search}
                    placeholder={t.senders.groups.search}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}
                    autoComplete="off"
                    className={cn(control, "mb-2")}
                  />
                ) : null}
                <ul className="max-h-64 divide-y divide-brand-100 overflow-y-auto rounded-xl border-2 border-brand-100">
                  {rows.map((sender) => {
                    const checked = picked.includes(sender.id);
                    const other =
                      sender.groupId && sender.groupId !== group?.id
                        ? groups.find((item) => item.id === sender.groupId)
                        : null;
                    return (
                      <li key={sender.id}>
                        <label
                          className={cn(
                            "flex min-h-11 items-center gap-3 px-3 py-2 text-sm text-ink-900",
                            full && !checked ? "opacity-50" : "cursor-pointer hover:bg-brand-50",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={full && !checked}
                            onChange={() =>
                              setPicked(checked ? picked.filter((item) => item !== sender.id) : [...picked, sender.id])
                            }
                            className="size-5 shrink-0 accent-brand-500"
                          />
                          <span className="min-w-0 flex-1 font-semibold break-all">@{sender.username}</span>
                          {other ? (
                            <span className="max-w-[45%] truncate text-xs text-ink-500">
                              {interpolate(t.senders.groups.inGroup, { name: other.name })}
                            </span>
                          ) : null}
                        </label>
                      </li>
                    );
                  })}
                  {rows.length === 0 ? (
                    <li className="px-3 py-4 text-center text-sm text-ink-500">{t.senders.groups.noMatch}</li>
                  ) : null}
                </ul>
                <p className="mt-1.5 text-xs text-ink-500">
                  {interpolate(t.senders.groups.pickHint, { max: SENDER_GROUP_MAX })}
                </p>
              </>
            )}
          </fieldset>
          <SubmitError message={error ? t.errors[error] : null} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" disabled={busy} onClick={close}>
              {t.senders.cancel}
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t.senders.save}
            </Button>
          </div>
        </form>
      )}
    </ModalShell>
  );
}

function SenderRow({
  sender,
  phone,
  owner,
  busy,
  run,
  onEdit,
  onRemove,
}: {
  sender: AdminSender;
  phone: string | null;
  owner: boolean;
  busy: boolean;
  run: ReturnType<typeof useRun>["run"];
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <li className="grid gap-3 p-4 sm:px-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-semibold break-all text-ink-900">@{sender.username}</span>
            <SenderBadge sender={sender} />
            <CookieBadge sender={sender} />
          </p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-ink-500">
            <Smartphone className="size-3.5 shrink-0" aria-hidden="true" />
            {phone ?? t.senders.noPhone}
          </p>
        </div>
        <div className="text-right max-sm:text-left">
          <p className="text-xs font-semibold text-ink-500">{t.senders.balance}</p>
          <p className="text-lg font-bold text-ink-900 tabular-nums">
            {sender.balance === null ? t.senders.unknown : `${robux(sender.balance)} Robux`}
          </p>
          {sender.balanceAt ? (
            <p className="text-xs text-ink-500">
              {interpolate(t.senders.checkedAt, { time: formatAdminDate(sender.balanceAt) })}
            </p>
          ) : null}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <LimitBar label={t.senders.day} sent={sender.sentDay} limit={sender.dailyLimit} />
        <LimitBar label={t.senders.month} sent={sender.sentMonth} limit={sender.monthlyLimit} />
      </div>
      {!sender.block && sender.capacity !== null ? (
        <p className="text-sm text-ink-700">{interpolate(t.senders.canSend, { n: robux(sender.capacity) })}</p>
      ) : null}

      {owner ? (
        <div className="-mx-2 flex flex-wrap gap-1">
          {sender.hasCookie ? (
            <button
              type="button"
              className={smallButton}
              disabled={busy}
              onClick={() => run(() => checkSenderAction(sender.id))}
            >
              <RefreshCw
                className={cn("size-4", busy && "animate-spin motion-reduce:animate-none")}
                aria-hidden="true"
              />
              {t.senders.check}
            </button>
          ) : null}
          {sender.limitedUntil ? (
            <button
              type="button"
              className={smallButton}
              disabled={busy}
              onClick={() => run(() => clearSenderLimitAction(sender.id))}
            >
              <Timer className="size-4" aria-hidden="true" />
              {t.senders.clearLimit}
            </button>
          ) : null}
          <button
            type="button"
            className={smallButton}
            disabled={busy}
            onClick={() => run(() => setSenderEnabledAction(sender.id, !sender.enabled))}
          >
            {sender.enabled ? (
              <Pause className="size-4" aria-hidden="true" />
            ) : (
              <Play className="size-4" aria-hidden="true" />
            )}
            {sender.enabled ? t.senders.disable : t.senders.enable}
          </button>
          <button type="button" className={smallButton} disabled={busy} onClick={onEdit}>
            <Pencil className="size-4" aria-hidden="true" />
            {t.senders.edit}
          </button>
          <button
            type="button"
            className={cn(smallButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-800")}
            disabled={busy}
            onClick={onRemove}
          >
            <Trash2 className="size-4" aria-hidden="true" />
            {t.senders.remove}
          </button>
        </div>
      ) : null}
    </li>
  );
}

function SenderBadge({ sender }: { sender: AdminSender }) {
  if (!sender.block) return null;
  const text =
    sender.block === "limited" && sender.limitedUntil
      ? interpolate(t.senders.blocks.limited, { time: formatAdminDate(sender.limitedUntil) })
      : t.senders.blocks[sender.block];
  return (
    <span
      title={sender.block === "limited" ? (sender.limitReason ?? undefined) : undefined}
      className="rounded-full bg-blush-100 px-2 py-0.5 text-xs font-semibold text-blush-800"
    >
      {text}
    </span>
  );
}

function CookieBadge({ sender }: { sender: AdminSender }) {
  const status = !sender.hasCookie
    ? "none"
    : sender.cookieStatus === "invalid"
      ? "invalid"
      : sender.cookieStatus === "error"
        ? "error"
        : "ok";
  if (status === "invalid") return null; // SenderBadge already says it.
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold",
        status === "ok" ? "bg-brand-100 text-brand-800" : "bg-ink-100 text-ink-600",
      )}
    >
      <KeyRound className="size-3" aria-hidden="true" />
      {t.senders.cookie[status]}
    </span>
  );
}

function LimitBar({ label, sent, limit }: { label: string; sent: number; limit: number | null }) {
  const share = limit ? Math.min(1, sent / limit) : 0;
  return (
    <div className="min-w-0">
      <p className="flex justify-between gap-2 text-xs">
        <span className="font-semibold text-ink-700">{label}</span>
        <span className="text-ink-500 tabular-nums">
          {robux(sent)} / {limit ? robux(limit) : t.senders.noLimit}
        </span>
      </p>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit ?? 0}
        aria-valuenow={sent}
        className="mt-1 h-2 overflow-hidden rounded-full bg-brand-50"
      >
        <div
          className={cn("h-full rounded-full", share >= 0.9 ? "bg-blush-400" : "bg-brand-400")}
          style={{ width: `${share * 100}%` }}
        />
      </div>
    </div>
  );
}

function SenderDialog({
  sender,
  groupId: startGroup,
  groups,
  agents,
  onClose,
}: {
  sender: AdminSender | null;
  /** New account added from inside a group. */
  groupId?: string;
  groups: (AdminSenderGroup & { size: number })[];
  agents: AdminAgent[];
  onClose: () => void;
}) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [username, setUsername] = useState(sender?.username ?? "");
  const [cookie, setCookie] = useState("");
  const [removeCookie, setRemoveCookie] = useState(false);
  const [agentId, setAgentId] = useState(sender?.agentId ?? (agents.length === 1 ? agents[0].id : ""));
  const [groupId, setGroupId] = useState(sender?.groupId ?? startGroup ?? "");
  const [daily, setDaily] = useState(
    sender ? (sender.dailyLimit?.toString() ?? "") : SENDER_DEFAULT_LIMITS.daily.toString(),
  );
  const [monthly, setMonthly] = useState(
    sender ? (sender.monthlyLimit?.toString() ?? "") : SENDER_DEFAULT_LIMITS.monthly.toString(),
  );
  const [enabled, setEnabled] = useState(sender?.enabled ?? true);

  return (
    <ModalShell
      title={sender ? interpolate(t.senders.editTitle, { name: sender.username }) : t.senders.addTitle}
      busy={busy}
      onClose={onClose}
    >
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            run(
              () =>
                saveSenderAction({
                  id: sender?.id,
                  username,
                  agentId,
                  groupId,
                  enabled,
                  dailyLimit: daily,
                  monthlyLimit: monthly,
                  cookie,
                  removeCookie,
                }),
              (result) => result.ok && close(),
            );
          }}
          className="mt-4 grid gap-4"
        >
          <Field id={`${id}-username`} label={t.senders.username} hint={t.senders.usernameHint}>
            <input
              id={`${id}-username`}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              maxLength={20}
              className={control}
            />
          </Field>
          <Field id={`${id}-cookie`} label={t.senders.cookieLabel} hint={t.senders.cookieHint}>
            {sender?.hasCookie && !cookie ? (
              <p className="mb-2 flex items-center gap-1.5 text-sm text-brand-700">
                <KeyRound className="size-4" aria-hidden="true" />
                {t.senders.cookieSet}
              </p>
            ) : null}
            <textarea
              id={`${id}-cookie`}
              value={cookie}
              onChange={(event) => setCookie(event.target.value)}
              disabled={removeCookie}
              rows={3}
              autoComplete="off"
              spellCheck={false}
              className={cn(control, "h-auto py-3 font-mono text-xs break-all sm:text-xs")}
            />
            {sender?.hasCookie ? (
              <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-3 text-sm text-ink-700">
                <input
                  type="checkbox"
                  checked={removeCookie}
                  onChange={(event) => setRemoveCookie(event.target.checked)}
                  className="size-5 accent-brand-500"
                />
                {t.senders.removeCookie}
              </label>
            ) : null}
          </Field>
          <Field id={`${id}-phone`} label={t.senders.phoneLabel}>
            <select
              id={`${id}-phone`}
              value={agentId}
              onChange={(event) => setAgentId(event.target.value)}
              className={control}
            >
              <option value="">{t.senders.phoneNone}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </Field>
          {groups.length > 0 ? (
            <Field id={`${id}-group`} label={t.senders.groups.label}>
              <select
                id={`${id}-group`}
                value={groupId}
                onChange={(event) => setGroupId(event.target.value)}
                className={control}
              >
                <option value="">{t.senders.groups.none}</option>
                {groups.map((group) => {
                  const full = group.size >= SENDER_GROUP_MAX && group.id !== sender?.groupId;
                  return (
                    <option key={group.id} value={group.id} disabled={full}>
                      {full ? interpolate(t.senders.groups.full, { name: group.name }) : group.name}
                    </option>
                  );
                })}
              </select>
            </Field>
          ) : null}
          <div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id={`${id}-daily`} label={t.senders.dailyLimit}>
                <input
                  id={`${id}-daily`}
                  inputMode="numeric"
                  value={daily}
                  onChange={(event) => setDaily(event.target.value.replace(/\D/g, ""))}
                  className={cn(control, "tabular-nums")}
                />
              </Field>
              <Field id={`${id}-monthly`} label={t.senders.monthlyLimit}>
                <input
                  id={`${id}-monthly`}
                  inputMode="numeric"
                  value={monthly}
                  onChange={(event) => setMonthly(event.target.value.replace(/\D/g, ""))}
                  className={cn(control, "tabular-nums")}
                />
              </Field>
            </div>
            <p className="mt-1.5 text-xs text-ink-500">{t.senders.limitHint}</p>
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-semibold text-ink-900">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="size-5 accent-brand-500"
            />
            {t.senders.enabled}
          </label>
          <SubmitError message={error ? t.errors[error] : null} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" disabled={busy} onClick={close}>
              {t.senders.cancel}
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {busy ? t.senders.saving : t.senders.save}
            </Button>
          </div>
        </form>
      )}
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------------------------
// Phones (agents)
// ---------------------------------------------------------------------------------------------

function Agents({ agents, owner }: { agents: AdminAgent[]; owner: boolean }) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [confirm, setConfirm] = useState<{ agent: AdminAgent; kind: "token" | "remove" } | null>(null);

  return (
    <section aria-labelledby={`${id}-title`} className={card}>
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <h2 id={`${id}-title`} className="text-lg font-bold text-ink-900">
          {t.agents.title}
        </h2>
        {owner ? (
          <Button variant="soft" onClick={() => setAdding(true)} className="max-sm:w-full">
            <Plus className="size-4" aria-hidden="true" />
            {t.agents.add}
          </Button>
        ) : null}
      </div>
      <SubmitError message={error ? t.errors[error] : null} className="mx-4 mb-4 sm:mx-5" />
      {agents.length === 0 ? (
        <p className="border-t border-brand-100 px-6 py-10 text-center text-sm text-ink-500">{t.agents.empty}</p>
      ) : (
        <ul className="divide-y divide-brand-100 border-t border-brand-100">
          {agents.map((agent) => {
            const state = agent.pausedAt ? "paused" : agent.online ? "online" : "offline";
            return (
              <li key={agent.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 p-4 sm:px-5">
                <div className="min-w-0 flex-1 basis-64">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold break-words text-ink-900">{agent.name}</span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold",
                        state === "online"
                          ? "bg-brand-100 text-brand-800"
                          : state === "paused"
                            ? "bg-blush-100 text-blush-800"
                            : "bg-ink-100 text-ink-600",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 rounded-full",
                          state === "online" ? "bg-brand-600" : state === "paused" ? "bg-blush-500" : "bg-ink-400",
                        )}
                      />
                      {t.agents[state]}
                    </span>
                  </p>
                  <p className="mt-1 text-xs break-words text-ink-500">
                    {[
                      agent.lastSeenAt
                        ? interpolate(t.agents.lastSeen, { time: formatAdminDate(agent.lastSeenAt) })
                        : t.agents.never,
                      agent.senderUsername ? interpolate(t.agents.loggedIn, { name: agent.senderUsername }) : null,
                      agent.appVersion ? `v${agent.appVersion}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-500 tabular-nums">
                    {interpolate(t.agents.today, { n: agent.sentToday, robux: robux(agent.robuxToday) })}
                  </p>
                  {agent.pausedAt && agent.pauseReason ? (
                    <p className="mt-1 text-sm text-blush-800">{agent.pauseReason}</p>
                  ) : null}
                </div>
                {owner ? (
                  <div className="-mx-2 flex flex-wrap gap-1 sm:mx-0">
                    <button
                      type="button"
                      className={smallButton}
                      disabled={busy}
                      onClick={() => run(() => setAgentPausedAction(agent.id, !agent.pausedAt))}
                    >
                      {agent.pausedAt ? (
                        <Play className="size-4" aria-hidden="true" />
                      ) : (
                        <Pause className="size-4" aria-hidden="true" />
                      )}
                      {agent.pausedAt ? t.agents.resume : t.agents.pause}
                    </button>
                    <button
                      type="button"
                      className={smallButton}
                      disabled={busy}
                      onClick={() => setConfirm({ agent, kind: "token" })}
                    >
                      <KeyRound className="size-4" aria-hidden="true" />
                      {t.agents.newToken}
                    </button>
                    <button
                      type="button"
                      className={cn(smallButton, "enabled:hover:bg-blush-50 enabled:hover:text-blush-800")}
                      disabled={busy}
                      onClick={() => setConfirm({ agent, kind: "remove" })}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      {t.agents.remove}
                    </button>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {adding ? (
        <AddAgentDialog
          onClose={() => setAdding(false)}
          onCreated={(created) => {
            setAdding(false);
            setToken(created);
          }}
        />
      ) : null}
      {confirm ? (
        <ConfirmDialog
          key={`${confirm.agent.id}-${confirm.kind}`}
          title={interpolate(confirm.kind === "token" ? t.agents.confirmToken : t.agents.confirmRemove, {
            name: confirm.agent.name,
          })}
          confirm={confirm.kind === "token" ? t.agents.newToken : t.agents.remove}
          action={() =>
            confirm.kind === "token" ? newAgentTokenAction(confirm.agent.id) : deleteAgentAction(confirm.agent.id)
          }
          onDone={(result) => result.token && setToken({ name: confirm.agent.name, token: result.token })}
          onClose={() => setConfirm(null)}
        />
      ) : null}
      {token ? <TokenDialog name={token.name} token={token.token} onClose={() => setToken(null)} /> : null}
    </section>
  );
}

function AddAgentDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (created: { name: string; token: string }) => void;
}) {
  const id = useId();
  const { busy, error, run } = useRun();
  const [name, setName] = useState("");

  return (
    <ModalShell title={t.agents.addTitle} busy={busy} onClose={onClose}>
      {(close) => (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            run(
              () => createAgentAction(name),
              (result) => result.token && onCreated({ name: name.trim(), token: result.token }),
            );
          }}
          className="mt-4 grid gap-4"
        >
          <Field id={`${id}-name`} label={t.agents.nameLabel}>
            <input
              id={`${id}-name`}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={t.agents.namePlaceholder}
              maxLength={40}
              autoComplete="off"
              className={control}
            />
          </Field>
          <SubmitError message={error ? t.errors[error] : null} />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" disabled={busy} onClick={close}>
              {t.senders.cancel}
            </Button>
            <Button type="submit" disabled={busy || name.trim().length < 2}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t.agents.create}
            </Button>
          </div>
        </form>
      )}
    </ModalShell>
  );
}

function TokenDialog({ name, token, onClose }: { name: string; token: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <ModalShell title={interpolate(t.agents.tokenTitle, { name })} busy={false} onClose={onClose}>
      {(close) => (
        <>
          <p className="mt-2 text-sm text-ink-700">{t.agents.tokenHint}</p>
          <p className="mt-3 rounded-xl bg-brand-50 p-3 font-mono text-xs break-all text-ink-900 select-all">{token}</p>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={close}>
              {t.agents.done}
            </Button>
            <Button
              onClick={() =>
                navigator.clipboard.writeText(token).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? (
                <Check className="size-4" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
              {copied ? t.agents.copied : t.agents.copy}
            </Button>
          </div>
        </>
      )}
    </ModalShell>
  );
}

// ---------------------------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------------------------

function ConfirmDialog({
  title,
  confirm,
  action,
  onDone,
  onClose,
}: {
  title: string;
  confirm: string;
  action: () => Promise<DeliveryActionState>;
  onDone?: (result: DeliveryActionState) => void;
  onClose: () => void;
}) {
  const { busy, error, run } = useRun();
  return (
    <ModalShell title={title} busy={busy} onClose={onClose}>
      {(close) => (
        <>
          <SubmitError message={error ? t.errors[error] : null} className="mt-4" />
          <DialogButtons
            busy={busy}
            confirm={confirm}
            cancel={t.jobs.back}
            onCancel={close}
            onConfirm={() =>
              run(action, (result) => {
                if (!result.ok) return;
                close();
                onDone?.(result);
              })
            }
          />
        </>
      )}
    </ModalShell>
  );
}

export function DialogButtons({
  busy,
  disabled,
  confirm,
  cancel,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  disabled?: boolean;
  confirm: string;
  cancel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" disabled={busy} onClick={onCancel}>
        {cancel}
      </Button>
      <Button disabled={busy || disabled} onClick={onConfirm}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {confirm}
      </Button>
    </div>
  );
}

/** A modal <dialog>, open while mounted. `children(close)` closes it with its animation. */
export function ModalShell({
  title,
  busy,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  // By id, not the ref: `close` is handed to children during render.
  const close = () => (document.getElementById(`${id}-dialog`) as HTMLDialogElement | null)?.close();
  return (
    <dialog
      ref={ref}
      id={`${id}-dialog`}
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onCancel={(event) => busy && event.preventDefault()}
      className={dialogClass}
    >
      <div className="p-5 sm:p-6">
        <h2 id={`${id}-title`} className="text-lg font-bold break-words">
          {title}
        </h2>
        {children(close)}
      </div>
    </dialog>
  );
}

function Switch({
  label,
  hint,
  on,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 rounded-2xl bg-brand-50/60 p-3">
      <div className="min-w-0">
        <p id={`${id}-label`} className="text-sm font-semibold text-ink-900">
          {label}
        </p>
        <p id={`${id}-hint`} className="text-xs text-ink-500">
          {hint}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className="flex h-11 shrink-0 items-center gap-2 rounded-xl text-sm font-medium text-ink-700 focus-visible:ring-2 focus-visible:ring-brand-400 focus-visible:outline-none disabled:opacity-60"
      >
        <span
          aria-hidden="true"
          className={cn("flex h-6 w-11 rounded-full p-0.5 transition-colors", on ? "bg-brand-500" : "bg-ink-300")}
        >
          <span className={cn("size-5 rounded-full bg-snow shadow transition-transform", on && "translate-x-5")} />
        </span>
        <span className="w-10 text-left">{on ? t.config.on : t.config.off}</span>
      </button>
    </div>
  );
}

function NumberField({
  id,
  label,
  hint,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <Field id={id} label={label} hint={hint}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={Number.isFinite(value) ? value : ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.valueAsNumber)}
        className={cn(control, "tabular-nums disabled:opacity-60")}
      />
    </Field>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-ink-900">
        {label}
      </label>
      {children}
      {hint ? <p className="mt-1.5 text-xs text-ink-500">{hint}</p> : null}
    </div>
  );
}
