"use client";

import { AnimatePresence, m } from "motion/react";
import { ShieldCheck, UserCheck } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { Field, inputClass, Step, SummaryRow } from "@/components/checkout/form-parts";
import { OrderSuccess } from "@/components/checkout/order-success";
import { PaymentPicker } from "@/components/checkout/payment-picker";
import { PhoneInput } from "@/components/checkout/phone-input";
import { PreorderConsent } from "@/components/checkout/preorder";
import { RobloxAccountCheck } from "@/components/checkout/roblox-account-check";
import { SubmitError } from "@/components/checkout/submit-error";
import { ItemPicker } from "@/components/limited/item-picker";
import { LimitedImage } from "@/components/limited/limited-image";
import { TradeTerms } from "@/components/limited/trade-terms";
import { TradeWindow } from "@/components/limited/trade-window";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { Button } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { StoreClosedNotice } from "@/components/ui/store-closed-notice";
import { acceptsAmount, defaultPaymentId } from "@/data/payments";
import { formatIDR } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import {
  acceptsTradeTerms,
  LIMITED_NOTE_MAX,
  limitedState,
  type LimitedCatalog,
  type LimitedHolds,
  type TradeTerm,
} from "@/lib/limited-catalog";
import { orderService } from "@/lib/orders/service";
import type { Order, OrderFailure } from "@/lib/orders/types";
import { useCheckoutPayments } from "@/lib/use-checkout-payments";
import { cn } from "@/lib/utils";
import {
  LIMITS,
  normalizeWhatsapp,
  sanitizeUsername,
  validateOrder,
  type OrderErrorCode,
  type OrderErrors,
} from "@/lib/validation";

const emptyDraft = {
  itemId: "",
  terms: [] as TradeTerm[],
  account: "",
  confirmedAccount: false,
  whatsapp: "",
  note: "",
  paymentId: defaultPaymentId,
};

/**
 * Limited items (/limited): pick an item → tick the trade requirements → Roblox account + WhatsApp →
 * payment. The trade window next to it shows both sides of the trade and doubles as the summary.
 */
export function LimitedPanel({ catalog, holds }: { catalog: LimitedCatalog; holds: LimitedHolds }) {
  const { dict } = useI18n();
  const t = dict.limited;
  const c = dict.checkout;
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();

  const { storeOpen } = useStoreSettings();
  const [draft, setDraft] = useState(emptyDraft);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [submitError, setSubmitError] = useState<OrderFailure | null>(null);
  const [serverFields, setServerFields] = useState<OrderErrors>({});
  const [closedMeanwhile, setClosedMeanwhile] = useState(false);
  const [acceptedPreorder, setAcceptedPreorder] = useState(false);

  const update = (patch: Partial<typeof draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setServerFields({});
  };

  // Taken by someone else meanwhile = nothing picked.
  const item = catalog.items.find((entry) => entry.id === draft.itemId && limitedState(entry, holds) === "available");
  const payments = useCheckoutPayments();
  const payment = payments.find((entry) => entry.id === draft.paymentId && acceptsAmount(entry, item?.price ?? 0));
  const validate = () =>
    validateOrder("trade", item ? [item.id] : [], {
      ...draft,
      optionId: draft.itemId,
      paymentId: payment?.id ?? "",
    });
  const errors: OrderErrors = touched ? { ...validate(), ...serverFields } : {};
  const errorText = (code?: OrderErrorCode) => (code ? c.errors[code] : undefined);
  const termsOk = acceptsTradeTerms(draft.terms);
  const total = item ? item.price + (payment?.fee ?? 0) : null;
  const preorder = !storeOpen || closedMeanwhile;
  const empty = catalog.items.length === 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    flushSync(() => setTouched(true));
    setSubmitError(null);
    const whatsapp = normalizeWhatsapp(draft.whatsapp);
    const invalid = Object.keys(validate()).length > 0 || !termsOk || (preorder && !acceptedPreorder);
    if (invalid || !item || !payment || !whatsapp) {
      const firstInvalid = formRef.current?.querySelector<HTMLElement>("[aria-invalid='true'], [data-invalid='true']");
      firstInvalid?.focus({ preventScroll: true });
      firstInvalid?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setSubmitting(true);
    try {
      const created = await orderService.createLimitedOrder({
        itemId: item.id,
        account: draft.account,
        whatsapp,
        paymentId: payment.id,
        confirmedAccount: draft.confirmedAccount,
        terms: draft.terms,
        note: draft.note,
        acceptedPreorder: preorder && acceptedPreorder,
      });
      if (!created.ok) {
        if (created.error === "storeClosed") setClosedMeanwhile(true);
        if (created.error === "invalid" && created.fields) setServerFields(created.fields as OrderErrors);
        setSubmitError(created.error);
        return;
      }
      setOrder(created.order);
      document.getElementById("limited-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    setOrder(null);
    setSubmitError(null);
    setTouched(false);
    setAcceptedPreorder(false);
    // Same buyer, next item: the requirements are about the account and are confirmed again.
    setDraft((prev) => ({ ...emptyDraft, account: prev.account, whatsapp: prev.whatsapp }));
  };

  return (
    <section id="limited-panel" aria-labelledby="limited-panel-title" className="relative scroll-mt-20">
      <Container>
        <SectionHeading
          as="h1"
          id="limited-panel-title"
          eyebrow={t.eyebrow}
          title={
            <>
              {t.titleStart} <span className="text-highlight">{t.titleHighlight}</span>
            </>
          }
          description={t.description}
        />

        <Reveal className="mt-10 overflow-clip rounded-[2rem] border border-brand-100 bg-white shadow-xl shadow-brand-900/5">
          <AnimatePresence mode="wait" initial={false}>
            {order ? (
              <OrderSuccess key="success" order={order} onDone={reset} doneLabel={t.newOrder} />
            ) : (
              <m.div
                key="form"
                exit={{ opacity: 0, y: -12 }}
                className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_23rem]"
              >
                <form
                  ref={formRef}
                  id={formId}
                  onSubmit={handleSubmit}
                  noValidate
                  className="grid grid-cols-[minmax(0,1fr)] content-start gap-8 p-5 sm:p-8"
                >
                  <StoreClosedNotice show={closedMeanwhile} />

                  <Step
                    number={1}
                    title={t.steps.item}
                    error={errors.option ? t.pickItem : undefined}
                    aside={empty ? undefined : t.oneCopy}
                  >
                    <ItemPicker
                      items={catalog.items}
                      holds={holds}
                      value={draft.itemId}
                      onChange={(itemId) => update({ itemId })}
                      invalid={Boolean(errors.option)}
                    />
                  </Step>

                  <Step number={2} title={t.steps.trade}>
                    <TradeWindow item={item} small={catalog.small} empty={empty} className="mb-5 lg:hidden" />
                    <TradeTerms
                      accepted={draft.terms}
                      onChange={(terms) => update({ terms })}
                      small={catalog.small}
                      invalid={touched && !termsOk}
                      readOnly={empty}
                    />
                  </Step>

                  {!empty ? (
                    <>
                      <Step number={3} title={t.steps.account}>
                        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                          <div className="min-w-0">
                            <Field
                              label={c.username.label}
                              error={errorText(errors.account)}
                              hint={
                                <>
                                  <UserCheck className="size-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                                  {t.username}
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
                                  onChange={(event) =>
                                    update({ account: sanitizeUsername(event.target.value), confirmedAccount: false })
                                  }
                                  className={inputClass(Boolean(errors.account))}
                                />
                              )}
                            </Field>
                            {!errors.account ? (
                              <RobloxAccountCheck
                                username={draft.account}
                                confirmed={draft.confirmedAccount}
                                onConfirmedChange={(confirmedAccount) => update({ confirmedAccount })}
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
                                onChange={(whatsapp) => update({ whatsapp })}
                                invalid={Boolean(errors.whatsapp)}
                              />
                            )}
                          </Field>
                          <div className="sm:col-span-2">
                            <Field label={t.note.label} hint={t.note.hint}>
                              {(props) => (
                                <textarea
                                  {...props}
                                  rows={3}
                                  maxLength={LIMITED_NOTE_MAX}
                                  placeholder={t.note.placeholder}
                                  value={draft.note}
                                  onChange={(event) => update({ note: event.target.value })}
                                  className={cn(inputClass(false), "block h-auto resize-y py-3")}
                                />
                              )}
                            </Field>
                          </div>
                        </div>
                      </Step>

                      <Step number={4} title={t.steps.payment} error={errorText(errors.payment)}>
                        <PaymentPicker
                          name="limited-payment"
                          value={draft.paymentId}
                          onChange={(paymentId) => update({ paymentId })}
                          price={item?.price ?? null}
                          invalid={Boolean(errors.payment)}
                          noOther={t.noPayment}
                        />
                      </Step>
                      {preorder ? (
                        <PreorderConsent
                          checked={acceptedPreorder}
                          onChange={setAcceptedPreorder}
                          invalid={touched && !acceptedPreorder}
                        />
                      ) : null}
                    </>
                  ) : null}
                </form>

                {/* Trade window + summary: sticky on desktop */}
                <aside className="hidden border-l border-brand-100 p-6 lg:block">
                  <div className="sticky top-24">
                    <h2 className="mb-3 font-semibold text-ink-900">{t.window.title}</h2>
                    <TradeWindow item={item} small={catalog.small} empty={empty} />
                    {!empty ? (
                      <>
                        <dl className="mt-5 grid gap-3 text-sm">
                          <SummaryRow label={c.summary.username} value={draft.account || "—"} />
                          <SummaryRow label={c.summary.price} value={item ? formatIDR(item.price) : "—"} />
                          <SummaryRow label={t.steps.payment} value={payment?.name ?? "—"} />
                        </dl>
                        <div className="mt-4 flex items-end justify-between gap-3 border-t border-dashed border-brand-200 pt-4">
                          <span className="text-sm font-medium text-ink-700">{c.summary.total}</span>
                          <Total value={total} />
                        </div>
                        <SubmitError message={submitError ? c.submitErrors[submitError] : null} className="mt-4" />
                        <Button type="submit" form={formId} size="lg" className="mt-5 w-full" disabled={submitting}>
                          {submitting ? c.processing : preorder ? dict.preorder.buy : t.buy}
                        </Button>
                        <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-ink-500">
                          <ShieldCheck className="size-4 text-brand-600" aria-hidden="true" />
                          {c.secure}
                        </p>
                      </>
                    ) : null}
                  </div>
                </aside>

                {/* Sticky bottom bar on phone / tablet */}
                {!empty ? (
                  <div className="sticky bottom-0 z-10 border-t border-brand-100 bg-white/95 p-4 backdrop-blur lg:hidden">
                    <SubmitError message={submitError ? c.submitErrors[submitError] : null} className="mb-3" />
                    <div className="flex items-center gap-3">
                      {item ? <LimitedImage image={item.image} className="size-12" /> : null}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs text-ink-500">{item?.name ?? t.window.pick}</p>
                        <Total value={total} small />
                      </div>
                      <Button type="submit" form={formId} disabled={submitting}>
                        {submitting ? c.processing : preorder ? dict.preorder.buy : c.buyNow}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </m.div>
            )}
          </AnimatePresence>
        </Reveal>
      </Container>
    </section>
  );
}

function Total({ value, small = false }: { value: number | null; small?: boolean }) {
  return (
    <span
      aria-live="polite"
      className={cn("block font-extrabold text-ink-900 tabular-nums", small ? "text-lg" : "text-2xl")}
    >
      <m.span key={value ?? "none"} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="block">
        {value !== null ? formatIDR(value) : "—"}
      </m.span>
    </span>
  );
}
