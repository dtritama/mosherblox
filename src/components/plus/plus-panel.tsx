"use client";

import { AnimatePresence, m } from "motion/react";
import { Eye, EyeOff, ImagePlus, KeyRound, Lock, ShieldCheck, Trash2, UserCheck, Zap } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { EditableText } from "@/components/content-edit/edit-mode";
import { Field, inputClass, Step, SummaryRow } from "@/components/checkout/form-parts";
import { OrderSuccess } from "@/components/checkout/order-success";
import { PaymentPicker } from "@/components/checkout/payment-picker";
import { PhoneInput } from "@/components/checkout/phone-input";
import { PreorderConsent } from "@/components/checkout/preorder";
import { RobloxAccountCheck } from "@/components/checkout/roblox-account-check";
import { SubmitError } from "@/components/checkout/submit-error";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { Button } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { StoreClosedNotice } from "@/components/ui/store-closed-notice";
import { orderConfig } from "@/data/orders";
import { acceptsAmount, defaultPaymentId } from "@/data/payments";
import { PLUS_SLUG } from "@/data/products";
import { RobloxPlusIcon } from "@/components/ui/roblox-plus-icon";
import { formatIDR, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { getProductBySlug } from "@/lib/catalog";
import { orderService } from "@/lib/orders/service";
import type { Order, OrderFailure } from "@/lib/orders/types";
import { useCheckoutPayments } from "@/lib/use-checkout-payments";
import { cn } from "@/lib/utils";
import {
  LIMITS,
  normalizeWhatsapp,
  PLUS_BACKUP_CODES,
  sanitizeBackupCode,
  sanitizeUsername,
  validatePlusOrder,
  type OrderErrorCode,
  type PlusOrderDraft,
  type PlusOrderErrors,
} from "@/lib/validation";

const emptyCodes = () => Array.from({ length: PLUS_BACKUP_CODES }, () => "");

interface CodesImage {
  file: File;
  /** Object URL for the preview (revoked when replaced or removed). */
  url: string;
}

/**
 * Roblox Plus checkout (/roblox-plus), built like the Robux panel: plan → Roblox login (username,
 * password, 5 backup codes or a photo of them) + WhatsApp → payment. The login goes to the server
 * once, as FormData, where it is encrypted; it is never kept in the URL, storage or the success screen.
 */
export function PlusPanel({ className }: { className?: string }) {
  const { locale, dict } = useI18n();
  const t = dict.plus;
  const c = dict.checkout;
  const formRef = useRef<HTMLFormElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const formId = useId();
  const codesLabelId = useId();
  const codesMessageId = useId();

  const { soldOut, storeOpen, plusPlans } = useStoreSettings();
  // The plans as the admin set them (/admin/settings).
  const product = getProductBySlug(PLUS_SLUG, { plusPlans })!;
  const optionIds = product.options.map((option) => option.id);
  const isSoldOut = soldOut.products.includes(PLUS_SLUG);
  const searchParams = useSearchParams();
  const [draft, setDraft] = useState<Omit<PlusOrderDraft, "hasCodesImage">>(() => {
    const fromUrl = searchParams.get("option");
    return {
      optionId: optionIds.includes(fromUrl ?? "") ? fromUrl! : (optionIds[0] ?? ""),
      account: "",
      password: "",
      backupCodes: emptyCodes(),
      whatsapp: "",
      paymentId: defaultPaymentId,
      confirmedAccount: false,
    };
  });
  const [image, setImage] = useState<CodesImage | null>(null);
  const [imageError, setImageError] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [submitError, setSubmitError] = useState<OrderFailure | null>(null);
  const [serverFields, setServerFields] = useState<PlusOrderErrors>({});
  const [closedMeanwhile, setClosedMeanwhile] = useState(false);
  const [acceptedPreorder, setAcceptedPreorder] = useState(false);

  const update = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setServerFields({});
  };

  const option = product.options.find((item) => item.id === draft.optionId);
  const payments = useCheckoutPayments();
  // Picked earlier but too expensive for it now (QRIS limit) = nothing picked.
  const payment = payments.find((item) => item.id === draft.paymentId && acceptsAmount(item, option?.price ?? 0));
  const paymentId = payment?.id ?? "";
  const full: PlusOrderDraft = { ...draft, paymentId, hasCodesImage: image !== null };
  const errors: PlusOrderErrors = touched ? { ...validatePlusOrder(optionIds, full), ...serverFields } : {};
  if (imageError) errors.backupCodes = "codesImageInvalid";
  const errorText = (code?: OrderErrorCode) => (code ? c.errors[code] : undefined);
  const total = option ? option.price + (payment?.fee ?? 0) : null;
  const preorder = !storeOpen || closedMeanwhile;

  const pickImage = (file: File | undefined) => {
    if (!file) return;
    const ok = file.size > 0 && file.size <= orderConfig.proofMaxBytes && /^image\/(jpeg|png|webp)$/.test(file.type);
    setImageError(!ok);
    setServerFields({});
    if (image) URL.revokeObjectURL(image.url);
    setImage(ok ? { file, url: URL.createObjectURL(file) } : null);
  };
  const removeImage = () => {
    if (image) URL.revokeObjectURL(image.url);
    setImage(null);
    setImageError(false);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    flushSync(() => setTouched(true));
    const result = validatePlusOrder(optionIds, full);
    const whatsapp = normalizeWhatsapp(draft.whatsapp);
    setSubmitError(null);
    if (isSoldOut) {
      setSubmitError("soldOut");
      return;
    }
    if (
      Object.keys(result).length > 0 ||
      imageError ||
      (preorder && !acceptedPreorder) ||
      !option ||
      !payment ||
      !whatsapp
    ) {
      const firstInvalid = formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
      firstInvalid?.focus({ preventScroll: true });
      firstInvalid?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setSubmitting(true);
    try {
      const created = await orderService.createPlusOrder({
        optionId: option.id,
        account: draft.account,
        password: draft.password,
        backupCodes: draft.backupCodes,
        codesImage: image?.file ?? null,
        whatsapp,
        paymentId: payment.id,
        confirmedAccount: draft.confirmedAccount,
        acceptedPreorder: preorder && acceptedPreorder,
      });
      if (!created.ok) {
        if (created.error === "storeClosed") setClosedMeanwhile(true);
        if (created.error === "invalid" && created.fields) setServerFields(created.fields as PlusOrderErrors);
        setSubmitError(created.error);
        return;
      }
      // The login is on the server now: nothing of it stays in this page.
      setDraft((prev) => ({ ...prev, password: "", backupCodes: emptyCodes() }));
      removeImage();
      setOrder(created.order);
      document.getElementById("plus-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setOrder(null);
    setSubmitError(null);
    setTouched(false);
    setAcceptedPreorder(false);
    setShowPassword(false);
    setDraft((prev) => ({
      ...prev,
      account: "",
      password: "",
      backupCodes: emptyCodes(),
      confirmedAccount: false,
    }));
  };

  const buyLabel = preorder ? dict.preorder.buy : t.buy;

  return (
    <section id="plus-panel" aria-labelledby="plus-panel-title" className={cn("relative scroll-mt-20", className)}>
      <Container>
        <SectionHeading
          as="h1"
          id="plus-panel-title"
          eyebrow={t.eyebrow}
          title={
            <>
              <EditableText path="plus.titleStart" />{" "}
              <span className="text-highlight">
                <EditableText path="plus.titleHighlight" />
              </span>
            </>
          }
          description={<EditableText path="plus.description" />}
        />

        <Reveal className="mt-10 overflow-clip rounded-[2rem] border border-brand-100 bg-white shadow-xl shadow-brand-900/5">
          <AnimatePresence mode="wait" initial={false}>
            {order ? (
              <OrderSuccess key="success" order={order} onDone={reset} doneLabel={t.newOrder} />
            ) : (
              <m.div
                key="form"
                exit={{ opacity: 0, y: -12 }}
                className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_21rem]"
              >
                <form
                  ref={formRef}
                  id={formId}
                  onSubmit={handleSubmit}
                  noValidate
                  autoComplete="off"
                  className="grid grid-cols-[minmax(0,1fr)] gap-8 p-5 sm:p-8"
                >
                  <StoreClosedNotice show={closedMeanwhile} />
                  {isSoldOut ? (
                    <p role="status" className="rounded-xl bg-ink-300/15 px-4 py-3 text-sm text-ink-700">
                      {c.soldOutNotice}
                    </p>
                  ) : null}

                  {/* 1 — Plan */}
                  <Step number={1} title={<EditableText path="plus.steps.package" />} error={errorText(errors.option)}>
                    <fieldset className="grid gap-3 sm:grid-cols-3">
                      <legend className="sr-only">{t.packagesLabel}</legend>
                      {product.options.map((item) => {
                        const selected = draft.optionId === item.id;
                        return (
                          <label
                            key={item.id}
                            className={cn(
                              "relative flex cursor-pointer items-center gap-3 rounded-2xl border-2 p-4 transition-[border-color,background-color] duration-150 has-focus-visible:ring-2 has-focus-visible:ring-brand-400 sm:flex-col sm:items-start",
                              isSoldOut && "cursor-not-allowed opacity-60",
                              selected ? "border-brand-500 bg-brand-50" : "border-brand-100 hover:border-brand-300",
                            )}
                          >
                            <input
                              type="radio"
                              name="plus-option"
                              value={item.id}
                              checked={selected}
                              disabled={isSoldOut}
                              onChange={() => update("optionId", item.id)}
                              className="sr-only"
                            />
                            <span
                              className={cn(
                                "grid size-10 shrink-0 place-items-center rounded-xl transition-colors",
                                selected ? "bg-brand-400 text-coal" : "bg-brand-100 text-brand-700",
                              )}
                            >
                              <RobloxPlusIcon className="size-5" aria-hidden="true" />
                            </span>
                            <span className="min-w-0">
                              <span className="block font-semibold text-ink-900">{item.label[locale]}</span>
                              <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
                                <span className="text-lg font-extrabold text-ink-900 tabular-nums">
                                  {formatIDR(item.price)}
                                </span>
                                {item.originalPrice ? (
                                  <s className="text-xs text-ink-500 tabular-nums">{formatIDR(item.originalPrice)}</s>
                                ) : null}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </fieldset>
                  </Step>

                  {/* 2 — Roblox login */}
                  <Step number={2} title={<EditableText path="plus.steps.account" />}>
                    <div className="rounded-2xl border border-blush-200 bg-blush-50/70 p-4 text-sm">
                      <p className="flex items-center gap-2 font-semibold text-ink-900">
                        <KeyRound className="size-4 shrink-0 text-blush-500" aria-hidden="true" />
                        <EditableText path="plus.why.title" />
                      </p>
                      <p className="mt-1.5 text-ink-700">
                        <EditableText path="plus.why.body" />
                      </p>
                      <ul className="mt-2 grid gap-1.5 text-ink-700">
                        <li className="flex gap-2">
                          <Lock className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden="true" />
                          <EditableText path="plus.why.encrypted" />
                        </li>
                        <li className="flex gap-2">
                          <Trash2 className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden="true" />
                          <EditableText path="plus.why.deleted" />
                        </li>
                        <li className="flex gap-2">
                          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-brand-600" aria-hidden="true" />
                          <EditableText path="plus.why.after" />
                        </li>
                      </ul>
                    </div>

                    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                      <div className="min-w-0">
                        <Field
                          label={c.username.label}
                          error={errorText(errors.account)}
                          hint={
                            <>
                              <UserCheck className="size-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                              {c.accountFields.login.hint}
                            </>
                          }
                        >
                          {(props) => (
                            <input
                              {...props}
                              type="text"
                              autoComplete="off"
                              autoCapitalize="off"
                              spellCheck={false}
                              maxLength={LIMITS.usernameMax}
                              placeholder={c.username.placeholder}
                              value={draft.account}
                              onChange={(e) => {
                                setDraft((prev) => ({
                                  ...prev,
                                  account: sanitizeUsername(e.target.value),
                                  confirmedAccount: false,
                                }));
                                setServerFields({});
                              }}
                              className={inputClass(Boolean(errors.account))}
                            />
                          )}
                        </Field>
                        {!errors.account ? (
                          <RobloxAccountCheck
                            username={draft.account}
                            confirmed={draft.confirmedAccount}
                            onConfirmedChange={(value) => update("confirmedAccount", value)}
                            invalid={Boolean(errors.confirmAccount)}
                          />
                        ) : null}
                        {errors.confirmAccount ? (
                          <p role="alert" className="mt-1.5 text-xs font-medium text-blush-700">
                            {errorText(errors.confirmAccount)}
                          </p>
                        ) : null}
                      </div>
                      <Field label={c.whatsapp.label} error={errorText(errors.whatsapp)} hint={c.whatsapp.hint}>
                        {(props) => (
                          <PhoneInput
                            control={props}
                            value={draft.whatsapp}
                            onChange={(v) => update("whatsapp", v)}
                            invalid={Boolean(errors.whatsapp)}
                          />
                        )}
                      </Field>
                      <div className="sm:col-span-2">
                        <Field label={t.password.label} error={errorText(errors.password)}>
                          {(props) => (
                            <div className="relative">
                              <input
                                {...props}
                                type={showPassword ? "text" : "password"}
                                // Not this site's password: keep the browser from offering to save it.
                                autoComplete="new-password"
                                autoCapitalize="off"
                                spellCheck={false}
                                maxLength={LIMITS.passwordMax}
                                placeholder={t.password.placeholder}
                                value={draft.password}
                                onChange={(e) => update("password", e.target.value)}
                                className={cn(inputClass(Boolean(errors.password)), "pr-12")}
                              />
                              <button
                                type="button"
                                onClick={() => setShowPassword((value) => !value)}
                                aria-label={showPassword ? t.password.hide : t.password.show}
                                aria-pressed={showPassword}
                                className="absolute top-1/2 right-1 grid size-10 -translate-y-1/2 place-items-center rounded-lg text-ink-500 transition-colors hover:text-ink-900"
                              >
                                {showPassword ? (
                                  <EyeOff className="size-4" aria-hidden="true" />
                                ) : (
                                  <Eye className="size-4" aria-hidden="true" />
                                )}
                              </button>
                            </div>
                          )}
                        </Field>
                      </div>
                    </div>

                    {/* Backup codes: five boxes, or one photo instead */}
                    <div role="group" aria-labelledby={codesLabelId} aria-describedby={codesMessageId} className="mt-4">
                      <p id={codesLabelId} className="mb-1.5 text-sm font-medium text-ink-700">
                        <EditableText path="plus.backup.label" />
                      </p>
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                        {draft.backupCodes.map((code, index) => (
                          <input
                            key={index}
                            type="text"
                            inputMode="text"
                            autoComplete="off"
                            autoCapitalize="characters"
                            spellCheck={false}
                            maxLength={LIMITS.backupCodeMax + 4}
                            aria-label={interpolate(t.backup.code, { n: index + 1 })}
                            aria-invalid={Boolean(errors.backupCodes) && !image && !code}
                            placeholder={`${index + 1}`}
                            value={code}
                            onChange={(e) =>
                              update(
                                "backupCodes",
                                draft.backupCodes.map((value, i) =>
                                  i === index ? sanitizeBackupCode(e.target.value) : value,
                                ),
                              )
                            }
                            className={cn(
                              inputClass(Boolean(errors.backupCodes) && !image && !code),
                              "px-3 text-center font-mono tracking-wider",
                              index === PLUS_BACKUP_CODES - 1 && "col-span-2 sm:col-span-1",
                            )}
                          />
                        ))}
                      </div>
                      <p
                        id={codesMessageId}
                        className={cn(
                          "mt-1.5 text-xs",
                          errors.backupCodes ? "font-medium text-blush-700" : "text-ink-500",
                        )}
                        role={errors.backupCodes ? "alert" : undefined}
                      >
                        {errorText(errors.backupCodes) ?? <EditableText path="plus.backup.hint" />}
                      </p>

                      <div className="my-3 flex items-center gap-3 text-xs font-semibold tracking-wider text-ink-500 uppercase">
                        <span className="h-px flex-1 bg-brand-100" aria-hidden="true" />
                        <EditableText path="plus.backup.or" />
                        <span className="h-px flex-1 bg-brand-100" aria-hidden="true" />
                      </div>

                      {image ? (
                        <div className="flex items-center gap-3 rounded-2xl border-2 border-brand-500 bg-brand-50 p-3">
                          {/* Local object URL of the buyer's own file (never uploaded until checkout). */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={image.url}
                            alt={t.backup.previewAlt}
                            className="size-16 shrink-0 rounded-xl bg-white object-cover"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-ink-900">{image.file.name}</p>
                            <p className="text-xs text-ink-500">{t.backup.imageUsed}</p>
                          </div>
                          <button
                            type="button"
                            onClick={removeImage}
                            aria-label={t.backup.remove}
                            className="grid size-10 shrink-0 place-items-center rounded-xl text-ink-500 transition-colors hover:bg-blush-50 hover:text-blush-700 active:scale-95"
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </button>
                        </div>
                      ) : (
                        <label className="group flex cursor-pointer items-center gap-3 rounded-2xl border-2 border-dashed border-brand-200 px-4 py-3 transition-[border-color,background-color] hover:border-brand-400 hover:bg-brand-50 has-focus-visible:ring-2 has-focus-visible:ring-brand-400">
                          <input
                            ref={fileRef}
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) => pickImage(e.target.files?.[0])}
                            className="sr-only"
                          />
                          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-100 text-brand-800 transition-colors group-hover:bg-brand-400 group-hover:text-coal">
                            <ImagePlus className="size-5" aria-hidden="true" />
                          </span>
                          <span className="min-w-0">
                            <span className="block text-sm font-semibold text-ink-900">
                              <EditableText path="plus.backup.upload" />
                            </span>
                            <span className="block text-xs text-ink-500">
                              <EditableText path="plus.backup.uploadHint" />
                            </span>
                          </span>
                        </label>
                      )}
                    </div>
                  </Step>

                  {/* 3 — Payment */}
                  <Step number={3} title={<EditableText path="plus.steps.payment" />} error={errorText(errors.payment)}>
                    <PaymentPicker
                      name="plus-payment"
                      value={draft.paymentId}
                      onChange={(id) => update("paymentId", id)}
                      price={option?.price ?? null}
                      invalid={Boolean(errors.payment)}
                      columns={3}
                    />
                  </Step>
                  {preorder ? (
                    <PreorderConsent
                      checked={acceptedPreorder}
                      onChange={setAcceptedPreorder}
                      invalid={touched && !acceptedPreorder}
                    />
                  ) : null}
                </form>

                {/* Summary — sticky sidebar on desktop */}
                <aside className="hidden border-l border-brand-100 bg-linear-to-b from-brand-50/70 to-white p-6 lg:block">
                  <div className="sticky top-24">
                    <h2 className="text-sm font-semibold tracking-wider text-ink-500 uppercase dark:text-brand-600">
                      {c.summary.title}
                    </h2>
                    <dl className="mt-4 grid gap-3 text-sm">
                      <SummaryRow label={t.summary.package} value={option ? option.label[locale] : "—"} />
                      <SummaryRow label={c.summary.username} value={draft.account || "—"} />
                      <SummaryRow label={c.summary.price} value={option ? formatIDR(option.price) : "—"} />
                      <SummaryRow
                        label={c.summary.fee}
                        value={payment ? (payment.fee ? formatIDR(payment.fee) : dict.common.free) : "—"}
                      />
                    </dl>
                    <div className="mt-4 flex items-end justify-between border-t border-dashed border-brand-200 pt-4">
                      <span className="text-sm font-medium text-ink-700">{c.summary.total}</span>
                      <Total value={total} />
                    </div>
                    <SubmitError message={submitError ? c.submitErrors[submitError] : null} className="mt-4" />
                    <Button
                      type="submit"
                      form={formId}
                      size="lg"
                      className="mt-5 w-full"
                      disabled={submitting || isSoldOut}
                    >
                      <Zap className="size-4" aria-hidden="true" />
                      {submitting ? c.processing : buyLabel}
                    </Button>
                    <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-ink-500">
                      <ShieldCheck className="size-4 text-brand-600" aria-hidden="true" />
                      {c.secure}
                    </p>
                  </div>
                </aside>

                {/* Summary — sticky bottom bar on mobile/tablet */}
                <div className="sticky bottom-0 z-10 border-t border-brand-100 bg-white/95 p-4 backdrop-blur lg:hidden">
                  <SubmitError message={submitError ? c.submitErrors[submitError] : null} className="mb-3" />
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs text-ink-500">{option ? option.label[locale] : product.name}</p>
                      <Total value={total} />
                    </div>
                    <Button type="submit" form={formId} disabled={submitting || isSoldOut}>
                      <Zap className="size-4" aria-hidden="true" />
                      {submitting ? c.processing : preorder ? dict.preorder.buy : c.buyNow}
                    </Button>
                  </div>
                </div>
              </m.div>
            )}
          </AnimatePresence>
        </Reveal>
      </Container>
    </section>
  );
}

function Total({ value }: { value: number | null }) {
  return (
    <span aria-live="polite" className="block text-2xl font-extrabold text-ink-900 tabular-nums">
      <m.span key={value ?? "none"} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="block">
        {value !== null ? formatIDR(value) : "—"}
      </m.span>
    </span>
  );
}
