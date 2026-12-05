"use client";

import { Check, Copy, ExternalLink, Eye, EyeOff } from "lucide-react";
import { useState } from "react";

import { adminCopy } from "@/app/admin/copy";
import { interpolate } from "@/i18n/format";
import { cn } from "@/lib/utils";

const t = adminCopy.plusLogin;

/**
 * The buyer's Roblox login on a paid Roblox Plus order (decrypted on the server for this admin
 * page only). The password stays hidden until "Tampilkan"; everything can be copied.
 */
export function PlusLogin({
  orderId,
  username,
  password,
  backupCodes,
  hasImage,
}: {
  orderId: string;
  username: string;
  password: string;
  backupCodes: string[];
  hasImage: boolean;
}) {
  const [show, setShow] = useState(false);

  return (
    <div className="grid gap-4">
      <dl className="grid gap-3">
        <Item label={t.username} value={username} />
        <div>
          <dt className="text-sm text-ink-500">{t.password}</dt>
          <dd className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-xl bg-brand-50 px-3 py-2 font-mono text-sm text-ink-900">
              {show ? password : "•".repeat(Math.min(password.length, 16))}
            </code>
            <button
              type="button"
              onClick={() => setShow((value) => !value)}
              aria-pressed={show}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-brand-200 px-3 text-xs font-semibold text-ink-900 transition-colors hover:border-brand-400"
            >
              {show ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
              {show ? t.hide : t.show}
            </button>
            <CopyButton value={password} what={t.password} />
          </dd>
        </div>
        <div>
          <dt className="text-sm text-ink-500">{t.codes}</dt>
          <dd className="mt-1">
            {backupCodes.length > 0 ? (
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {backupCodes.map((code, index) => (
                  <li key={index} className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-xl bg-brand-50 px-3 py-2 font-mono text-sm tracking-wider text-ink-900">
                      {code}
                    </code>
                    <CopyButton value={code} what={`${t.codes} ${index + 1}`} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-700">{t.noCodes}</p>
            )}
          </dd>
        </div>
      </dl>
      {hasImage ? (
        <div>
          <h3 className="text-sm text-ink-500">{t.photo}</h3>
          <a
            href={`/admin/order-logins/${orderId}`}
            target="_blank"
            rel="noopener"
            className="group mt-2 block w-full max-w-xs overflow-hidden rounded-2xl border border-brand-100"
          >
            {/* Admin-only, no-store route; next/image can't fetch it (needs the session cookie). */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/admin/order-logins/${orderId}`}
              alt={interpolate(t.photoAlt, { id: orderId })}
              className="max-h-80 w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
            />
            <span className="flex items-center justify-center gap-1.5 border-t border-brand-100 bg-brand-50 py-2 text-xs font-semibold text-ink-700">
              {t.openPhoto}
              <ExternalLink className="size-3.5" aria-hidden="true" />
            </span>
          </a>
        </div>
      ) : null}
      <p className="rounded-xl bg-blush-50 px-3 py-2.5 text-xs text-blush-900">{t.note}</p>
    </div>
  );
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-sm text-ink-500">{label}</dt>
      <dd className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl bg-brand-50 px-3 py-2 font-mono text-sm text-ink-900">
          {value}
        </code>
        <CopyButton value={value} what={label} />
      </dd>
    </div>
  );
}

function CopyButton({ value, what }: { value: string; what: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={interpolate(t.copyLabel, { what })}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          // Clipboard blocked: the value is on screen to copy by hand.
        }
      }}
      className={cn(
        "grid size-10 shrink-0 place-items-center rounded-xl border transition-colors",
        copied ? "border-brand-500 bg-brand-400 text-coal" : "border-brand-200 text-ink-700 hover:border-brand-400",
      )}
    >
      {copied ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
    </button>
  );
}
