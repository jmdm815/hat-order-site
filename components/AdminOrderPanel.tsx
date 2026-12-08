"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ApprovalMethod, MockupApproval, OrderStage, QuoteRecord } from "@/lib/quotes-store";
import { mockupSrc } from "@/lib/mockup-src";
import { LocationSelect, MethodSelect, methodFromDecoration } from "@/components/MockupLabelFields";
import { STAGE_LABEL, STAGE_CHIP } from "@/components/AdminOrdersList";

const METHODS: { id: ApprovalMethod; label: string }[] = [
  { id: "text", label: "Text message" },
  { id: "email", label: "Email" },
  { id: "phone", label: "Phone call" },
  { id: "in_person", label: "In person" },
  { id: "other", label: "Other" },
];
const methodLabel = (m: ApprovalMethod) => METHODS.find((x) => x.id === m)?.label ?? "Other";

const STAGES: OrderStage[] = ["quote", "order", "invoiced", "paid", "done"];
const fmtDay = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" });

// Same rule as the server's displayStage(): paid in full shows as Paid.
function stageOf(r: QuoteRecord): OrderStage {
  const s = r.order?.stage ?? "quote";
  if (s === "done" || s === "quote") return s;
  return r.computed.grandTotal > 0 && (r.amountPaid ?? 0) >= r.computed.grandTotal - 0.005 ? "paid" : s;
}

function mockupsOf(r: QuoteRecord) {
  const jf = r.jobFolder;
  if (!jf) return [];
  if (jf.mockups) return jf.mockups.filter((m) => m.blobUrl);
  return jf.mockupImageBlobUrl ? [{ id: "legacy", blobUrl: jf.mockupImageBlobUrl, lineItemLabel: jf.mockupLineItemLabel }] : [];
}

// Line items a mock-up can be linked to, e.g. "EB2560 River Blue Navy (4)".
function lineChoices(r: QuoteRecord) {
  return r.computed.lines
    .filter((l) => l.lineId && !l.optional)
    .map((l) => ({
      id: l.lineId as string,
      decoration: l.decorationLabel,
      label: `${
        l.customerSupplied
          ? (l.itemDescription || "Customer-supplied item").split("\n")[0]
          : [l.styleNumber, l.colorName].filter(Boolean).join(" ") || l.productName || "Item"
      } (${l.quantity})`,
    }));
}

const mockupCaption = (m: { location?: string; method?: string; lineItemLabel?: string }) =>
  [m.location, m.method].filter(Boolean).join(" · ") || (m.lineItemLabel !== "For reference only" && m.lineItemLabel) || "No label yet";

const fieldCls = "w-full h-11 rounded-xl border border-admin-ink/20 bg-admin-card px-3 text-[15px]";

const btn = "inline-flex items-center justify-center gap-2 h-11 px-4 rounded-full text-[15px] font-semibold disabled:opacity-50";
const btnLine = `${btn} border border-admin-ink/20 bg-admin-card text-admin-ink hover:bg-admin-ink/5`;
const btnMain = `${btn} bg-admin-accent text-admin-accent-ink hover:bg-admin-accent-dim`;
const card = "rounded-2xl border border-admin-ink/10 bg-admin-card p-4 sm:p-5";

export default function AdminOrderPanel({ initial }: { initial: QuoteRecord }) {
  const [record, setRecord] = useState(initial);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const r = await fetch(`/api/admin/quotes/${initial.id}`, { cache: "no-store" });
    if (r.ok) setRecord((await r.json()).record);
  }, [initial.id]);

  // Pick up sends/payments made in the editor below.
  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener("focus", onFocus);
    window.addEventListener("jm-order-changed", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("jm-order-changed", onFocus);
    };
  }, [refresh]);

  const order = record.order!;
  const stage = stageOf(record);
  const idx = STAGES.indexOf(stage);

  async function setStage(next: OrderStage) {
    setBusy("stage");
    setError("");
    try {
      const r = await fetch(`/api/admin/orders/${record.id}/stage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: next }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setRecord(d.record);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't change the stage.");
    } finally {
      setBusy("");
    }
  }

  const nextAction: { label: string; to: OrderStage } | null =
    stage === "quote"
      ? { label: "Make it an order", to: "order" }
      : stage === "order"
        ? { label: "Mark invoiced", to: "invoiced" }
        : stage === "invoiced" || stage === "paid"
          ? { label: "Mark done", to: "done" }
          : { label: "Reopen", to: "invoiced" };

  return (
    <div className="space-y-4 mb-6">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`px-3 py-1 rounded-full text-[14px] font-bold ${STAGE_CHIP[stage]}`}>{STAGE_LABEL[stage]}</span>
        <div className="flex flex-wrap gap-2 ml-auto">
          <a href={`/api/admin/quotes/${record.id}/pdf?mode=customer`} target="_blank" rel="noopener" className={btnLine}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
              <path d="M14 3v6h6" />
            </svg>
            Quote {record.quoteNumber}
          </a>
          <a href={`/api/admin/quotes/${record.id}/pdf?mode=invoice`} target="_blank" rel="noopener" className={btnLine}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M6 2h12v20l-3-2-3 2-3-2-3 2z" />
              <path d="M9 7h6M9 11h6" />
            </svg>
            Invoice {record.invoiceNumber}
          </a>
          <button onClick={() => setStage(nextAction.to)} disabled={busy === "stage"} className={btnMain}>
            {busy === "stage" ? "Saving…" : nextAction.label}
          </button>
        </div>
      </div>

      <ol aria-label="Order stage" className={`${card} grid grid-cols-5 gap-2 !py-3.5`}>
        {STAGES.map((s, i) => {
          const done = i <= idx;
          const at = order.stageAt?.[s];
          return (
            <li key={s} className="flex flex-col gap-1.5 min-w-0">
              <span className={`block h-1.5 rounded-full ${done ? "bg-admin-accent" : "bg-admin-ink/10"}`} />
              <button
                type="button"
                onClick={() => s !== stage && setStage(s)}
                disabled={busy === "stage"}
                title={`Set stage to ${STAGE_LABEL[s]}`}
                className={`text-left text-[14px] sm:text-[15px] truncate ${s === stage ? "font-extrabold text-admin-ink" : done ? "font-semibold text-admin-ink" : "text-admin-ink/60"} hover:underline`}
              >
                {STAGE_LABEL[s]}
              </button>
              <span className="text-[12px] text-admin-ink/60 truncate">{at ? fmtDay(at) : ""}</span>
            </li>
          );
        })}
      </ol>
      {error && <p className="text-sm text-red-600">{error}</p>}

      <div className="grid gap-4 min-[900px]:grid-cols-2">
        <MockupApprovals record={record} setRecord={setRecord} />
        <section className={card} aria-label="Sent to the customer">
          <h2 className="text-[17px] font-bold text-admin-ink">Sent to the customer</h2>
          <p className="text-[13px] text-admin-ink/65 mt-0.5">A copy of each PDF as it was emailed. These never change.</p>
          {order.sent?.length ? (
            <ul className="mt-3 space-y-2">
              {[...order.sent].reverse().map((d) => (
                <li key={d.id}>
                  <a
                    href={d.blobUrl ? `/api/admin/orders/${record.id}/sent/${d.id}` : undefined}
                    target="_blank"
                    rel="noopener"
                    className="flex items-center gap-3 rounded-xl bg-admin-ink/[0.04] px-3 py-2.5 hover:bg-admin-ink/[0.07]"
                  >
                    <span className="flex-1 min-w-0">
                      <span className="block font-semibold text-[15px] text-admin-ink">
                        {d.doc === "invoice" ? `Invoice ${record.invoiceNumber}` : `Quote ${record.quoteNumber}`}
                      </span>
                      <span className="block text-[13px] text-admin-ink/65 truncate">
                        {fmtTime(d.sentAt)} to {d.to.join(", ")}
                      </span>
                    </span>
                    {!d.blobUrl && <span className="text-[12px] text-admin-ink/55">No copy saved</span>}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-[14px] text-admin-ink/65">Nothing emailed yet. Use “Send to customer” below to email the quote or the invoice.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function MockupApprovals({ record, setRecord }: { record: QuoteRecord; setRecord: (r: QuoteRecord) => void }) {
  const mockups = mockupsOf(record);
  const choices = lineChoices(record);
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [location, setLocation] = useState("");
  const [decoType, setDecoType] = useState("");
  const [upLines, setUpLines] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [method, setMethod] = useState<ApprovalMethod>("text");
  const [manualName, setManualName] = useState(record.computed.customerName ?? "");
  const [manualNote, setManualNote] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const approvals = [...(record.approvals ?? [])].reverse();
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const linkFor = (a: MockupApproval) => `${origin}/approve/${a.token}`;

  async function upload(file: File) {
    setBusy("upload");
    setError("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("lineItemLabel", "For reference only");
      if (location.trim()) form.append("location", location.trim());
      if (decoType.trim()) form.append("method", decoType.trim());
      if (upLines.length) form.append("lines", JSON.stringify(upLines));
      const r = await fetch(`/api/admin/quotes/${record.id}/job-folder/mockup`, { method: "POST", body: form });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setRecord(d.record);
      setLocation("");
      setDecoType("");
      setUpLines([]);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't upload that image.");
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  // Saves one mock-up's location / type / linked items (shown on the work
  // order). The screen updates at once; the save goes out after a short
  // pause, one request at a time, so fast typing can't save out of order.
  const pendingLabels = useRef(new Map<string, { id: string; location: string; method: string; lines: string[] }>());
  const labelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const labelChain = useRef<Promise<void>>(Promise.resolve());

  function flushLabels() {
    const batch = [...pendingLabels.current.values()];
    pendingLabels.current.clear();
    if (!batch.length) return;
    labelChain.current = labelChain.current.then(async () => {
      try {
        const r = await fetch(`/api/admin/quotes/${record.id}/job-folder`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mockups: batch }),
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        // Newer edits still waiting? Keep what's on screen.
        if (pendingLabels.current.size === 0) setRecord(d.record);
      } catch (e) {
        setError(e instanceof Error && e.message ? e.message : "Couldn't save that label.");
      }
    });
  }

  function saveLabel(id: string, patch: { location?: string; method?: string; lines?: string[] }) {
    const m = mockups.find((x) => x.id === id);
    if (!m) return;
    const next = {
      id,
      location: patch.location ?? m.location ?? "",
      method: patch.method ?? m.method ?? "",
      lines: patch.lines ?? m.lineIds ?? [],
    };
    setRecord({
      ...record,
      jobFolder: record.jobFolder && {
        ...record.jobFolder,
        mockups: (record.jobFolder.mockups ?? []).map((x) =>
          x.id === id ? { ...x, location: next.location || undefined, method: next.method || undefined, lineIds: next.lines.length ? next.lines : undefined } : x,
        ),
      },
    });
    setError("");
    pendingLabels.current.set(id, next);
    if (labelTimer.current) clearTimeout(labelTimer.current);
    labelTimer.current = setTimeout(flushLabels, 600);
  }

  async function createLink() {
    setBusy("create");
    setError("");
    try {
      const r = await fetch(`/api/admin/quotes/${record.id}/approvals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mockupIds: picked, message }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setRecord(d.record);
      setMessage("");
      setPicked([]);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't create the link.");
    } finally {
      setBusy("");
    }
  }

  async function markManual() {
    setBusy("manual");
    setError("");
    try {
      const r = await fetch(`/api/admin/quotes/${record.id}/approvals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ manual: true, method, name: manualName, note: manualNote, mockupIds: picked }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setRecord(d.record);
      setManualOpen(false);
      setManualNote("");
      setPicked([]);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't save that.");
    } finally {
      setBusy("");
    }
  }

  async function setWaived(waived: boolean) {
    setBusy("waive");
    setError("");
    try {
      const r = await fetch(`/api/admin/quotes/${record.id}/approvals`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ waived }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      setRecord(d.record);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't save that.");
    } finally {
      setBusy("");
    }
  }

  async function cancel(a: MockupApproval) {
    setBusy(a.id);
    try {
      const r = await fetch(`/api/admin/quotes/${record.id}/approvals?approvalId=${a.id}`, { method: "DELETE" });
      const d = await r.json();
      if (r.ok) setRecord(d.record);
    } finally {
      setBusy("");
    }
  }

  async function copy(a: MockupApproval) {
    try {
      await navigator.clipboard.writeText(linkFor(a));
      setCopied(a.id);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      window.prompt("Copy this link:", linkFor(a));
    }
  }

  const mailto = (a: MockupApproval) => {
    const to = record.computed.customerEmail ?? "";
    const ref = record.order ? `order #${record.order.number}` : record.quoteNumber ?? "your order";
    const subject = `Please approve your mock-up for ${ref}`;
    const body = `Hi${record.computed.customerName ? ` ${record.computed.customerName.split(" ")[0]}` : ""},\n\nYour mock-up is ready. Please look it over carefully and approve it here:\n${linkFor(a)}\n\nWe'll start production once it's approved.\n\nThank you,\nJM Media`;
    return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };

  const chip = (s: MockupApproval["status"]) =>
    ({
      pending: ["Waiting on customer", "bg-[#fff1d6] text-[#7a4b00]"],
      approved: ["Approved", "bg-[#dcf5e4] text-[#166534]"],
      changes: ["Changes asked", "bg-[#fde2e2] text-[#991b1b]"],
      cancelled: ["Cancelled", "bg-admin-ink/[0.06] text-admin-ink/60"],
    })[s];

  return (
    <section className={card} aria-label="Mock-up approval">
      <h2 className="text-[17px] font-bold text-admin-ink">Mock-up approval</h2>
      <p className="text-[13px] text-admin-ink/65 mt-0.5">
        Send the customer a link. They check spelling, colors, artwork and placement, then sign off with their name and initials.
        Optional, but worth doing on every order.
      </p>

      {record.approvalWaived && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-admin-ink/[0.05] px-3 py-2.5">
          <span className="text-[14px] text-admin-ink">Marked not needed for this order on {fmtDay(record.approvalWaived.at)}.</span>
          <button type="button" onClick={() => setWaived(false)} disabled={busy === "waive"} className="ml-auto text-[14px] font-semibold text-admin-accent underline">
            Undo
          </button>
        </div>
      )}

      {mockups.length > 0 ? (
        <>
          <p className="mt-3 text-[13px] font-semibold text-admin-ink/70">Mock-ups to send {picked.length ? `(${picked.length} picked)` : "(all)"}</p>
          <ul className="mt-2 grid grid-cols-3 gap-2">
            {mockups.map((m) => {
              const on = picked.includes(m.id);
              return (
                <li key={m.id}>
                  <label className={`block rounded-xl border-2 p-1 cursor-pointer ${on ? "border-admin-accent" : "border-transparent"}`}>
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={on}
                      onChange={() => setPicked((p) => (on ? p.filter((x) => x !== m.id) : [...p, m.id]))}
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element -- private mock-up served through the proxy */}
                    <img src={mockupSrc(m.blobUrl)} alt={m.location || "Mock-up"} className="w-full aspect-square object-contain rounded-lg bg-admin-ink/[0.04]" />
                    <span className="block mt-1 text-[12px] text-admin-ink/70 truncate">{mockupCaption(m)}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setEditing(editing === m.id ? null : m.id)}
                    className="mt-1 w-full text-[13px] font-semibold text-admin-accent hover:underline"
                    aria-expanded={editing === m.id}
                  >
                    {editing === m.id ? "Done" : "Label"}
                  </button>
                </li>
              );
            })}
          </ul>
          {(() => {
            const m = mockups.find((x) => x.id === editing);
            if (!m) return null;
            return (
              <div className="mt-2 rounded-xl bg-admin-ink/[0.04] p-3 space-y-2">
                <p className="text-[13px] font-semibold text-admin-ink/70">Label for the work order</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <LocationSelect value={m.location ?? ""} onChange={(v) => saveLabel(m.id, { location: v })} className={fieldCls} />
                  <MethodSelect value={m.method ?? ""} onChange={(v) => saveLabel(m.id, { method: v })} className={fieldCls} />
                </div>
                <LineChips
                  choices={choices}
                  selected={m.lineIds ?? []}
                  onChange={(lines) => {
                    const guess = m.method ? "" : methodFromDecoration(choices.find((c) => c.id === lines[0])?.decoration);
                    saveLabel(m.id, { lines, ...(guess ? { method: guess } : {}) });
                  }}
                />
              </div>
            );
          })()}
        </>
      ) : (
        <p className="mt-3 text-[14px] text-admin-ink/70">No mock-ups on this order yet. Upload one to send it for approval.</p>
      )}

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <label className="flex flex-col gap-1">
          <span className="text-[13px] text-admin-ink/65">Location</span>
          <LocationSelect value={location} onChange={setLocation} className={fieldCls} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[13px] text-admin-ink/65">Embroidery or print</span>
          <MethodSelect value={decoType} onChange={setDecoType} className={fieldCls} />
        </label>
      </div>
      <div className="mt-2">
        <LineChips
          choices={choices}
          selected={upLines}
          onChange={(lines) => {
            setUpLines(lines);
            if (!decoType) setDecoType(methodFromDecoration(choices.find((c) => c.id === lines[0])?.decoration));
          }}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
        />
        <button type="button" onClick={() => fileRef.current?.click()} disabled={busy === "upload"} className={btnLine}>
          {busy === "upload" ? "Uploading…" : "Upload mock-up"}
        </button>
      </div>

      {mockups.length > 0 && (
        <>
          <label className="mt-3 flex flex-col gap-1">
            <span className="text-[13px] text-admin-ink/65">Note to the customer (optional)</span>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={2}
              placeholder="Here's the mock-up for your shirts. Look closely at the phone number."
              className="rounded-xl border border-admin-ink/20 px-3 py-2 text-[15px]"
            />
          </label>
          <button type="button" onClick={createLink} disabled={busy === "create"} className={`${btnMain} mt-3 w-full`}>
            {busy === "create" ? "Creating…" : "Create approval link"}
          </button>
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => setManualOpen((o) => !o)} aria-expanded={manualOpen} className={`${btnLine} !h-10 !text-[14px]`}>
          Mark approved manually
        </button>
        {!record.approvalWaived && !approvals.some((a) => a.status === "approved") && (
          <button type="button" onClick={() => setWaived(true)} disabled={busy === "waive"} className={`${btnLine} !h-10 !text-[14px]`}>
            Not needed for this order
          </button>
        )}
      </div>

      {manualOpen && (
        <div className="mt-3 rounded-xl border border-admin-ink/15 p-3 space-y-3">
          <p className="text-[13px] text-admin-ink/70">
            For an approval you got another way. {approvals.some((a) => a.status === "pending") ? "Any link still waiting will be cancelled." : ""}
          </p>
          <div className="flex flex-col gap-1">
            <span className="text-[13px] text-admin-ink/65">How did they approve it?</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="How they approved it">
              {METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={method === m.id}
                  onClick={() => setMethod(m.id)}
                  className={`h-10 px-3 rounded-full text-[14px] font-semibold border ${method === m.id ? "bg-admin-accent text-admin-accent-ink border-admin-accent" : "border-admin-ink/20 text-admin-ink"}`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-[13px] text-admin-ink/65">Who approved it</span>
            <input value={manualName} onChange={(e) => setManualName(e.target.value)} className="h-11 rounded-xl border border-admin-ink/20 px-3 text-[15px]" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[13px] text-admin-ink/65">Note (optional)</span>
            <input
              value={manualNote}
              onChange={(e) => setManualNote(e.target.value)}
              placeholder="Replied “looks good” by text at 3:10 PM"
              className="h-11 rounded-xl border border-admin-ink/20 px-3 text-[15px]"
            />
          </label>
          <button type="button" onClick={markManual} disabled={busy === "manual" || manualName.trim().length < 2} className={`${btnMain} w-full`}>
            {busy === "manual" ? "Saving…" : "Save as approved"}
          </button>
        </div>
      )}

      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}

      {approvals.length > 0 && (
        <ul className="mt-4 space-y-2">
          {approvals.map((a) => {
            const [label, cls] = chip(a.status);
            return (
              <li key={a.id} className="rounded-xl border border-admin-ink/10 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`px-2.5 py-0.5 rounded-full text-[13px] font-semibold ${cls}`}>{label}</span>
                  <span className="text-[13px] text-admin-ink/65">
                    {a.manual ? `Marked by the shop · ${methodLabel(a.manual.method)}` : `Sent ${fmtDay(a.createdAt)}`}
                    {a.mockups.length ? ` · ${a.mockups.length} image${a.mockups.length === 1 ? "" : "s"}` : ""}
                  </span>
                </div>
                {a.manual && a.response && (
                  <p className="mt-1.5 text-[14px] text-admin-ink">
                    Approved by <strong>{a.response.name}</strong> ({methodLabel(a.manual.method).toLowerCase()}), recorded {fmtTime(a.response.at)}
                    {a.response.note ? `: “${a.response.note}”` : ""}
                  </p>
                )}
                {!a.manual && a.status === "approved" && a.response && (
                  <p className="mt-1.5 text-[14px] text-admin-ink">
                    Approved by <strong>{a.response.name}</strong> (initials <strong>{a.response.initials}</strong>) on {fmtTime(a.response.at)}
                  </p>
                )}
                {a.status === "changes" && a.response && (
                  <p className="mt-1.5 text-[14px] text-admin-ink">
                    <strong>{a.response.name}</strong> asked for changes on {fmtTime(a.response.at)}: “{a.response.note}”
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {a.status === "pending" && (
                    <>
                      <button type="button" onClick={() => copy(a)} className={`${btnLine} !h-10 !text-[14px]`}>
                        {copied === a.id ? "Copied" : "Copy link"}
                      </button>
                      <a href={mailto(a)} className={`${btnLine} !h-10 !text-[14px]`}>
                        Email it
                      </a>
                      <button type="button" onClick={() => cancel(a)} disabled={busy === a.id} className={`${btnLine} !h-10 !text-[14px] !text-red-700`}>
                        Cancel link
                      </button>
                    </>
                  )}
                  {(a.status === "approved" || a.status === "changes") && (
                    <Link href={`/admin/approvals/${record.id}/${a.id}`} target="_blank" className={`${btnLine} !h-10 !text-[14px]`}>
                      View sign-off record
                    </Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// Tap-to-toggle chips linking a mock-up to the line items it shows.
function LineChips({
  choices,
  selected,
  onChange,
}: {
  choices: { id: string; label: string }[];
  selected: string[];
  onChange: (lines: string[]) => void;
}) {
  if (!choices.length) return null;
  return (
    <div>
      <p className="text-[13px] text-admin-ink/65">For which items?</p>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {choices.map((c) => {
          const on = selected.includes(c.id);
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? selected.filter((x) => x !== c.id) : [...selected, c.id])}
              className={`min-h-10 rounded-full border px-3 text-[14px] ${
                on ? "border-admin-accent bg-admin-accent text-admin-accent-ink" : "border-admin-ink/20 bg-admin-card text-admin-ink"
              }`}
            >
              {c.label}
            </button>
          );
        })}
      </div>
      {selected.length === 0 && <p className="mt-1 text-[12px] text-admin-ink/55">Not linked: shows in its own Mock-ups section on the work order.</p>}
    </div>
  );
}
