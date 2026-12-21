"use client";

import { useState } from "react";
import {
  buildDelegatePreview,
  parseAllowlist,
  MAX_ALLOWED_RECIPIENTS,
  type DelegateField,
  type DelegateForm,
  type DelegatePreview,
} from "@/lib/wallet/delegate-policy";

type Inputs = Record<DelegateField, string>;

const INITIAL: Inputs = {
  owner: "",
  delegate: "",
  maxSingle: "5",
  dailyLimit: "20",
  expiresAt: "",
  allowlist: "",
};

/** What `delegated_send` enforces on-chain after this authorization. */
const INVARIANTS = [
  "Only the owner can authorize or revoke a delegate.",
  "Each delegated transfer needs the delegate's own signature.",
  "Transfers are refused while the contract is paused or the owner is frozen.",
  "Both the delegate caps and the owner's spend policy caps apply.",
  "Spending also needs a USDC SAC allowance from the owner to this contract.",
  `An allowlist holds at most ${MAX_ALLOWED_RECIPIENTS} recipients; empty means any recipient.`,
];

export function DelegatePolicyPanel({
  contractId,
  connectedAddress,
}: {
  contractId: string;
  connectedAddress: string;
}) {
  const [inputs, setInputs] = useState<Inputs>(INITIAL);
  const [preview, setPreview] = useState<DelegatePreview | null>(null);

  const owner = inputs.owner || connectedAddress;
  const recipientCount = parseAllowlist(inputs.allowlist).length;
  const overCeiling = recipientCount > MAX_ALLOWED_RECIPIENTS;
  const errors = preview && !preview.ok ? preview.errors : {};

  function update(field: DelegateField, value: string) {
    setInputs((prev) => ({ ...prev, [field]: value }));
    // A preview must never describe values that are no longer on screen.
    setPreview(null);
  }

  function build() {
    const form: DelegateForm = {
      ...inputs,
      owner,
      // datetime-local is read in the viewer's time zone.
      expiresAt: inputs.expiresAt
        ? Math.floor(new Date(inputs.expiresAt).getTime() / 1000)
        : 0,
    };
    setPreview(buildDelegatePreview(form, contractId, Math.floor(Date.now() / 1000)));
  }

  function field(name: DelegateField, label: string, type: string, placeholder: string) {
    return (
      <label className="block">
        <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">
          {label}
        </span>
        <input
          type={type}
          value={name === "owner" ? owner : inputs[name]}
          onChange={(e) => update(name, e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          aria-invalid={Boolean(errors[name])}
          className="mt-1.5 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 font-mono text-xs text-ink-900 outline-none focus:border-blue-600"
        />
        {errors[name] && (
          <span className="mt-1 block text-xs font-medium text-red-600">{errors[name]}</span>
        )}
      </label>
    );
  }

  return (
    <section className="mt-6 rounded-3xl border border-ink-900/10 bg-white/90 p-6 shadow-xs">
      <h2 className="text-base font-semibold text-ink-900">
        CAP-71 Delegated Policy Builder (preview)
      </h2>
      <p className="mt-0.5 text-xs text-ink-600">
        Configure a bounded delegate and inspect the exact{" "}
        <code>authorize_delegate</code> arguments for the Testnet{" "}
        <code>tella-policy</code> contract. Nothing is signed or submitted.
      </p>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {field("owner", "Owner address", "text", "G...")}
        {field("delegate", "Delegate address", "text", "G...")}
        {field("maxSingle", "Single-transfer cap (USDC)", "text", "5")}
        {field("dailyLimit", "Rolling 24h cap (USDC)", "text", "20")}
        {field("expiresAt", "Expires (empty = never)", "datetime-local", "")}
        <label className="block">
          <span className="text-xs font-semibold uppercase tracking-wider text-ink-500">
            Allowlist ({recipientCount}/{MAX_ALLOWED_RECIPIENTS})
          </span>
          <textarea
            rows={3}
            value={inputs.allowlist}
            onChange={(e) => update("allowlist", e.target.value)}
            placeholder="One G... address per line; empty = any recipient"
            spellCheck={false}
            aria-invalid={overCeiling || Boolean(errors.allowlist)}
            className="mt-1.5 w-full rounded-xl border border-ink-900/15 bg-surface-50 px-3.5 py-2.5 font-mono text-xs text-ink-900 outline-none focus:border-blue-600"
          />
          {(overCeiling || errors.allowlist) && (
            <span className="mt-1 block text-xs font-medium text-red-600">
              {errors.allowlist ??
                `At most ${MAX_ALLOWED_RECIPIENTS} recipients are allowed on-chain.`}
            </span>
          )}
        </label>
      </div>

      <button
        type="button"
        onClick={build}
        disabled={overCeiling}
        className="mt-4 rounded-full bg-ink-900 px-4 py-2 text-xs font-semibold text-white transition hover:bg-ink-800 disabled:opacity-60"
      >
        Build arguments
      </button>

      {preview?.ok && (
        <div className="mt-4 space-y-3">
          {preview.args.map((arg) => (
            <div
              key={arg.name}
              className="rounded-2xl border border-ink-900/10 bg-surface-50 p-3.5 text-xs"
            >
              <p className="font-semibold text-ink-900">
                {arg.name}: <span className="text-ink-500">{arg.type}</span>
              </p>
              <p className="mt-1 break-all font-mono text-ink-800">{arg.value}</p>
              <p className="mt-1 break-all font-mono text-[11px] text-ink-500">
                XDR {arg.xdr}
              </p>
            </div>
          ))}
          <div className="rounded-2xl bg-ink-900 p-4 text-xs">
            <p className="font-semibold uppercase tracking-wider text-surface-50/70">
              InvokeHostFunction operation XDR
            </p>
            <p className="mt-2 break-all font-mono text-emerald-300">
              {preview.operationXdr}
            </p>
          </div>
        </div>
      )}

      <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-ink-700">
        {INVARIANTS.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
