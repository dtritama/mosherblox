"use client";

import { AnimatePresence, m } from "motion/react";
import { ArrowLeft, ShieldCheck, UserCheck } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useId, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from "react";
import { flushSync } from "react-dom";

import { EditableText, useContentEdit } from "@/components/content-edit/edit-mode";
import { Field, inputClass, Step, SummaryRow } from "@/components/checkout/form-parts";
import { OrderSuccess } from "@/components/checkout/order-success";
import { PaymentPicker } from "@/components/checkout/payment-picker";
import { PhoneInput } from "@/components/checkout/phone-input";
import { PreorderConsent } from "@/components/checkout/preorder";
import { RobloxAccountCheck } from "@/components/checkout/roblox-account-check";
import { SubmitError } from "@/components/checkout/submit-error";
import { FreeTradeNote } from "@/components/limited/free-trade-note";
import { isPlainClick, ItemGrid, limitedCardId, NoItems } from "@/components/limited/item-grid";
import { LimitedImage } from "@/components/limited/limited-image";
import { TradeTerms } from "@/components/limited/trade-terms";
import { TradeWindow } from "@/components/limited/trade-window";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { Button } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import { RobuxIcon } from "@/components/ui/robux-icon";
import { SectionHeading } from "@/components/ui/section-heading";
import { StoreClosedNotice } from "@/components/ui/store-closed-notice";
import { acceptsAmount, defaultPaymentId } from "@/data/payments";
import { localeHref } from "@/i18n/config";
import { formatIDR, formatNumber, interpolate } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import {
  acceptsTradeTerms,
  LIMITED_NOTE_MAX,
  limitedLeft,
  limitedState,
  type LimitedCatalog,
  type LimitedHolds,
  type LimitedItem,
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

/** `/limited?item=<id>`: the order steps of one item. */
const ITEM_PARAM = "item";
/** `?item=preview`: the content editor shows the steps with the first item, whatever its stock. */
const PREVIEW_ITEM = "preview";

const emptyDraft = {
  terms: [] as TradeTerm[],
  account: "",
  confirmedAccount: false,
  whatsapp: "",
  note: "",
  paymentId: defaultPaymentId,
};

/**
 * Limited items (/limited): cards first; a card opens that item's order steps: trade requirements →
 * Roblox account + WhatsApp → payment. The open item is in the address (`?item=`), so Back returns to
 * the cards and an item can be shared. The trade window next to the steps doubles as the summary.
 */
export function LimitedPanel(props: { catalog: LimitedCatalog; holds: LimitedHolds }) {
  return <LimitedView {...props} itemId={useSearchParams().get(ITEM_PARAM)} />;
}

/** Also the prerendered page (without an item) while the address is being read. */
export function LimitedView({
  catalog,
  holds,
  itemId,
}: {
  catalog: LimitedCatalog;
  holds: LimitedHolds;
  itemId: string | null;
}) {
  const { locale, dict } = useI18n();
  const t = dict.limited;
  const c = dict.checkout;
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  /** The card that was opened and how far the page was scrolled, for the way back. */
  const cameFrom = useRef({ itemId: "", scrollY: 0 });

  const { storeOpen } = useStoreSettings();
  const [draft, setDraft] = useState(emptyDraft);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ itemId: string; order: Order } | null>(null);
  const [submitError, setSubmitError] = useState<OrderFailure | null>(null);
  const [serverFields, setServerFields] = useState<OrderErrors>({});
  const [closedMeanwhile, setClosedMeanwhile] = useState(false);
  const [acceptedPreorder, setAcceptedPreorder] = useState(false);

  const update = (patch: Partial<typeof draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setServerFields({});
  };

  // Taken by someone else meanwhile = nothing picked.
  const { editing } = useContentEdit();
  const item =
    editing && itemId === PREVIEW_ITEM
      ? catalog.items[0]
      : catalog.items.find((entry) => entry.id === itemId && limitedState(entry, holds) === "available");
  const payments = useCheckoutPayments();
  const payment = payments.find((entry) => entry.id === draft.paymentId && acceptsAmount(entry, item?.price ?? 0));
  const validate = () =>
    validateOrder("trade", item ? [item.id] : [], {
      ...draft,
      optionId: item?.id ?? "",
      paymentId: payment?.id ?? "",
    });
  const errors: OrderErrors = touched ? { ...validate(), ...serverFields } : {};
  const errorText = (code?: OrderErrorCode) => (code ? c.errors[code] : undefined);
  const termsOk = acceptsTradeTerms(draft.terms);
  const total = item ? item.price + (payment?.fee ?? 0) : null;
  const preorder = !storeOpen || closedMeanwhile;
  const empty = catalog.items.length === 0;
  const order = done && done.itemId === itemId ? done.order : null;
  const showPanel = Boolean(order || item || empty);
  /** Opened from an old link, or the last copy went to someone else while ordering. */
  const itemGone = Boolean(itemId) && !showPanel;
  const pageHref = localeHref(locale, "/limited");
  const itemHref = (id: string) => `${pageHref}?${ITEM_PARAM}=${encodeURIComponent(id)}`;

  // Cards ↔ steps is a page change to the buyer: start at the top, and come back to the same card.
  const openId = showPanel ? itemId : null;
  const lastOpenId = useRef(openId);
  useLayoutEffect(() => {
    if (lastOpenId.current === openId) return;
    lastOpenId.current = openId;
    const back = cameFrom.current;
    window.scrollTo({ top: openId || itemGone ? 0 : back.scrollY, behavior: "instant" });
    const target = openId ? titleRef.current : document.getElementById(limitedCardId(back.itemId));
    target?.focus({ preventScroll: true });
  }, [openId, itemGone]);

  const openItem = (id: string) => {
    cameFrom.current = { itemId: id, scrollY: window.scrollY };
    setDone(null);
    setTouched(false);
    setSubmitError(null);
    setServerFields({});
    window.history.pushState(null, "", itemHref(id));
  };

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
      setDone({ itemId: item.id, order: created.order });
      document.getElementById("limited-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } finally {
      setSubmitting(false);
    }
  };

  const reset = () => {
    cameFrom.current = { itemId: "", scrollY: 0 };
    window.history.replaceState(null, "", pageHref);
    setDone(null);
    setSubmitError(null);
    setTouched(false);
    setAcceptedPreorder(false);
    // Same buyer, next item: the requirements are about the account and are confirmed again.
    setDraft((prev) => ({ ...emptyDraft, account: prev.account, whatsapp: prev.whatsapp }));
  };

  return (
    <section aria-labelledby="limited-title" className="relative">
      <Container>
        {item || order ? (
          <a
            href={pageHref}
            onClick={(event) => {
              if (!isPlainClick(event)) return;
              event.preventDefault();
              if (order) reset();
              else window.history.pushState(null, "", pageHref);
            }}
            className="mb-3 inline-flex min-h-11 items-center gap-2 rounded-xl text-sm font-semibold text-ink-700 transition-colors hover:text-ink-900"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <EditableText path="limited.allItems" />
          </a>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_25rem] lg:items-center lg:gap-10">
            <SectionHeading
              as="h1"
              id="limited-title"
              eyebrow={t.eyebrow}
              title={
                <>
                  <EditableText path="limited.titleStart" />{" "}
                  <span className="text-highlight">
                    <EditableText path="limited.titleHighlight" />
                  </span>
                </>
              }
              description={<EditableText path="limited.description" />}
            />
            <FreeTradeNote newTab={dict.contact.newTab} />
          </div>
        )}

        {/* Hidden, not removed: search and sorting are still there on the way back. */}
        {!empty ? (
          <div hidden={showPanel} className="mt-8 lg:mt-10">
            {itemGone ? (
              <p role="alert" className="mb-5 rounded-2xl bg-blush-100 px-4 py-3 text-sm font-medium text-ink-900">
                {c.submitErrors.itemTaken}
              </p>
            ) : null}
            <ItemGrid items={catalog.items} holds={holds} itemHref={itemHref} onOpen={openItem} />
          </div>
        ) : null}

        {/* Always in the page: the back-to-top button watches this id for the buy bar. */}
        <div
          id="limited-panel"
          hidden={!showPanel}
          className={cn(
            "scroll-mt-20 overflow-clip rounded-[2rem] border border-brand-100 bg-white shadow-xl shadow-brand-900/5",
            empty && "mt-10",
          )}
        >
          <AnimatePresence mode="wait" initial={false}>
            {order ? (
              <div key="success">
                <h1 id="limited-title" className="sr-only">
                  {order.item[locale]}
                </h1>
                <OrderSuccess order={order} onDone={reset} doneLabel={t.newOrder} />
              </div>
            ) : showPanel ? (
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

                  {item ? <ChosenItem item={item} left={limitedLeft(item, holds)} titleRef={titleRef} /> : <NoItems />}

                  <Step number={1} title={<EditableText path="limited.steps.trade" />}>
                    <TradeWindow item={item} small={catalog.small} className="mb-5 lg:hidden" />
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
                      <Step number={2} title={<EditableText path="limited.steps.account" />}>
                        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
                          <div className="min-w-0">
                            <Field
                              label={c.username.label}
                              error={errorText(errors.account)}
                              hint={
                                <>
                                  <UserCheck className="size-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                                  <EditableText path="limited.username" />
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

                      <Step
                        number={3}
                        title={<EditableText path="limited.steps.payment" />}
                        error={errorText(errors.payment)}
                      >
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
                    <h2 className="mb-3 font-semibold text-ink-900">
                      <EditableText path="limited.window.title" />
                    </h2>
                    <TradeWindow item={item} small={catalog.small} />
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
                        <p className="truncate text-xs text-ink-500">{item?.name}</p>
                        <Total value={total} small />
                      </div>
                      <Button type="submit" form={formId} disabled={submitting}>
                        {submitting ? c.processing : preorder ? dict.preorder.buy : c.buyNow}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </m.div>
            ) : null}
          </AnimatePresence>
        </div>
      </Container>
    </section>
  );
}

/** The item being ordered, at the top of its steps. */
function ChosenItem({ item, left, titleRef }: { item: LimitedItem; left: number; titleRef: Ref<HTMLHeadingElement> }) {
  const { locale, dict } = useI18n();
  const t = dict.limited;
  return (
    <div className="flex items-center gap-4 sm:gap-5">
      <LimitedImage image={item.image} className="size-24 rounded-2xl sm:size-32" />
      <div className="min-w-0 flex-1">
        <h1
          ref={titleRef}
          id="limited-title"
          tabIndex={-1}
          className="text-xl leading-tight font-bold break-words text-ink-900 outline-none sm:text-2xl"
        >
          {item.name}
        </h1>
        <p className="mt-1 flex items-center gap-1 text-sm text-ink-500 tabular-nums">
          <RobuxIcon className="size-4" aria-hidden="true" />
          <span className="sr-only">{interpolate(t.value, { amount: formatNumber(item.robux, locale) })}</span>
          <span aria-hidden="true">{formatNumber(item.robux, locale)}</span>
        </p>
        <p className="mt-2 flex flex-wrap items-baseline gap-x-3">
          <span className="text-xl font-extrabold text-ink-900 tabular-nums sm:text-2xl">{formatIDR(item.price)}</span>
          <span className="text-sm font-medium text-ink-500 tabular-nums">
            {interpolate(t.stock, { count: formatNumber(left, locale) })}
          </span>
        </p>
        {/* The wait is part of the deal: also here, for buyers who come by a link. */}
        {item.tag === "po-2-4" ? (
          <p className="mt-2 w-fit rounded-full bg-blush-500 px-2.5 py-0.5 text-xs font-bold text-snow">
            {t.tags[item.tag]}
          </p>
        ) : null}
      </div>
    </div>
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
