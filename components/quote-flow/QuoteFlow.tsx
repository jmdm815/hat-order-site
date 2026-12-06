"use client";

// ---------------------------------------------------------------------------
// Quote flow (new): the same quotes, customers, products and pricing as the
// classic builder (components/AdminQuoteBuilder.tsx), laid out as a step-by-
// step flow:
//   1. "New quote" pop-up — customer (search or add inline), dates, terms, tax
//   2. the quote is saved and numbered before it has any items
//   3. line items are added one at a time: decoration, catalog → product →
//      color, one size grid, a location block; a saved line collapses to a
//      compact summary
// It reads and writes the same records through the same /api/admin routes,
// and only changes the fields it shows: anything else on a record (price
// overrides, setup charges, other charges, net terms…) is sent back untouched.
// ---------------------------------------------------------------------------

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import AdminShell from "@/components/AdminShell";
import { productPreviewImageUrl } from "@/lib/product-image";
import type { QuoteRecord } from "@/lib/quotes-store";
import type { ComputedQuote, QuoteInput, QuoteLineInput, QuoteLineResult, QuoteSizeInput } from "@/lib/quote";
import type { Customer, DecorationOption, PaymentTermOption, TaxRateOption } from "@/lib/types";
import type { ManualQuoteProduct } from "@/app/api/admin/quote/manual-product/route";
import type { ManualQuoteSearchResult } from "@/app/api/admin/quote/search-products/route";

type Catalog = "sanmar" | "ss" | "custom";
const CATALOGS: { id: Catalog; label: string }[] = [
  { id: "sanmar", label: "SanMar" },
  { id: "ss", label: "S&S Activewear" },
  { id: "custom", label: "My products" },
];

type LineDraft = {
  index: number | "new";
  lineId: string;
  original?: QuoteLineInput;
  decorationId: string;
  priceColumnId: string;
  catalog: Catalog;
  styleNumber: string;
  productLabel: string;
  colorName: string;
  qty: Record<string, string>;
  taxable: boolean;
  personalization: string;
};

type Details = {
  customer: { id?: string; name: string; company: string; email: string } | null;
  quoteDate: string;
  dueDate: string;
  depositPercent: number;
  taxRatePercent: number;
};

// Stable id for a new line (job-folder mock-ups link to it).
function newLineId(): string {
  return `flow-${globalThis.crypto.randomUUID()}`;
}

const money = (n: number) => `$${n.toFixed(2)}`;

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function niceDate(iso?: string): string {
  if (!iso) return "";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { weekday: "short", month: "2-digit", day: "2-digit", year: "numeric" });
}

function recordNumber(r: QuoteRecord): string {
  if (r.status === "invoice") return r.invoiceNumber ?? "Invoice";
  if (r.potential) return "Potential quote";
  return r.quoteNumber ?? "Quote";
}

function statusLabel(r: QuoteRecord): string {
  if (r.status === "invoice") {
    return r.invoiceStatus === "paid" ? "Invoice · Paid" : r.invoiceStatus === "partially_paid" ? "Invoice · Partially paid" : "Invoice · Unpaid";
  }
  return r.potential ? "Potential quote" : "Quote";
}

function blankDraft(): LineDraft {
  return {
    index: "new",
    lineId: newLineId(),
    decorationId: "",
    priceColumnId: "",
    catalog: "sanmar",
    styleNumber: "",
    productLabel: "",
    colorName: "",
    qty: {},
    taxable: true,
    personalization: "",
  };
}

const fieldCls =
  "w-full rounded-lg border border-admin-ink/20 bg-admin-card px-3 py-2 text-sm text-admin-ink focus:outline-none focus:ring-2 focus:ring-admin-accent/40";
const labelCls = "block text-xs font-medium text-admin-ink/70 mb-1";
const primaryBtn =
  "text-sm font-semibold px-4 py-2 rounded-xl bg-green-600 text-white hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed";
const ghostBtn = "text-sm px-3 py-2 rounded-xl border border-admin-ink/20 text-admin-ink hover:bg-admin-ink/5";

export default function QuoteFlow({ quoteId, startAdding = false }: { quoteId?: string; startAdding?: boolean }) {
  const router = useRouter();
  const [record, setRecord] = useState<QuoteRecord | null>(null);
  const [loading, setLoading] = useState(Boolean(quoteId));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRateOption[]>([]);
  const [paymentTerms, setPaymentTerms] = useState<PaymentTermOption[]>([]);
  const [decorations, setDecorations] = useState<DecorationOption[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(!quoteId);
  const [draft, setDraft] = useState<LineDraft | null>(null);
  const [tab, setTab] = useState<"items" | "notes">("items");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);

  // Lookups shared by the pop-up and the line editor.
  useEffect(() => {
    let alive = true;
    const get = (url: string) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get("/api/admin/customers"), get("/api/admin/tax-rates"), get("/api/admin/payment-terms"), get("/api/decorations")]).then(
      ([c, t, p, d]) => {
        if (!alive) return;
        setCustomers((c?.customers as Customer[]) ?? []);
        setTaxRates((t?.taxRates as TaxRateOption[]) ?? []);
        setPaymentTerms((p?.paymentTerms as PaymentTermOption[]) ?? []);
        setDecorations(Array.isArray(d) ? (d as DecorationOption[]) : []);
      }
    );
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!quoteId) return;
    let alive = true;
    fetch(`/api/admin/quotes/${quoteId}`)
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!alive) return;
        if (!r.ok || !data?.record) setLoadError(r.status === 404 ? "That quote couldn't be found." : "Couldn't load this quote.");
        else {
          const loaded = data.record as QuoteRecord;
          setRecord(loaded);
          // Arriving from "Save & add first line item": open a blank line straight away.
          if (startAdding && loaded.input.lines.length === 0) setDraft(blankDraft());
        }
      })
      .catch(() => alive && setLoadError("Couldn't load this quote."))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [quoteId, startAdding]);

  // Save the whole input back (the server re-prices it). Returns the new record.
  const saveInput = useCallback(
    async (next: QuoteInput): Promise<QuoteRecord | null> => {
      if (!record) return null;
      setSaving(true);
      setError(null);
      try {
        const res = await fetch(`/api/admin/quotes/${record.id}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            ...(record.contentUpdatedAt ? { "x-expected-updated-at": record.contentUpdatedAt } : {}),
          },
          body: JSON.stringify(next),
        });
        const data = await res.json().catch(() => null);
        if (res.status === 409) {
          setError("This quote was changed somewhere else since you opened it. Reload the page to get the latest version, then make your change again.");
          return null;
        }
        if (!res.ok || !data?.record) {
          setError(data?.error ?? "Couldn't save. Your change is still on screen — try again.");
          return null;
        }
        setRecord(data.record as QuoteRecord);
        return data.record as QuoteRecord;
      } catch {
        setError("Couldn't reach the server. Your change is still on screen — try again.");
        return null;
      } finally {
        setSaving(false);
      }
    },
    [record]
  );

  async function saveDetails(d: Details): Promise<string | null> {
    if (!d.customer || !d.customer.name.trim()) return "Pick or add a customer first.";
    const fields: Partial<QuoteInput> = {
      customerId: d.customer.id || undefined,
      customerName: d.customer.name.trim(),
      customerCompany: d.customer.company.trim() || undefined,
      customerEmail: d.customer.email.trim() || undefined,
      quoteDate: d.quoteDate || todayIso(),
      dueDate: d.dueDate || undefined,
      depositPercent: d.depositPercent < 100 ? d.depositPercent : undefined,
      taxRatePercent: d.taxRatePercent > 0 ? d.taxRatePercent : undefined,
    };
    if (record) {
      const saved = await saveInput({ ...record.input, ...fields });
      if (!saved) return "Couldn't save the details.";
      setDetailsOpen(false);
      return null;
    }
    // Brand-new: create it with no items so it gets its number first.
    setSaving(true);
    try {
      const res = await fetch("/api/admin/quotes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fields, lines: [], setupChargeIds: [] }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.record) return data?.error ?? "Couldn't create the quote.";
      router.replace(`/admin/quote-flow/${(data.record as QuoteRecord).id}?add=1`);
      return null;
    } catch {
      return "Couldn't reach the server.";
    } finally {
      setSaving(false);
    }
  }

  function draftFromLine(line: QuoteLineInput, index: number): LineDraft {
    const qty: Record<string, string> = {};
    for (const s of line.sizes) if (s.quantity > 0) qty[s.size] = String(s.quantity);
    return {
      index,
      lineId: line.lineId || newLineId(),
      original: line,
      decorationId: line.decorationId ?? "",
      priceColumnId: line.priceColumnId ?? "",
      catalog: line.catalogSource === "ss" ? "ss" : line.catalogSource === "custom" ? "custom" : "sanmar",
      styleNumber: line.styleNumber ?? "",
      productLabel: line.styleNumber ?? "",
      colorName: line.colorName ?? "",
      qty,
      taxable: line.taxable !== false,
      personalization: line.personalization ?? "",
    };
  }

  function lineFromDraft(d: LineDraft, sizeOrder: string[]): QuoteLineInput {
    const originalBySize = new Map((d.original?.sizes ?? []).map((s) => [s.size, s] as const));
    const names = [...sizeOrder, ...Object.keys(d.qty).filter((n) => !sizeOrder.includes(n))];
    const sizes: QuoteSizeInput[] = [];
    for (const name of names) {
      const quantity = Math.max(0, Math.floor(Number(d.qty[name]) || 0));
      if (quantity <= 0) continue;
      // Keep anything already stored on this size (e.g. a custom price).
      sizes.push({ ...(originalBySize.get(name) ?? {}), size: name, quantity });
    }
    return {
      ...(d.original ?? {}),
      lineId: d.lineId,
      styleNumber: d.styleNumber,
      catalogSource: d.catalog === "ss" || d.catalog === "sanmar" ? d.catalog : undefined,
      colorName: d.colorName,
      sizes,
      decorationId: d.decorationId || undefined,
      priceColumnId: d.decorationId && d.priceColumnId ? d.priceColumnId : undefined,
      taxable: d.taxable,
      personalization: d.personalization.trim() || undefined,
    };
  }

  async function saveLine(d: LineDraft, sizeOrder: string[]): Promise<boolean> {
    if (!record) return false;
    const line = lineFromDraft(d, sizeOrder);
    const lines = [...record.input.lines];
    if (d.index === "new") lines.push(line);
    else lines[d.index] = line;
    const saved = await saveInput({ ...record.input, lines });
    if (saved) setDraft(null);
    return Boolean(saved);
  }

  async function removeLine(index: number) {
    if (!record) return;
    setMenuFor(null);
    if (!window.confirm("Remove this line item from the quote?")) return;
    await saveInput({ ...record.input, lines: record.input.lines.filter((_, i) => i !== index) });
  }

  async function duplicateLine(index: number) {
    if (!record) return;
    setMenuFor(null);
    const src = record.input.lines[index];
    const copy: QuoteLineInput = { ...src, lineId: newLineId() };
    const lines = [...record.input.lines];
    lines.splice(index + 1, 0, copy);
    await saveInput({ ...record.input, lines });
  }

  const computed = record?.computed;
  const resultFor = useCallback(
    (line: QuoteLineInput, index: number): QuoteLineResult | undefined => {
      if (!computed) return undefined;
      return (line.lineId && computed.lines.find((l) => l.lineId === line.lineId)) || computed.lines[index];
    },
    [computed]
  );

  const isInvoice = record?.status === "invoice";

  return (
    <AdminShell active={isInvoice ? "invoices" : "quotes"}>
      <Link href="/admin?tab=quotes" className="inline-block mb-3 text-sm text-admin-ink/60 hover:text-admin-ink">
        ← All quotes
      </Link>

      {loading && <p className="text-sm text-admin-ink/70">Loading…</p>}
      {loadError && <p className="text-sm text-red-600">{loadError}</p>}

      {!quoteId && !record && (
        <div>
          <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight">New quote</h1>
          <p className="mt-1 text-sm text-admin-ink/70">Start with the customer and tax. The quote gets its number as soon as you save, then you add items.</p>
          {!detailsOpen && (
            <button className={`${primaryBtn} mt-4`} onClick={() => setDetailsOpen(true)}>
              Start the quote
            </button>
          )}
        </div>
      )}

      {record && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight">{recordNumber(record)}</h1>
              <p className="text-xs text-admin-ink/60 mt-0.5">New quote flow · same quote as the classic builder</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a className={ghostBtn} href={`/api/admin/quotes/${record.id}/pdf`} target="_blank" rel="noreferrer">
                Download PDF
              </a>
              <Link className={ghostBtn} href={`/admin/quotes/${record.id}`}>
                Open in classic builder
              </Link>
            </div>
          </div>

          {error && (
            <p role="alert" className="mb-4 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </p>
          )}

          <section className="rounded-2xl border border-admin-ink/10 bg-admin-card p-4 sm:p-5 mb-6 shadow-sm">
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <h2 className="text-sm font-semibold text-admin-ink mb-2">Customer</h2>
                <p className="text-sm text-admin-ink">{record.input.customerName || "No customer yet"}</p>
                {record.input.customerCompany && <p className="text-sm text-admin-ink/70">{record.input.customerCompany}</p>}
                {record.input.customerEmail && <p className="text-sm text-admin-ink/70 break-all">{record.input.customerEmail}</p>}
              </div>
              <div>
                <h2 className="text-sm font-semibold text-admin-ink mb-2">Status</h2>
                <p className="text-sm text-admin-ink">{statusLabel(record)}</p>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-admin-ink mb-2">Terms and tax</h2>
                <p className="text-sm text-admin-ink">
                  {termsLabel(paymentTerms, record.input.depositPercent ?? 100)}
                </p>
                <p className="text-sm text-admin-ink/70">{taxLabel(taxRates, record.input.taxRatePercent ?? 0)}</p>
              </div>
              <div>
                <h2 className="text-sm font-semibold text-admin-ink mb-2">Dates</h2>
                <p className="text-sm text-admin-ink">
                  <span className="text-admin-ink/60">Quote date </span>
                  {niceDate(record.input.quoteDate || record.computed.quoteDate)}
                </p>
                <p className="text-sm text-admin-ink">
                  <span className="text-admin-ink/60">Due date </span>
                  {record.input.dueDate ? niceDate(record.input.dueDate) : "Not set"}
                </p>
              </div>
            </div>
            <div className="mt-4 flex justify-end">
              <button className={ghostBtn} onClick={() => setDetailsOpen(true)}>
                Edit details
              </button>
            </div>
          </section>

          <div className="flex gap-5 border-b border-admin-ink/10 mb-5" role="tablist">
            {(["items", "notes"] as const).map((t) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`pb-2 text-sm -mb-px border-b-2 ${
                  tab === t ? "border-admin-accent text-admin-accent font-semibold" : "border-transparent text-admin-ink/70 hover:text-admin-ink"
                }`}
              >
                {t === "items" ? `Items (${record.input.lines.length})` : "Notes"}
              </button>
            ))}
          </div>

          {tab === "items" && (
            <>
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-lg font-bold text-admin-ink">Items</h2>
                <button className={primaryBtn} disabled={Boolean(draft) || saving} onClick={() => setDraft(blankDraft())}>
                  + Add new line item
                </button>
              </div>

              <div className="space-y-3">
                {record.input.lines.map((line, i) =>
                  draft && draft.index === i ? (
                    <LineEditor
                      key={`edit-${i}`}
                      draft={draft}
                      setDraft={setDraft}
                      record={record}
                      decorations={decorations}
                      saving={saving}
                      onCancel={() => setDraft(null)}
                      onSave={saveLine}
                      lineFromDraft={lineFromDraft}
                    />
                  ) : (
                    <LineSummary
                      key={line.lineId ?? i}
                      number={i + 1}
                      line={line}
                      result={resultFor(line, i)}
                      menuOpen={menuFor === i}
                      onMenu={() => setMenuFor(menuFor === i ? null : i)}
                      disabled={Boolean(draft) || saving}
                      classicHref={`/admin/quotes/${record.id}`}
                      onEdit={() => {
                        setMenuFor(null);
                        setDraft(draftFromLine(line, i));
                      }}
                      onDuplicate={() => duplicateLine(i)}
                      onRemove={() => removeLine(i)}
                    />
                  )
                )}

                {draft && draft.index === "new" && (
                  <LineEditor
                    draft={draft}
                    setDraft={setDraft}
                    record={record}
                    decorations={decorations}
                    saving={saving}
                    onCancel={() => setDraft(null)}
                    onSave={saveLine}
                    lineFromDraft={lineFromDraft}
                  />
                )}

                {record.input.lines.length === 0 && !draft && (
                  <p className="rounded-2xl border border-dashed border-admin-ink/25 bg-admin-card px-4 py-8 text-center text-sm text-admin-ink/70">
                    No items yet. Add the first line item to price this quote.
                  </p>
                )}
              </div>

              <Totals computed={record.computed} classicHref={`/admin/quotes/${record.id}`} />
            </>
          )}

          {tab === "notes" && <NotesTab key={record.contentUpdatedAt ?? record.id} record={record} saving={saving} onSave={saveInput} />}
        </>
      )}

      {detailsOpen && (
        <DetailsModal
          record={record}
          customers={customers}
          taxRates={taxRates}
          paymentTerms={paymentTerms}
          saving={saving}
          onClose={() => setDetailsOpen(false)}
          onCustomerAdded={(c) => setCustomers((prev) => [c, ...prev])}
          onSave={saveDetails}
        />
      )}
    </AdminShell>
  );
}

function termsLabel(terms: PaymentTermOption[], depositPercent: number): string {
  return terms.find((t) => t.depositPercent === depositPercent)?.label ?? (depositPercent >= 100 ? "Pay in full" : `${depositPercent}% deposit`);
}

function taxLabel(rates: TaxRateOption[], ratePercent: number): string {
  return rates.find((t) => t.ratePercent === ratePercent)?.label ?? (ratePercent > 0 ? `${ratePercent}% tax` : "No tax");
}

// ---------------------------------------------------------------------------
// New quote / edit details pop-up
// ---------------------------------------------------------------------------
function DetailsModal({
  record,
  customers,
  taxRates,
  paymentTerms,
  saving,
  onClose,
  onCustomerAdded,
  onSave,
}: {
  record: QuoteRecord | null;
  customers: Customer[];
  taxRates: TaxRateOption[];
  paymentTerms: PaymentTermOption[];
  saving: boolean;
  onClose: () => void;
  onCustomerAdded: (c: Customer) => void;
  onSave: (d: Details) => Promise<string | null>;
}) {
  const input = record?.input;
  const [customer, setCustomer] = useState<Details["customer"]>(
    input?.customerName ? { id: input.customerId, name: input.customerName, company: input.customerCompany ?? "", email: input.customerEmail ?? "" } : null
  );
  const [query, setQuery] = useState("");
  const [quoteDate, setQuoteDate] = useState(input?.quoteDate?.slice(0, 10) || todayIso());
  const [dueDate, setDueDate] = useState(input?.dueDate?.slice(0, 10) ?? "");
  const [depositPercent, setDepositPercent] = useState(input?.depositPercent ?? 100);
  const [taxRatePercent, setTaxRatePercent] = useState<number | null>(input ? input.taxRatePercent ?? 0 : null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ name: string; contactName: string; email: string; phone: string } | null>(null);
  const [addBusy, setAddBusy] = useState(false);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return customers
      .filter((c) => [c.name, c.contactName, c.company, c.email].some((v) => v?.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [customers, query]);

  function pick(c: Customer) {
    // c.name is the company (or the person, for individuals); c.contactName is the person there.
    setCustomer({ id: c.id, name: c.contactName || c.name, company: c.contactName ? c.name : c.company ?? "", email: c.email ?? "" });
    if (typeof c.defaultDepositPercent === "number") setDepositPercent(c.defaultDepositPercent);
    setQuery("");
  }

  async function addCustomer() {
    if (!adding || !adding.name.trim()) return;
    setAddBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: adding.name.trim(),
          contactName: adding.contactName.trim() || undefined,
          email: adding.email.trim() || undefined,
          phone: adding.phone.trim() || undefined,
          defaultDepositPercent: depositPercent < 100 ? depositPercent : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.customer) {
        setErr(data?.error ?? "Couldn't add the customer.");
        return;
      }
      onCustomerAdded(data.customer as Customer);
      pick(data.customer as Customer);
      setAdding(null);
    } catch {
      setErr("Couldn't reach the server.");
    } finally {
      setAddBusy(false);
    }
  }

  const termOptions = paymentTerms.some((t) => t.depositPercent === depositPercent)
    ? paymentTerms
    : [...paymentTerms, { id: "current", label: depositPercent >= 100 ? "Pay in full" : `${depositPercent}% deposit`, depositPercent }];
  const taxOptions =
    taxRatePercent === null || taxRates.some((t) => t.ratePercent === taxRatePercent)
      ? taxRates
      : [...taxRates, { id: "current", label: `${taxRatePercent}% tax`, ratePercent: taxRatePercent }];

  async function submit() {
    if (taxRatePercent === null) {
      setErr("Choose a tax option.");
      return;
    }
    setErr(null);
    const problem = await onSave({ customer, quoteDate, dueDate, depositPercent, taxRatePercent });
    if (problem) setErr(problem);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-admin-ink/50 p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label={adding ? "New customer" : record ? "Quote details" : "New quote"}>
      <div className="w-full max-w-xl rounded-2xl bg-admin-card p-5 sm:p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 mb-4">
          <h2 className="text-xl font-bold text-admin-ink">{adding ? "New customer" : record ? "Quote details" : "New quote"}</h2>
          <button aria-label="Close" onClick={adding ? () => setAdding(null) : onClose} className="h-9 w-9 rounded-full border border-admin-ink/20 text-admin-ink hover:bg-admin-ink/5">
            ×
          </button>
        </div>

        {adding ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="qf-c-name">Company or customer name</label>
              <input id="qf-c-name" className={fieldCls} value={adding.name} onChange={(e) => setAdding({ ...adding, name: e.target.value })} autoFocus />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="qf-c-contact">Primary contact name (optional)</label>
              <input id="qf-c-contact" className={fieldCls} value={adding.contactName} onChange={(e) => setAdding({ ...adding, contactName: e.target.value })} />
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-c-email">Email (optional)</label>
              <input id="qf-c-email" type="email" className={fieldCls} value={adding.email} onChange={(e) => setAdding({ ...adding, email: e.target.value })} />
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-c-phone">Phone (optional)</label>
              <input id="qf-c-phone" type="tel" className={fieldCls} value={adding.phone} onChange={(e) => setAdding({ ...adding, phone: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="qf-c-terms">Terms</label>
              <select id="qf-c-terms" className={fieldCls} value={depositPercent} onChange={(e) => setDepositPercent(Number(e.target.value))}>
                {termOptions.map((t) => (
                  <option key={t.id} value={t.depositPercent}>{t.label}</option>
                ))}
              </select>
            </div>
            {err && <p role="alert" className="sm:col-span-2 text-sm text-red-700">{err}</p>}
            <div className="sm:col-span-2 flex justify-end gap-2 mt-1">
              <button className={ghostBtn} onClick={() => setAdding(null)}>Back</button>
              <button className={primaryBtn} disabled={addBusy || !adding.name.trim()} onClick={addCustomer}>
                {addBusy ? "Saving…" : "Save customer"}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2 relative">
              <label className={labelCls} htmlFor="qf-customer">Customer</label>
              {customer ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-admin-ink/20 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm text-admin-ink truncate">{customer.name}</p>
                    {(customer.company || customer.email) && (
                      <p className="text-xs text-admin-ink/70 truncate">{[customer.company, customer.email].filter(Boolean).join(" · ")}</p>
                    )}
                  </div>
                  <button className="text-sm text-admin-accent underline shrink-0" onClick={() => setCustomer(null)}>Change</button>
                </div>
              ) : (
                <>
                  <input
                    id="qf-customer"
                    className={fieldCls}
                    placeholder="Search by name, company or email"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    autoFocus
                    autoComplete="off"
                  />
                  {query.trim() && (
                    <ul className="absolute left-0 right-0 z-10 mt-1 max-h-64 overflow-y-auto rounded-lg border border-admin-ink/15 bg-admin-card shadow-lg">
                      {matches.map((c) => (
                        <li key={c.id}>
                          <button className="w-full text-left px-3 py-2 hover:bg-admin-ink/5" onClick={() => pick(c)}>
                            <span className="block text-sm text-admin-ink">{c.name}</span>
                            {(c.contactName || c.email) && (
                              <span className="block text-xs text-admin-ink/70">{[c.contactName, c.email].filter(Boolean).join(" · ")}</span>
                            )}
                          </button>
                        </li>
                      ))}
                      <li>
                        <button
                          className="w-full text-left px-3 py-2 text-sm font-semibold text-green-700 hover:bg-green-50"
                          onClick={() => setAdding({ name: query.trim(), contactName: "", email: "", phone: "" })}
                        >
                          + Add &lsquo;{query.trim()}&rsquo; as new customer
                        </button>
                      </li>
                    </ul>
                  )}
                </>
              )}
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-qdate">Quote date</label>
              <input id="qf-qdate" type="date" className={fieldCls} value={quoteDate} onChange={(e) => setQuoteDate(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-ddate">Due date (optional)</label>
              <input id="qf-ddate" type="date" className={fieldCls} value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-terms">Payment terms</label>
              <select id="qf-terms" className={fieldCls} value={depositPercent} onChange={(e) => setDepositPercent(Number(e.target.value))}>
                {termOptions.map((t) => (
                  <option key={t.id} value={t.depositPercent}>{t.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls} htmlFor="qf-tax">Tax</label>
              <select
                id="qf-tax"
                className={fieldCls}
                value={taxRatePercent === null ? "" : String(taxRatePercent)}
                onChange={(e) => setTaxRatePercent(e.target.value === "" ? null : Number(e.target.value))}
              >
                <option value="">Choose…</option>
                {taxOptions.map((t) => (
                  <option key={t.id} value={t.ratePercent}>{t.label}</option>
                ))}
              </select>
            </div>
            {err && <p role="alert" className="sm:col-span-2 text-sm text-red-700">{err}</p>}
            <div className="sm:col-span-2 flex justify-end gap-2 mt-1">
              <button className={ghostBtn} onClick={onClose}>Cancel</button>
              <button className={primaryBtn} disabled={saving || !customer} onClick={submit}>
                {saving ? "Saving…" : record ? "Save details" : "Save & add first line item"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A saved line, collapsed
// ---------------------------------------------------------------------------
function LineSummary({
  number,
  line,
  result,
  menuOpen,
  onMenu,
  disabled,
  classicHref,
  onEdit,
  onDuplicate,
  onRemove,
}: {
  number: number;
  line: QuoteLineInput;
  result?: QuoteLineResult;
  menuOpen: boolean;
  onMenu: () => void;
  disabled: boolean;
  classicHref: string;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const manual = Boolean(line.customerSupplied);
  const thumb = useLineThumb(manual ? undefined : line);
  const title = result?.decorationLabel ?? (manual ? "Custom item" : "Garment only");
  const product = manual ? line.itemDescription : result ? result.productName || result.brandName : line.styleNumber;
  const sizes = result?.sizes ?? [];
  return (
    <article className="rounded-2xl border border-admin-ink/10 bg-admin-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="text-sm font-semibold text-admin-ink/60 w-5 shrink-0">{number}</span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-admin-ink">{title}</h3>
            {result?.priceColumnLabel && <p className="text-xs text-admin-ink/70">{result.priceColumnLabel}</p>}
          </div>
        </div>
        <div className="flex items-center gap-4">
          <dl className="flex items-center gap-4 text-sm">
            <div>
              <dt className="text-xs text-admin-ink/60">Quantity</dt>
              <dd className="font-semibold text-admin-ink">{result?.quantity ?? line.sizes.reduce((n, s) => n + s.quantity, 0)}</dd>
            </div>
            <div>
              <dt className="text-xs text-admin-ink/60">Total</dt>
              <dd className="font-semibold text-admin-ink">{result ? money(result.subtotal) : "—"}</dd>
            </div>
          </dl>
          <div className="relative">
            <button aria-label={`Actions for line ${number}`} aria-expanded={menuOpen} onClick={onMenu} disabled={disabled} className="h-9 w-9 rounded-lg border border-admin-ink/20 text-admin-ink hover:bg-admin-ink/5 disabled:opacity-40">
              ⋯
            </button>
            {menuOpen && (
              <div className="absolute right-0 z-10 mt-1 w-44 rounded-lg border border-admin-ink/15 bg-admin-card py-1 shadow-lg">
                {manual ? (
                  <Link href={classicHref} className="block px-3 py-2 text-sm text-admin-ink hover:bg-admin-ink/5">Edit in classic builder</Link>
                ) : (
                  <button className="block w-full text-left px-3 py-2 text-sm text-admin-ink hover:bg-admin-ink/5" onClick={onEdit}>Edit</button>
                )}
                <button className="block w-full text-left px-3 py-2 text-sm text-admin-ink hover:bg-admin-ink/5" onClick={onDuplicate}>Duplicate</button>
                <button className="block w-full text-left px-3 py-2 text-sm text-red-700 hover:bg-red-50" onClick={onRemove}>Remove</button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-col lg:flex-row lg:items-center gap-4 rounded-xl border border-admin-ink/10 p-3">
        <div className="flex items-center gap-3 lg:w-72 shrink-0 min-w-0">
          <div className="h-14 w-14 shrink-0 rounded-lg bg-admin-ink/5 overflow-hidden">
            {thumb && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={thumb} alt="" className="h-full w-full object-contain" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-sm text-admin-ink break-words">{product}</p>
            <p className="text-xs text-admin-ink/70">{[line.styleNumber && !manual ? line.styleNumber : null, result?.colorName ?? line.colorName].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
        {sizes.length > 0 && (
          <div className="overflow-x-auto">
            <table className="text-sm text-admin-ink border-collapse">
              <tbody>
                <tr>
                  <th scope="row" className="pr-3 py-1 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Size</th>
                  {sizes.map((s) => (
                    <th key={s.size} scope="col" className="px-3 py-1 text-center font-semibold border border-admin-ink/10 bg-admin-ink/5 min-w-14">{s.size}</th>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Quantity</th>
                  {sizes.map((s) => (
                    <td key={s.size} className="px-3 py-1 text-center border border-admin-ink/10">{s.quantity}</td>
                  ))}
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Price each</th>
                  {sizes.map((s) => (
                    <td key={s.size} className="px-3 py-1 text-center border border-admin-ink/10">{s.unitPrice.toFixed(2)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>
      {line.personalization && <p className="mt-2 text-xs text-admin-ink/70">Details: {line.personalization}</p>}
    </article>
  );
}

// Garment photo for a saved line (one product lookup per style+catalog, shared).
const thumbCache = new Map<string, Promise<ManualQuoteProduct | null>>();
function loadProduct(styleNumber: string, catalog: Catalog): Promise<ManualQuoteProduct | null> {
  const key = `${catalog}:${styleNumber.toUpperCase()}`;
  let p = thumbCache.get(key);
  if (!p) {
    p = fetch(`/api/admin/quote/manual-product?style=${encodeURIComponent(styleNumber)}&catalog=${catalog}`)
      .then(async (r) => (r.ok ? ((await r.json())?.product as ManualQuoteProduct) ?? null : null))
      .catch(() => null);
    thumbCache.set(key, p);
  }
  return p;
}

function useLineThumb(line?: QuoteLineInput): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const style = line?.styleNumber;
  const color = line?.colorName;
  const catalog: Catalog = line?.catalogSource === "ss" ? "ss" : "sanmar";
  useEffect(() => {
    if (!style) return;
    let alive = true;
    loadProduct(style, catalog).then((p) => {
      if (!alive) return;
      const c = p?.colors.find((x) => x.colorName === color) ?? p?.colors[0];
      setUrl(c?.imageUrl ? productPreviewImageUrl(c.imageUrl, c.imageFallbackUrl) : null);
    });
    return () => {
      alive = false;
    };
  }, [style, color, catalog]);
  return url;
}

// ---------------------------------------------------------------------------
// A line being added or edited
// ---------------------------------------------------------------------------
function LineEditor({
  draft,
  setDraft,
  record,
  decorations,
  saving,
  onCancel,
  onSave,
  lineFromDraft,
}: {
  draft: LineDraft;
  setDraft: (d: LineDraft) => void;
  record: QuoteRecord;
  decorations: DecorationOption[];
  saving: boolean;
  onCancel: () => void;
  onSave: (d: LineDraft, sizeOrder: string[]) => Promise<boolean>;
  lineFromDraft: (d: LineDraft, sizeOrder: string[]) => QuoteLineInput;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ManualQuoteSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [product, setProduct] = useState<ManualQuoteProduct | null>(null);
  const [productState, setProductState] = useState<"idle" | "loading" | "missing">("idle");
  const [preview, setPreview] = useState<{ line?: QuoteLineResult; quote?: ComputedQuote } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Product search as you type.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      setSearching(true);
      fetch(`/api/admin/quote/search-products?q=${encodeURIComponent(q)}&catalog=${draft.catalog}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && setResults((d?.results as ManualQuoteSearchResult[]) ?? []))
        .catch(() => alive && setResults([]))
        .finally(() => alive && setSearching(false));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, draft.catalog]);

  // Load the chosen product's colors, sizes and prices.
  const style = draft.styleNumber;
  const catalog = draft.catalog;
  useEffect(() => {
    if (!style) return;
    let alive = true;
    loadProduct(style, catalog).then((p) => {
      if (!alive) return;
      setProduct(p);
      setProductState(p ? "idle" : "missing");
    });
    return () => {
      alive = false;
    };
  }, [style, catalog]);

  const color = product?.colors.find((c) => c.colorName === draft.colorName);
  const sizeRows = useMemo(() => color?.sizes ?? [], [color]);
  const sizeOrder = useMemo(() => sizeRows.map((s) => s.name), [sizeRows]);
  const totalQty = Object.values(draft.qty).reduce((n, v) => n + Math.max(0, Math.floor(Number(v) || 0)), 0);
  const decoration = decorations.find((d) => d.id === draft.decorationId);
  const columns = decoration?.priceColumns ?? [];
  const needsColumn = columns.length > 0 && !draft.priceColumnId;
  const ready = Boolean(style && draft.colorName && totalQty > 0 && !needsColumn);

  // Live pricing for this line, priced together with the rest of the quote.
  const candidate = useMemo(() => (ready ? lineFromDraft(draft, sizeOrder) : null), [ready, draft, sizeOrder, lineFromDraft]);
  const candidateKey = candidate ? JSON.stringify(candidate) : "";
  useEffect(() => {
    if (!candidate) return;
    let alive = true;
    const t = setTimeout(() => {
      const lines = [...record.input.lines];
      if (draft.index === "new") lines.push(candidate);
      else lines[draft.index] = candidate;
      setPreviewing(true);
      fetch("/api/admin/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...record.input, lines }),
      })
        .then(async (r) => {
          const d = await r.json().catch(() => null);
          if (!alive) return;
          if (!r.ok || !d?.quote) {
            setPreview(null);
            setProblem(d?.error ?? "Couldn't price this line.");
            return;
          }
          const q = d.quote as ComputedQuote;
          setProblem(null);
          setPreview({ quote: q, line: q.lines.find((l) => l.lineId === candidate.lineId) });
        })
        .catch(() => alive && setPreview(null))
        .finally(() => alive && setPreviewing(false));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // candidateKey stands in for candidate (a fresh object each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey, record.input, draft.index]);

  const shown = ready ? preview?.line : undefined;
  const priceBySize = new Map((shown?.sizes ?? []).map((s) => [s.size, s] as const));
  const image = color?.imageUrl ? productPreviewImageUrl(color.imageUrl, color.imageFallbackUrl) : null;

  function chooseProduct(r: ManualQuoteSearchResult) {
    setProduct(null);
    setProductState("loading");
    setPreview(null);
    setDraft({ ...draft, styleNumber: r.styleNumber, productLabel: r.name, colorName: "", qty: {} });
    setQuery("");
    setResults([]);
  }

  return (
    <section aria-label={draft.index === "new" ? "New line item" : "Edit line item"} className="rounded-2xl border-2 border-admin-accent/40 bg-admin-card p-4 shadow-sm">
      <div className="grid gap-3 md:grid-cols-12">
        <div className="md:col-span-3">
          <label className={labelCls} htmlFor="qf-deco">Decoration</label>
          <select
            id="qf-deco"
            className={fieldCls}
            value={draft.decorationId}
            onChange={(e) => setDraft({ ...draft, decorationId: e.target.value, priceColumnId: "" })}
          >
            <option value="">None — garment only</option>
            {decorations.map((d) => (
              <option key={d.id} value={d.id}>{d.label}</option>
            ))}
          </select>
        </div>
        <div className="md:col-span-2">
          <label className={labelCls} htmlFor="qf-catalog">Catalog</label>
          <select
            id="qf-catalog"
            className={fieldCls}
            value={draft.catalog}
            onChange={(e) => {
              setProduct(null);
              setResults([]);
              setPreview(null);
              setDraft({ ...draft, catalog: e.target.value as Catalog, styleNumber: "", productLabel: "", colorName: "", qty: {} });
            }}
          >
            {CATALOGS.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <div className="md:col-span-4 relative">
          <label className={labelCls} htmlFor="qf-product">Product</label>
          {style ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-admin-ink/20 px-3 py-2">
              <span className="text-sm text-admin-ink truncate">{product?.productName ?? draft.productLabel}</span>
              <button
                className="text-sm text-admin-accent underline shrink-0"
                onClick={() => {
                  setProduct(null);
                  setPreview(null);
                  setDraft({ ...draft, styleNumber: "", productLabel: "", colorName: "", qty: {} });
                }}
              >
                Change
              </button>
            </div>
          ) : (
            <>
              <input
                id="qf-product"
                className={fieldCls}
                placeholder="Style number or name, e.g. PC55"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
                autoFocus
              />
              {query.trim().length >= 2 && (
                <ul className="absolute left-0 right-0 z-10 mt-1 max-h-72 overflow-y-auto rounded-lg border border-admin-ink/15 bg-admin-card shadow-lg">
                  {searching && results.length === 0 && <li className="px-3 py-2 text-sm text-admin-ink/70">Searching…</li>}
                  {!searching && results.length === 0 && <li className="px-3 py-2 text-sm text-admin-ink/70">No products match that.</li>}
                  {results.map((r) => (
                    <li key={r.styleNumber}>
                      <button className="w-full text-left px-3 py-2 hover:bg-admin-ink/5" onClick={() => chooseProduct(r)}>
                        <span className="block text-sm text-admin-ink">{r.name}</span>
                        <span className="block text-xs text-admin-ink/70">{[r.brand, r.styleNumber].filter(Boolean).join(" · ")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        <div className="md:col-span-3">
          <label className={labelCls} htmlFor="qf-color">Color</label>
          <select
            id="qf-color"
            className={fieldCls}
            value={draft.colorName}
            disabled={!product}
            onChange={(e) => {
              setPreview(null);
              setDraft({ ...draft, colorName: e.target.value });
            }}
          >
            <option value="">{!style ? "Pick a product first" : product ? "Choose a color…" : productState === "missing" ? "No colors found" : "Loading colors…"}</option>
            {product?.colors.map((c) => (
              <option key={c.colorName} value={c.colorName}>{c.colorName}</option>
            ))}
          </select>
        </div>
      </div>

      {productState === "missing" && style && (
        <p className="mt-3 text-sm text-red-700">Couldn&rsquo;t load {style} from this catalog. Try another catalog, or use the classic builder for this item.</p>
      )}

      {color && (
        <div className="mt-4 flex flex-col lg:flex-row gap-4">
          <div className="h-20 w-20 shrink-0 rounded-lg bg-admin-ink/5 overflow-hidden">
            {image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={image} alt="" className="h-full w-full object-contain" />
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="text-sm text-admin-ink border-collapse">
              <tbody>
                <tr>
                  <th scope="row" className="pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Size</th>
                  {sizeRows.map((s) => (
                    <th key={s.name} scope="col" className="px-2 py-1.5 text-center font-semibold border border-admin-ink/10 bg-admin-ink/5 min-w-16">{s.name}</th>
                  ))}
                  <th scope="col" className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10 bg-admin-ink/5">Total</th>
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Quantity</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className="p-1 border border-admin-ink/10">
                      <input
                        aria-label={`Quantity, size ${s.name}`}
                        inputMode="numeric"
                        className="w-16 rounded-md border border-admin-ink/20 px-2 py-1.5 text-center text-sm focus:outline-none focus:ring-2 focus:ring-admin-accent/40"
                        value={draft.qty[s.name] ?? ""}
                        placeholder="0"
                        onChange={(e) => setDraft({ ...draft, qty: { ...draft.qty, [s.name]: e.target.value.replace(/[^0-9]/g, "") } })}
                      />
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10">{totalQty}</td>
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Garment price</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className="px-2 py-1.5 text-center border border-admin-ink/10">{s.price.toFixed(2)}</td>
                  ))}
                  <td className="border border-admin-ink/10" />
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">Price each</th>
                  {sizeRows.map((s) => {
                    const p = priceBySize.get(s.name);
                    return (
                      <td key={s.name} className="px-2 py-1.5 text-center border border-admin-ink/10 font-medium">{p ? p.unitPrice.toFixed(2) : "—"}</td>
                    );
                  })}
                  <td className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10">{shown ? money(shown.subtotal) : "—"}</td>
                </tr>
                <tr>
                  <th scope="row" className="pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap">In stock</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className="px-2 py-1.5 text-center border border-admin-ink/10 text-xs text-admin-ink/70">{typeof s.inventory === "number" ? s.inventory : "—"}</td>
                  ))}
                  <td className="border border-admin-ink/10" />
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="mt-4 rounded-xl border border-admin-ink/10 p-3">
        <h3 className="text-sm font-semibold text-admin-ink mb-2">Location</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <div>
            <p className={labelCls}>Decoration</p>
            <p className="text-sm text-admin-ink py-2">{decoration?.label ?? "No decoration"}</p>
          </div>
          {columns.length > 0 && (
            <div>
              <label className={labelCls} htmlFor="qf-column">Locations or size</label>
              <select id="qf-column" className={fieldCls} value={draft.priceColumnId} onChange={(e) => setDraft({ ...draft, priceColumnId: e.target.value })}>
                <option value="">Choose…</option>
                {columns.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
            </div>
          )}
          <div className={columns.length > 0 ? "" : "md:col-span-2"}>
            <label className={labelCls} htmlFor="qf-details">Location details (optional)</label>
            <input id="qf-details" className={fieldCls} placeholder="e.g. front center and full back" value={draft.personalization} onChange={(e) => setDraft({ ...draft, personalization: e.target.value })} />
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-admin-ink/5 px-3 py-3">
        <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-xs text-admin-ink/60">Quantity</dt>
            <dd className="font-semibold text-admin-ink">{totalQty}</dd>
          </div>
          <div>
            <dt className="text-xs text-admin-ink/60">Decoration each</dt>
            <dd className="font-semibold text-admin-ink">{shown?.sizes[0] ? money(shown.sizes[0].decorationUnitPrice) : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-admin-ink/60">Line total</dt>
            <dd className="font-semibold text-admin-ink">{shown ? money(shown.subtotal) : previewing ? "Pricing…" : "—"}</dd>
          </div>
          <label className="flex items-center gap-2 text-sm text-admin-ink">
            <input type="checkbox" className="h-4 w-4" checked={draft.taxable} onChange={(e) => setDraft({ ...draft, taxable: e.target.checked })} />
            Taxable
          </label>
        </dl>
        <div className="flex items-center gap-2">
          <button className={ghostBtn} onClick={onCancel} disabled={saving}>Cancel</button>
          <button className={primaryBtn} disabled={!ready || saving} onClick={() => onSave(draft, sizeOrder)}>
            {saving ? "Saving…" : "Save line item"}
          </button>
        </div>
      </div>
      {problem && <p role="alert" className="mt-2 text-sm text-red-700">{problem}</p>}
      {!ready && style && draft.colorName && (
        <p className="mt-2 text-xs text-admin-ink/70">{needsColumn ? "Choose the locations or size for this decoration to see the price." : "Enter a quantity for at least one size."}</p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Totals + notes
// ---------------------------------------------------------------------------
function Totals({ computed, classicHref }: { computed: ComputedQuote; classicHref: string }) {
  const extras = [
    ...computed.setupCharges.map((s) => ({ label: s.label, amount: s.price })),
    ...computed.miscFees.map((f) => ({ label: f.quantity > 1 ? `${f.label} × ${f.quantity}` : f.label, amount: f.lineTotal })),
  ];
  const deposit = computed.depositPercent && computed.depositPercent < 100 ? (computed.grandTotal * computed.depositPercent) / 100 : null;
  return (
    <div className="mt-6 flex flex-col items-end">
      {extras.length > 0 && (
        <div className="w-full sm:w-80 mb-3 rounded-xl border border-admin-ink/10 bg-admin-card p-3">
          <h3 className="text-xs font-semibold text-admin-ink/70 mb-1">Other charges</h3>
          {extras.map((e, i) => (
            <div key={i} className="flex justify-between text-sm text-admin-ink py-0.5">
              <span>{e.label}</span>
              <span>{money(e.amount)}</span>
            </div>
          ))}
          <Link href={classicHref} className="mt-1 inline-block text-xs text-admin-accent underline">Change these in the classic builder</Link>
        </div>
      )}
      <dl className="w-full sm:w-80 text-sm text-admin-ink">
        <div className="flex justify-between py-1"><dt>Subtotal</dt><dd>{money(computed.subtotalBeforeTax)}</dd></div>
        {computed.discountAmount > 0 && <div className="flex justify-between py-1"><dt>Discount</dt><dd>−{money(computed.discountAmount)}</dd></div>}
        <div className="flex justify-between py-1"><dt>Tax{computed.taxRatePercent > 0 ? ` (${computed.taxRatePercent}%)` : ""}</dt><dd>{money(computed.taxAmount)}</dd></div>
        <div className="flex justify-between py-1.5 border-t border-admin-ink/15 mt-1 text-base font-bold"><dt>Total</dt><dd>{money(computed.grandTotal)}</dd></div>
        {deposit !== null && <div className="flex justify-between py-1 text-admin-ink/70"><dt>Deposit due ({computed.depositPercent}%)</dt><dd>{money(deposit)}</dd></div>}
      </dl>
    </div>
  );
}

function NotesTab({ record, saving, onSave }: { record: QuoteRecord; saving: boolean; onSave: (next: QuoteInput) => Promise<QuoteRecord | null> }) {
  const [customerNotes, setCustomerNotes] = useState(record.input.customerNotes ?? "");
  const [notes, setNotes] = useState(record.input.notes ?? "");
  const [savedAt, setSavedAt] = useState(false);
  const dirty = customerNotes !== (record.input.customerNotes ?? "") || notes !== (record.input.notes ?? "");
  return (
    <div className="rounded-2xl border border-admin-ink/10 bg-admin-card p-4 sm:p-5 shadow-sm max-w-3xl">
      <label className={labelCls} htmlFor="qf-cnotes">Customer notes (printed on the quote and invoice)</label>
      <textarea id="qf-cnotes" rows={4} className={fieldCls} value={customerNotes} onChange={(e) => { setCustomerNotes(e.target.value); setSavedAt(false); }} />
      <label className={`${labelCls} mt-4`} htmlFor="qf-inotes">Internal notes (never shown to the customer)</label>
      <textarea id="qf-inotes" rows={4} className={`${fieldCls} bg-amber-50`} value={notes} onChange={(e) => { setNotes(e.target.value); setSavedAt(false); }} />
      <div className="mt-3 flex items-center gap-3">
        <button
          className={primaryBtn}
          disabled={!dirty || saving}
          onClick={async () => {
            const ok = await onSave({ ...record.input, customerNotes: customerNotes.trim() || undefined, notes: notes.trim() || undefined });
            if (ok) setSavedAt(true);
          }}
        >
          {saving ? "Saving…" : "Save notes"}
        </button>
        {savedAt && !dirty && <span className="text-sm text-green-700">Notes saved.</span>}
      </div>
    </div>
  );
}
