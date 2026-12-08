"use client";

import { AnimatePresence, m } from "motion/react";
import { Lock, ShieldCheck, X, Zap } from "lucide-react";
import Image from "next/image";
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { Field, inputClass, Step, SummaryRow } from "@/components/checkout/form-parts";
import { OrderSuccess } from "@/components/checkout/order-success";
import { PaymentPicker } from "@/components/checkout/payment-picker";
import { PreorderConsent } from "@/components/checkout/preorder";
import { RobloxAccountCheck } from "@/components/checkout/roblox-account-check";
import { PhoneInput } from "@/components/checkout/phone-input";
import { SubmitError } from "@/components/checkout/submit-error";
import { useStoreSettings } from "@/components/providers/settings-provider";
import { StoreClosedNotice } from "@/components/ui/store-closed-notice";
import { Button } from "@/components/ui/button";
import { ProductArt } from "@/components/ui/product-art";
import { acceptsAmount, defaultPaymentId } from "@/data/payments";
import { useDialogA11y } from "@/hooks/use-dialog-a11y";
import { formatIDR } from "@/i18n/format";
import { useI18n } from "@/i18n/i18n-provider";
import { orderService } from "@/lib/orders/service";
import type { Order, OrderFailure } from "@/lib/orders/types";
import { cn, discountPercent } from "@/lib/utils";
import { useCheckoutPayments } from "@/lib/use-checkout-payments";
import {
  LIMITS,
  getAccountFieldType,
  normalizeWhatsapp,
  sanitizeEmail,
  sanitizeUsername,
  validateOrder,
  type OrderDraft,
  type OrderErrorCode,
  type OrderErrors,
} from "@/lib/validation";
import type { Product } from "@/types";

interface TopUpDialogProps {
  product: Product;
  initialOptionId?: string;
  onClose: () => void;
}

export function TopUpDialog({ product, initialOptionId, onClose }: TopUpDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const formId = useId();
  useDialogA11y(panelRef, onClose);

  const { locale, dict } = useI18n();
  const t = dict.checkout;
  const field = t.accountFields[product.delivery];
  const isEmail = getAccountFieldType(product.delivery) === "email";
  const errorText = (code?: OrderErrorCode) => (code ? t.errors[code] : undefined);
  const optionIds = useMemo(() => product.options.map((option) => option.id), [product]);

  const [draft, setDraft] = useState<OrderDraft>({
    account: "",
    whatsapp: "",
    optionId: initialOptionId ?? "",
    paymentId: defaultPaymentId,
    confirmedAccount: false,
  });
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [submitError, setSubmitError] = useState<OrderFailure | null>(null);
  // Closed = the order is a pre-order the buyer has to agree to.
  const [closedMeanwhile, setClosedMeanwhile] = useState(false);
  const [acceptedPreorder, setAcceptedPreorder] = useState(false);

  const { soldOut, storeOpen } = useStoreSettings();
  const preorder = !storeOpen || closedMeanwhile;
  const isSoldOut = soldOut.products.includes(product.slug);
  const option = product.options.find((item) => item.id === draft.optionId);
  const payments = useCheckoutPayments();
  // Picked earlier but too expensive for it now (QRIS limit) = nothing picked.
  const payment = payments.find((item) => item.id === draft.paymentId && acceptsAmount(item, option?.price ?? 0));
  const paymentId = payment?.id ?? "";
  const errors: OrderErrors = useMemo(
    () => (touched ? validateOrder(product.delivery, optionIds, { ...draft, paymentId }) : {}),
    [touched, product.delivery, optionIds, draft, paymentId],
  );
  const total = option ? option.price + (payment?.fee ?? 0) : 0;

  const update = <K extends keyof OrderDraft>(key: K, value: OrderDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Rendered at once, so the first invalid field can be found and focused below.
    flushSync(() => setTouched(true));
    const result = validateOrder(product.delivery, optionIds, { ...draft, paymentId });
    const whatsapp = normalizeWhatsapp(draft.whatsapp);
    setSubmitError(null);
    if (isSoldOut) {
      setSubmitError("soldOut");
      return;
    }
    if (Object.keys(result).length > 0 || (preorder && !acceptedPreorder) || !option || !payment || !whatsapp) {
      const firstInvalid = panelRef.current?.querySelector<HTMLElement>("[aria-invalid='true']");
      firstInvalid?.focus({ preventScroll: true });
      firstInvalid?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setSubmitting(true);
    try {
      // Only the choices are sent: the server validates them again and computes the price itself.
      const created = await orderService.createProductOrder({
        productSlug: product.slug,
        optionId: option.id,
        account: draft.account,
        whatsapp,
        paymentId: payment.id,
        confirmedAccount: draft.confirmedAccount,
        acceptedPreorder: preorder && acceptedPreorder,
      });
      if (created.ok) setOrder(created.order);
      else {
        if (created.error === "storeClosed") setClosedMeanwhile(true);
        setSubmitError(created.error);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-70 flex items-end justify-center sm:items-center sm:p-6">
      <m.div
        aria-hidden="true"
        onClick={onClose}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25 }}
        className="absolute inset-0 bg-coal/50 backdrop-blur-sm"
      />

      <m.div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={{ opacity: 0, y: 60, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 40, scale: 0.97 }}
        transition={{ type: "spring", stiffness: 320, damping: 32 }}
        className="relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl outline-none sm:max-w-4xl sm:rounded-3xl"
      >
        {/* Header */}
        <div className="relative flex items-center gap-4 border-b border-brand-100 bg-linear-to-r from-brand-50 to-white p-4 sm:p-5">
          <ProductArt
            icon={product.icon}
            image={product.image}
            accent={product.accent}
            className="grid size-14 shrink-0 place-items-center rounded-2xl"
            iconClassName="relative size-7 text-snow"
          />
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-lg font-bold text-ink-900 sm:text-xl">
              {product.name}
            </h2>
            <p className="truncate text-sm text-ink-500">{product.subtitle[locale]}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.common.close}
            className="grid size-10 place-items-center rounded-xl text-ink-500 transition-colors hover:bg-brand-50 hover:text-ink-900"
          >
            <X className="size-5" />
          </button>
        </div>

        <AnimatePresence mode="wait" initial={false}>
          {order ? (
            <div key="success" className="overflow-y-auto">
              <OrderSuccess order={order} onDone={onClose} />
            </div>
          ) : (
            <m.div
              key="form"
              exit={{ opacity: 0, y: -12 }}
              className="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-y-auto lg:grid-cols-[minmax(0,1fr)_20rem]"
            >
              <form id={formId} onSubmit={handleSubmit} noValidate className="grid grid-cols-[minmax(0,1fr)] gap-6 p-4 sm:p-6">
                {/* First thing in the form, so nobody fills it in for nothing. */}
                <StoreClosedNotice show={closedMeanwhile} />
                {isSoldOut ? (
                  <p role="status" className="rounded-xl bg-ink-300/15 px-3 py-2.5 text-sm text-ink-700">
                    <strong className="font-semibold text-ink-900">{dict.common.soldOut}.</strong> {t.soldOutNotice}
                  </p>
                ) : null}
                <Step number={1} title={t.steps.account}>
                  <Field label={field.label} error={errorText(errors.account)}>
                    {(props) => (
                      <input
                        {...props}
                        data-autofocus
                        type={isEmail ? "email" : "text"}
                        inputMode={isEmail ? "email" : "text"}
                        autoComplete={isEmail ? "email" : "username"}
                        autoCapitalize="off"
                        spellCheck={false}
                        maxLength={isEmail ? LIMITS.emailMax : LIMITS.usernameMax}
                        placeholder={field.placeholder}
                        value={draft.account}
                        onChange={(e) =>
                          // A different username needs a fresh "ini akun saya" confirmation.
                          setDraft((prev) => ({
                            ...prev,
                            account: isEmail ? sanitizeEmail(e.target.value) : sanitizeUsername(e.target.value),
                            confirmedAccount: false,
                          }))
                        }
                        className={inputClass(Boolean(errors.account))}
                      />
                    )}
                  </Field>
                  {!isEmail && !errors.account ? (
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
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-500">
                    <Lock className="size-3.5 shrink-0 text-brand-600" aria-hidden="true" />
                    {field.hint}
                  </p>
                  <div className="mt-4">
                    <Field label={t.whatsapp.label} error={errorText(errors.whatsapp)} hint={t.whatsapp.hint}>
                      {(props) => (
                        <PhoneInput
                          control={props}
                          value={draft.whatsapp}
                          onChange={(v) => update("whatsapp", v)}
                          invalid={Boolean(errors.whatsapp)}
                        />
                      )}
                    </Field>
                  </div>
                </Step>

                <Step
                  number={2}
                  title={product.category === "gamepass" ? t.steps.gamepass : t.steps.amount}
                  error={errorText(errors.option)}
                >
                  <fieldset aria-invalid={Boolean(errors.option)} className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                    <legend className="sr-only">{t.amountLegend}</legend>
                    {product.options.map((item) => {
                      const selected = item.id === draft.optionId;
                      return (
                        <label
                          key={item.id}
                          className={cn(
                            "relative cursor-pointer rounded-2xl border-2 p-3 transition-[border-color,background-color,transform] duration-150 active:scale-[0.98] has-focus-visible:ring-2 has-focus-visible:ring-brand-400",
                            selected
                              ? "border-brand-500 bg-brand-50"
                              : "border-brand-100 bg-white hover:border-brand-300",
                          )}
                        >
                          <input
                            type="radio"
                            name="option"
                            value={item.id}
                            checked={selected}
                            onChange={() => update("optionId", item.id)}
                            className="sr-only"
                          />
                          {item.originalPrice ? (
                            <span className="absolute -top-2 right-2 rounded-full bg-blush-500 px-2 py-0.5 text-[10px] font-bold text-snow">
                              -{discountPercent(item.price, item.originalPrice)}%
                            </span>
                          ) : null}
                          {item.image ? (
                            <span className="relative mb-2 block size-10 overflow-hidden rounded-xl bg-brand-50">
                              <Image src={item.image} alt="" fill unoptimized className="object-cover" />
                            </span>
                          ) : null}
                          <span className="block text-sm leading-tight font-semibold text-ink-900">
                            {item.label[locale]}
                          </span>
                          <span className="mt-1 block text-sm font-bold text-brand-700">{formatIDR(item.price)}</span>
                          {item.originalPrice ? (
                            <span className="block text-xs text-ink-300 line-through">
                              {formatIDR(item.originalPrice)}
                            </span>
                          ) : null}
                        </label>
                      );
                    })}
                  </fieldset>
                </Step>

                <Step number={3} title={t.steps.payment} error={errorText(errors.payment)}>
                  <PaymentPicker
                    name="payment"
                    value={draft.paymentId}
                    onChange={(id) => update("paymentId", id)}
                    price={option?.price ?? null}
                    invalid={Boolean(errors.payment)}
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

              {/* Summary */}
              <aside className="border-t border-brand-100 bg-linear-to-b from-brand-50/70 to-white p-4 sm:p-6 lg:border-t-0 lg:border-l">
                <div className="lg:sticky lg:top-0">
                  <h3 className="text-sm font-semibold tracking-wider text-ink-500 uppercase dark:text-brand-600">
                    {t.summary.title}
                  </h3>
                  <dl className="mt-4 grid gap-3 text-sm">
                    <SummaryRow label={t.summary.product} value={product.name} />
                    <SummaryRow label={isEmail ? t.summary.email : t.summary.username} value={draft.account || "—"} />
                    <SummaryRow label={t.summary.whatsapp} value={draft.whatsapp || "—"} />
                    <SummaryRow label={t.summary.item} value={option?.label[locale] ?? "—"} />
                    <SummaryRow label={t.summary.price} value={option ? formatIDR(option.price) : "—"} />
                    <SummaryRow
                      label={t.summary.fee}
                      value={payment ? (payment.fee ? formatIDR(payment.fee) : dict.common.free) : "—"}
                    />
                  </dl>
                  <div className="mt-4 flex items-end justify-between border-t border-dashed border-brand-200 pt-4">
                    <span className="text-sm font-medium text-ink-700">{t.summary.total}</span>
                    <span aria-live="polite" className="text-2xl font-extrabold text-ink-900">
                      <m.span
                        key={total}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="block"
                      >
                        {formatIDR(total)}
                      </m.span>
                    </span>
                  </div>
                  <SubmitError message={submitError ? t.submitErrors[submitError] : null} className="mt-4" />
                  <Button
                    type="submit"
                    form={formId}
                    size="lg"
                    className="mt-5 w-full"
                    disabled={submitting || isSoldOut}
                  >
                    <Zap className="size-4" aria-hidden="true" />
                    {submitting ? t.processing : preorder ? dict.preorder.buy : t.buyNow}
                  </Button>
                  <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-ink-500">
                    <ShieldCheck className="size-4 text-brand-600" aria-hidden="true" />
                    {t.secure}
                  </p>
                </div>
              </aside>
            </m.div>
          )}
        </AnimatePresence>
      </m.div>
    </div>
  );
}
