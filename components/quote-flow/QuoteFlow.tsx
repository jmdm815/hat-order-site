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
import AdminInvoicePaymentModal from "@/components/AdminInvoicePaymentModal";
import { productPreviewImageUrl } from "@/lib/product-image";
import type { QuoteRecord } from "@/lib/quotes-store";
import type { ComputedQuote, QuoteInput, QuoteLineInput, QuoteLineResult, QuoteSizeInput } from "@/lib/quote";
import type { Customer, DecorationOption, PaymentTermOption, TaxRateOption } from "@/lib/types";
import type { ManualQuoteProduct } from "@/app/api/admin/quote/manual-product/route";
import { PARTNER_CUSTOMER_IDS } from "@/lib/partner-orders";
import type { ManualQuoteSearchResult } from "@/app/api/admin/quote/search-products/route";

type Catalog = "sanmar" | "ss" | "custom";
const CATALOGS: { id: Catalog; label: string }[] = [
  { id: "sanmar", label: "SanMar" },
  { id: "ss", label: "S&S Activewear" },
  { id: "custom", label: "My products" },
];

// One garment (style + color) inside a line item.
type StyleDraft = {
  uid: string;
  lineId: string;
  original?: QuoteLineInput;
  catalog: Catalog;
  styleNumber: string;
  productLabel: string;
  colorName: string;
  qty: Record<string, string>;
  // Per-size overrides of the catalog cost / markup %. Blank = catalog pricing.
  cost: Record<string, string>;
  markup: Record<string, string>;
  showMore: boolean;
};

// A line item being added or edited: one decoration shared by one or more
// garments. Saved as one quote line per garment; they share the decoration,
// price column and line-item number, so they price together at the combined
// quantity (same grouping the classic builder uses).
type LineDraft = {
  indexes: number[]; // positions of the saved lines being edited; [] = new
  decorationId: string;
  priceColumnId: string;
  lineItem: number;
  taxable: boolean;
  personalization: string;
  decorationName: string; // what the customer sees instead of the decoration's own name ("" = use it)
  styles: StyleDraft[];
};

type LineGroup = { key: string; indexes: number[] };

type Details = {
  customer: { id?: string; name: string; company: string; email: string } | null;
  quoteDate: string;
  dueDate: string;
  depositPercent: number;
  taxRatePercent: number;
  // "Add payment link" tick box: the Pay online button + QR on the PDF and email.
  paymentLink: boolean;
  // "For partner's customer" (QuoteInput.partnerCustomer) — partners only.
  partnerCustomer: boolean;
};

// Whether a record's PDF/email carries the pay link: a quote only when
// showPaymentLink is set, an invoice unless hidePaymentLink is set
// (see QuoteInput in lib/quote.ts).
function hasPaymentLink(isInvoice: boolean, input?: QuoteInput): boolean {
  return isInvoice ? !input?.hidePaymentLink : Boolean(input?.showPaymentLink);
}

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

function blankStyle(): StyleDraft {
  return { uid: newLineId(), lineId: newLineId(), catalog: "sanmar", styleNumber: "", productLabel: "", colorName: "", qty: {}, cost: {}, markup: {}, showMore: false };
}

function styleFromLine(line: QuoteLineInput): StyleDraft {
  const qty: Record<string, string> = {};
  const cost: Record<string, string> = {};
  const markup: Record<string, string> = {};
  for (const sz of line.sizes) {
    if (sz.quantity > 0) qty[sz.size] = String(sz.quantity);
    if (typeof sz.garmentCostOverride === "number") cost[sz.size] = String(sz.garmentCostOverride);
    if (typeof sz.garmentMarkupPercentOverride === "number") markup[sz.size] = String(sz.garmentMarkupPercentOverride);
  }
  return {
    uid: newLineId(),
    lineId: line.lineId || newLineId(),
    original: line,
    catalog: line.catalogSource === "ss" ? "ss" : line.catalogSource === "custom" ? "custom" : "sanmar",
    styleNumber: line.styleNumber ?? "",
    productLabel: line.styleNumber ?? "",
    colorName: line.colorName ?? "",
    qty,
    cost,
    markup,
    showMore: Object.keys(cost).length > 0 || Object.keys(markup).length > 0,
  };
}

const groupKeyOf = (l: QuoteLineInput) => `${l.decorationId ?? ""}::${l.priceColumnId ?? ""}::${l.lineItem ?? 0}`;

// Lines that share a decoration, price column and line-item number are one
// line item. Custom / customer-supplied lines stay on their own (they are
// edited in the classic builder).
function groupLines(lines: QuoteLineInput[]): LineGroup[] {
  const groups: LineGroup[] = [];
  const byKey = new Map<string, LineGroup>();
  lines.forEach((l, i) => {
    if (l.customerSupplied) {
      groups.push({ key: `manual-${i}`, indexes: [i] });
      return;
    }
    const key = groupKeyOf(l);
    const g = byKey.get(key);
    if (g) g.indexes.push(i);
    else {
      const ng = { key, indexes: [i] };
      byKey.set(key, ng);
      groups.push(ng);
    }
  });
  return groups;
}

// A line-item number that keeps this group separate from every other line
// with the same decoration + price column.
function freeLineItem(lines: QuoteLineInput[], skip: number[], decorationId: string, priceColumnId: string, preferred: number): number {
  const used = new Set<number>();
  lines.forEach((l, i) => {
    if (skip.includes(i)) return;
    if ((l.decorationId ?? "") === decorationId && (l.priceColumnId ?? "") === priceColumnId) used.add(l.lineItem ?? 0);
  });
  if (!used.has(preferred)) return preferred;
  for (let n = 0; n < 100; n++) if (!used.has(n)) return n;
  return preferred;
}

function blankDraft(): LineDraft {
  return { indexes: [], decorationId: "", priceColumnId: "", lineItem: 0, taxable: true, personalization: "", decorationName: "", styles: [blankStyle()] };
}

function draftFromGroup(lines: QuoteLineInput[], indexes: number[]): LineDraft {
  const first = lines[indexes[0]];
  return {
    indexes,
    decorationId: first.decorationId ?? "",
    priceColumnId: first.priceColumnId ?? "",
    lineItem: first.lineItem ?? 0,
    taxable: indexes.every((i) => lines[i].taxable !== false),
    personalization: first.personalization ?? "",
    decorationName: first.decorationName ?? "",
    styles: indexes.map((i) => styleFromLine(lines[i])),
  };
}

const num = (v: string | undefined): number | null => {
  if (v === undefined || v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

// The quote lines a draft turns into (garments with no quantity are left out).
function linesFromDraft(d: LineDraft, allLines: QuoteLineInput[], sizeOrders: Record<string, string[]>): QuoteLineInput[] {
  const lineItem = freeLineItem(allLines, d.indexes, d.decorationId, d.decorationId ? d.priceColumnId : "", d.lineItem);
  const out: QuoteLineInput[] = [];
  d.styles.forEach((st) => {
    if (!st.styleNumber || !st.colorName) return;
    const order = sizeOrders[st.uid] ?? [];
    const originalBySize = new Map((st.original?.sizes ?? []).map((x) => [x.size, x] as const));
    const names = [...order, ...Object.keys(st.qty).filter((n) => !order.includes(n))];
    const sizes: QuoteSizeInput[] = [];
    for (const name of names) {
      const quantity = Math.max(0, Math.floor(Number(st.qty[name]) || 0));
      if (quantity <= 0) continue;
      // Keep anything already stored on this size (e.g. a custom unit price).
      const size: QuoteSizeInput = { ...(originalBySize.get(name) ?? {}), size: name, quantity };
      const c = num(st.cost[name]);
      const m = num(st.markup[name]);
      if (c === null) delete size.garmentCostOverride;
      else size.garmentCostOverride = c;
      if (m === null) delete size.garmentMarkupPercentOverride;
      else size.garmentMarkupPercentOverride = m;
      sizes.push(size);
    }
    if (sizes.length === 0) return;
    const line: QuoteLineInput = {
      ...(st.original ?? {}),
      lineId: st.lineId,
      styleNumber: st.styleNumber,
      catalogSource: st.catalog === "ss" || st.catalog === "sanmar" ? st.catalog : undefined,
      colorName: st.colorName,
      sizes,
      decorationId: d.decorationId || undefined,
      priceColumnId: d.decorationId && d.priceColumnId ? d.priceColumnId : undefined,
      taxable: d.taxable,
    };
    if (lineItem) line.lineItem = lineItem;
    else delete line.lineItem;
    // Every garment in the line item carries the same customer-facing name.
    if (d.decorationId && d.decorationName.trim()) line.decorationName = d.decorationName.trim();
    else delete line.decorationName;
    // "Location details" lives on the first garment; others keep their own.
    if (out.length === 0) line.personalization = d.personalization.trim() || undefined;
    out.push(line);
  });
  return out;
}

const fieldCls =
  "w-full rounded-lg border border-admin-ink/20 bg-admin-card px-3 py-2 text-sm text-admin-ink focus:outline-none focus:ring-2 focus:ring-admin-accent/40";
const labelCls = "block text-xs font-medium text-admin-ink/70 mb-1";
const primaryBtn =
  "text-sm font-semibold px-4 py-2 rounded-xl bg-green-600 text-white hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed";
const ghostBtn = "text-sm px-3 py-2 rounded-xl border border-admin-ink/20 text-admin-ink hover:bg-admin-ink/5 disabled:opacity-40";

export default function QuoteFlow({
  quoteId,
  startAdding = false,
  createAs = "quote",
  initialCustomerId,
}: {
  quoteId?: string;
  startAdding?: boolean;
  // A brand-new record starts as a quote (default) or an invoice; the
  // "+ New invoice" buttons pass "invoice" (see app/admin/quote-flow/new).
  createAs?: "quote" | "invoice";
  // Pre-picks this saved customer (the customer page's "+ New quote/invoice").
  initialCustomerId?: string;
}) {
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
  const [actionBusy, setActionBusy] = useState<"invoice" | "order" | null>(null);
  // Record payment (invoice side): the same modal the classic builder and the
  // invoices list use, so cash/check/Zelle/card entries land in one place.
  const [paymentOpen, setPaymentOpen] = useState(false);

  // Convert to invoice: makes the linked invoice (or reuses the one already
  // made from this quote) and opens it here in the new flow.
  async function convertToInvoice() {
    if (!record) return;
    setActionBusy("invoice");
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${record.id}/convert`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.record?.id) throw new Error(data?.error ?? "Couldn't convert this quote to an invoice.");
      router.push(`/admin/quote-flow/${data.record.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't convert this quote to an invoice.");
      setActionBusy(null);
    }
  }

  // Convert to order: turns this record into an order in place (it keeps its
  // QT/INV number) and opens it in Orders.
  async function convertToOrder() {
    if (!record) return;
    setActionBusy("order");
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${record.id}/to-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error ?? "Couldn't convert this to an order.");
      router.push(`/admin/orders/${record.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't convert this to an order.");
      setActionBusy(null);
    }
  }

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
      // Quotes opt in (showPaymentLink); invoices opt out (hidePaymentLink).
      // Only the flag that applies to this record is touched.
      ...(record?.status === "invoice"
        ? { hidePaymentLink: d.paymentLink ? undefined : true }
        : { showPaymentLink: d.paymentLink ? true : undefined }),
      partnerCustomer: (d.partnerCustomer && !!d.customer.id && PARTNER_CUSTOMER_IDS.has(d.customer.id)) || undefined,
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
        body: JSON.stringify({ ...fields, lines: [], setupChargeIds: [], ...(createAs === "invoice" ? { kind: "invoice" } : {}) }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.record) return data?.error ?? (createAs === "invoice" ? "Couldn't create the invoice." : "Couldn't create the quote.");
      router.replace(`/admin/quote-flow/${(data.record as QuoteRecord).id}?add=1`);
      return null;
    } catch {
      return "Couldn't reach the server.";
    } finally {
      setSaving(false);
    }
  }

  async function saveLine(d: LineDraft, sizeOrders: Record<string, string[]>): Promise<boolean> {
    if (!record) return false;
    const all = record.input.lines;
    const built = linesFromDraft(d, all, sizeOrders);
    if (built.length === 0) return false;
    const at = d.indexes.length ? Math.min(...d.indexes) : all.length;
    const lines: QuoteLineInput[] = [];
    all.forEach((l, i) => {
      if (i === at) lines.push(...built);
      if (!d.indexes.includes(i)) lines.push(l);
    });
    if (at >= all.length) lines.push(...built);
    const saved = await saveInput({ ...record.input, lines });
    if (saved) setDraft(null);
    return Boolean(saved);
  }

  async function removeGroup(g: LineGroup) {
    if (!record) return;
    setMenuFor(null);
    if (!window.confirm(g.indexes.length > 1 ? "Remove this line item and all its garments from the quote?" : "Remove this line item from the quote?")) return;
    await saveInput({ ...record.input, lines: record.input.lines.filter((_, i) => !g.indexes.includes(i)) });
  }

  async function duplicateGroup(g: LineGroup) {
    if (!record) return;
    setMenuFor(null);
    const all = record.input.lines;
    const first = all[g.indexes[0]];
    // A new line-item number keeps the copy separate from the original.
    const taken = new Set(all.filter((l) => (l.decorationId ?? "") === (first.decorationId ?? "") && (l.priceColumnId ?? "") === (first.priceColumnId ?? "")).map((l) => l.lineItem ?? 0));
    let n = 0;
    while (taken.has(n) && n < 99) n++;
    const copies = g.indexes.map((i) => {
      const c: QuoteLineInput = { ...all[i], lineId: newLineId() };
      if (!c.customerSupplied) {
        if (n) c.lineItem = n;
        else delete c.lineItem;
      }
      return c;
    });
    const last = Math.max(...g.indexes);
    const lines = [...all.slice(0, last + 1), ...copies, ...all.slice(last + 1)];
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

  const groups = useMemo(() => groupLines(record?.input.lines ?? []), [record]);
  const isInvoice = record?.status === "invoice";

  return (
    <AdminShell active={isInvoice || (!record && createAs === "invoice") ? "invoices" : "quotes"}>
      <Link
        href={isInvoice || (!record && createAs === "invoice") ? "/admin?tab=invoices" : "/admin?tab=quotes"}
        className="inline-block mb-3 text-sm text-admin-ink/60 hover:text-admin-ink"
      >
        {isInvoice || (!record && createAs === "invoice") ? "← All invoices" : "← All quotes"}
      </Link>

      {loading && <p className="text-sm text-admin-ink/70">Loading…</p>}
      {loadError && <p className="text-sm text-red-600">{loadError}</p>}

      {!quoteId && !record && (
        <div>
          <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight">{createAs === "invoice" ? "New invoice" : "New quote"}</h1>
          <p className="mt-1 text-sm text-admin-ink/70">
            Start with the customer and tax. The {createAs === "invoice" ? "invoice" : "quote"} gets its number as soon as you save, then you add items.
          </p>
          {!detailsOpen && (
            <button className={`${primaryBtn} mt-4`} onClick={() => setDetailsOpen(true)}>
              {createAs === "invoice" ? "Start the invoice" : "Start the quote"}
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
              <a
                className={ghostBtn}
                href={`/api/admin/quotes/${record.id}/pdf?mode=${isInvoice ? "invoice" : "customer"}`}
                target="_blank"
                rel="noreferrer"
              >
                Customer PDF
              </a>
              <a
                className={ghostBtn}
                href={`/api/admin/quotes/${record.id}/pdf?mode=internal`}
                target="_blank"
                rel="noreferrer"
                title="The company copy, with cost"
              >
                Company PDF
              </a>
              <a className={ghostBtn} href={`/api/admin/quotes/${record.id}/pdf?mode=work-order`} target="_blank" rel="noreferrer">
                Work order
              </a>
              {isInvoice && (
                <button className={ghostBtn} onClick={() => setPaymentOpen(true)}>
                  {(record.amountPaid ?? 0) >= record.computed.grandTotal - 0.005 && record.computed.grandTotal > 0
                    ? "Paid · payments"
                    : (record.amountPaid ?? 0) > 0
                      ? `Record payment · $${Math.max(0, record.computed.grandTotal - (record.amountPaid ?? 0)).toFixed(2)} due`
                      : "Record payment"}
                </button>
              )}
              {!isInvoice && (
                <button className={ghostBtn} disabled={actionBusy !== null} onClick={convertToInvoice}>
                  {actionBusy === "invoice" ? "Converting…" : record.linkedInvoiceId ? "View invoice" : "Convert to invoice"}
                </button>
              )}
              {record.order ? (
                <Link className={ghostBtn} href={`/admin/orders/${record.id}`}>
                  View order #{record.order.number}
                </Link>
              ) : (
                <button className={ghostBtn} disabled={actionBusy !== null} onClick={convertToOrder}>
                  {actionBusy === "order" ? "Converting…" : "Convert to order"}
                </button>
              )}
              <Link className={ghostBtn} href={`/admin/quotes/${record.id}`}>
                Open in classic builder
              </Link>
            </div>
          </div>

          {paymentOpen && (
            <AdminInvoicePaymentModal record={record} onClose={() => setPaymentOpen(false)} onUpdated={(r) => setRecord(r)} />
          )}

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
                <p className="text-sm text-admin-ink/70">
                  {hasPaymentLink(Boolean(isInvoice), record.input) ? "Payment link added" : "No payment link"}
                </p>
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
                {t === "items" ? `Items (${groups.length})` : "Notes"}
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
                {groups.map((g, gi) => {
                  const lines = g.indexes.map((i) => record.input.lines[i]);
                  const editingThis = draft !== null && draft.indexes.length > 0 && draft.indexes[0] === g.indexes[0];
                  return editingThis && draft ? (
                    <LineEditor
                      key={`edit-${g.key}`}
                      draft={draft}
                      setDraft={setDraft}
                      record={record}
                      decorations={decorations}
                      saving={saving}
                      onCancel={() => setDraft(null)}
                      onSave={saveLine}
                    />
                  ) : (
                    <LineSummary
                      key={`${g.key}-${g.indexes[0]}`}
                      number={gi + 1}
                      lines={lines}
                      results={g.indexes.map((i) => resultFor(record.input.lines[i], i))}
                      menuOpen={menuFor === gi}
                      onMenu={() => setMenuFor(menuFor === gi ? null : gi)}
                      disabled={Boolean(draft) || saving}
                      classicHref={`/admin/quotes/${record.id}`}
                      onEdit={() => {
                        setMenuFor(null);
                        setDraft(draftFromGroup(record.input.lines, g.indexes));
                      }}
                      onDuplicate={() => duplicateGroup(g)}
                      onRemove={() => removeGroup(g)}
                    />
                  );
                })}

                {draft && draft.indexes.length === 0 && (
                  <LineEditor
                    draft={draft}
                    setDraft={setDraft}
                    record={record}
                    decorations={decorations}
                    saving={saving}
                    onCancel={() => setDraft(null)}
                    onSave={saveLine}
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
          // Re-mounts once the customer list arrives so a customer passed in
          // from their page (initialCustomerId) starts picked.
          key={!record && initialCustomerId && customers.some((c) => c.id === initialCustomerId) ? "with-customer" : "plain"}
          record={record}
          createAs={createAs}
          initialCustomerId={initialCustomerId}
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
  createAs = "quote",
  initialCustomerId,
  customers,
  taxRates,
  paymentTerms,
  saving,
  onClose,
  onCustomerAdded,
  onSave,
}: {
  record: QuoteRecord | null;
  createAs?: "quote" | "invoice";
  initialCustomerId?: string;
  customers: Customer[];
  taxRates: TaxRateOption[];
  paymentTerms: PaymentTermOption[];
  saving: boolean;
  onClose: () => void;
  onCustomerAdded: (c: Customer) => void;
  onSave: (d: Details) => Promise<string | null>;
}) {
  const input = record?.input;
  // A customer passed in from their page (initialCustomerId) starts picked.
  const startCustomer = !input && initialCustomerId ? customers.find((c) => c.id === initialCustomerId) : undefined;
  const [customer, setCustomer] = useState<Details["customer"]>(
    input?.customerName
      ? { id: input.customerId, name: input.customerName, company: input.customerCompany ?? "", email: input.customerEmail ?? "" }
      : startCustomer
        ? {
            id: startCustomer.id,
            name: startCustomer.contactName || startCustomer.name,
            company: startCustomer.contactName ? startCustomer.name : startCustomer.company ?? "",
            email: startCustomer.email ?? "",
          }
        : null
  );
  const [query, setQuery] = useState("");
  const [quoteDate, setQuoteDate] = useState(input?.quoteDate?.slice(0, 10) || todayIso());
  const [dueDate, setDueDate] = useState(input?.dueDate?.slice(0, 10) ?? "");
  const [depositPercent, setDepositPercent] = useState(input?.depositPercent ?? startCustomer?.defaultDepositPercent ?? 100);
  const [taxRatePercent, setTaxRatePercent] = useState<number | null>(input ? input.taxRatePercent ?? 0 : null);
  const isInvoice = record ? record.status === "invoice" : createAs === "invoice";
  const [paymentLink, setPaymentLink] = useState(() => hasPaymentLink(isInvoice, input));
  const [partnerCustomer, setPartnerCustomer] = useState(() => input?.partnerCustomer ?? false);
  const isPartner = !!customer?.id && PARTNER_CUSTOMER_IDS.has(customer.id);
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
    const problem = await onSave({ customer, quoteDate, dueDate, depositPercent, taxRatePercent, paymentLink, partnerCustomer });
    if (problem) setErr(problem);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-admin-ink/50 p-4 overflow-y-auto" role="dialog" aria-modal="true" aria-label={adding ? "New customer" : record ? (isInvoice ? "Invoice details" : "Quote details") : isInvoice ? "New invoice" : "New quote"}>
      <div className="w-full max-w-xl rounded-2xl bg-admin-card p-5 sm:p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 mb-4">
          <h2 className="text-xl font-bold text-admin-ink">{adding ? "New customer" : record ? (isInvoice ? "Invoice details" : "Quote details") : isInvoice ? "New invoice" : "New quote"}</h2>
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
              <label className={labelCls} htmlFor="qf-qdate">{isInvoice ? "Invoice date" : "Quote date"}</label>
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
            <div className="sm:col-span-2">
              <label className="flex items-start gap-2 text-sm text-admin-ink cursor-pointer">
                <input
                  id="qf-paylink"
                  type="checkbox"
                  className="mt-0.5 h-4 w-4"
                  checked={paymentLink}
                  onChange={(e) => setPaymentLink(e.target.checked)}
                />
                <span>
                  Add payment link
                  <span className="block text-xs text-admin-ink/70">
                    Puts the Pay online button and QR code on the {isInvoice ? "invoice" : "quote"} PDF and email.
                  </span>
                </span>
              </label>
            </div>
            {isPartner && (
              <div className="sm:col-span-2">
                <label className="flex items-start gap-2 text-sm text-admin-ink cursor-pointer">
                  <input
                    id="qf-partner-customer"
                    type="checkbox"
                    className="mt-0.5 h-4 w-4"
                    checked={partnerCustomer}
                    onChange={(e) => {
                      setPartnerCustomer(e.target.checked);
                      if (e.target.checked) setPaymentLink(false);
                    }}
                  />
                  <span>
                    For partner&apos;s customer
                    <span className="block text-xs text-admin-ink/70">
                      Priced at your retail for their customer. It shows on the partner site so they can add their markup. Leave off when you&apos;re billing the partner.
                    </span>
                  </span>
                </label>
              </div>
            )}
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
// A saved line item, collapsed: one decoration, one row per garment
// ---------------------------------------------------------------------------
function LineSummary({
  number,
  lines,
  results,
  menuOpen,
  onMenu,
  disabled,
  classicHref,
  onEdit,
  onDuplicate,
  onRemove,
}: {
  number: number;
  lines: QuoteLineInput[];
  results: (QuoteLineResult | undefined)[];
  menuOpen: boolean;
  onMenu: () => void;
  disabled: boolean;
  classicHref: string;
  onEdit: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const first = lines[0];
  const firstResult = results[0];
  const manual = Boolean(first.customerSupplied);
  const title = firstResult?.decorationDisplayName
    ? `${firstResult.decorationDisplayName} (${firstResult.decorationLabel})`
    : (firstResult?.decorationLabel ?? (manual ? "Custom item" : "Garment only"));
  const quantity = lines.reduce((n, l, i) => n + (results[i]?.quantity ?? l.sizes.reduce((q, s) => q + s.quantity, 0)), 0);
  const priced = results.every(Boolean);
  const total = results.reduce((n, r) => n + (r?.subtotal ?? 0), 0);
  const details = lines.map((l) => l.personalization).filter(Boolean);
  return (
    <article className="rounded-2xl border border-admin-ink/10 bg-admin-card p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <span className="text-sm font-semibold text-admin-ink/60 w-5 shrink-0">{number}</span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-admin-ink">{title}</h3>
            {firstResult?.priceColumnLabel && <p className="text-xs text-admin-ink/70">{firstResult.priceColumnLabel}</p>}
          </div>
        </div>
        <div className="flex items-center gap-4">
          <dl className="flex items-center gap-4 text-sm">
            <div>
              <dt className="text-xs text-admin-ink/60">Quantity</dt>
              <dd className="font-semibold text-admin-ink">{quantity}</dd>
            </div>
            <div>
              <dt className="text-xs text-admin-ink/60">Total</dt>
              <dd className="font-semibold text-admin-ink">{priced ? money(total) : "—"}</dd>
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

      <div className="mt-3 space-y-2">
        {lines.map((line, i) => (
          <StyleSummaryRow key={line.lineId ?? i} line={line} result={results[i]} />
        ))}
      </div>
      {details.length > 0 && <p className="mt-2 text-xs text-admin-ink/70">Details: {details.join(" · ")}</p>}
    </article>
  );
}

function StyleSummaryRow({ line, result }: { line: QuoteLineInput; result?: QuoteLineResult }) {
  const manual = Boolean(line.customerSupplied);
  const thumb = useLineThumb(manual ? undefined : line);
  const product = manual ? line.itemDescription : result ? result.productName || result.brandName : line.styleNumber;
  const sizes = result?.sizes ?? [];
  return (
    <div className="flex flex-col lg:flex-row lg:items-center gap-4 rounded-xl border border-admin-ink/10 p-3">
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
  );
}

// One product lookup per style + catalog, shared by photos and the editor.
const productCache = new Map<string, Promise<ManualQuoteProduct | null>>();
function loadProduct(styleNumber: string, catalog: Catalog): Promise<ManualQuoteProduct | null> {
  const key = `${catalog}:${styleNumber.toUpperCase()}`;
  let p = productCache.get(key);
  if (!p) {
    p = fetch(`/api/admin/quote/manual-product?style=${encodeURIComponent(styleNumber)}&catalog=${catalog}`)
      .then(async (r) => (r.ok ? ((await r.json())?.product as ManualQuoteProduct) ?? null : null))
      .catch(() => null);
    productCache.set(key, p);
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
// A line item being added or edited
// ---------------------------------------------------------------------------
type ProductEntry = ManualQuoteProduct | "missing";

function LineEditor({
  draft,
  setDraft,
  record,
  decorations,
  saving,
  onCancel,
  onSave,
}: {
  draft: LineDraft;
  setDraft: (d: LineDraft) => void;
  record: QuoteRecord;
  decorations: DecorationOption[];
  saving: boolean;
  onCancel: () => void;
  onSave: (d: LineDraft, sizeOrders: Record<string, string[]>) => Promise<boolean>;
}) {
  const [products, setProducts] = useState<Record<string, ProductEntry>>({});
  const [preview, setPreview] = useState<Record<string, QuoteLineResult> | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Load colors, sizes and prices for every garment's product.
  const wanted = draft.styles.filter((s) => s.styleNumber).map((s) => `${s.catalog}:${s.styleNumber}`);
  const wantedKey = [...new Set(wanted)].sort().join("|");
  useEffect(() => {
    if (!wantedKey) return;
    let alive = true;
    for (const key of wantedKey.split("|")) {
      const [catalog, ...rest] = key.split(":");
      loadProduct(rest.join(":"), catalog as Catalog).then((p) => {
        if (alive) setProducts((prev) => (prev[key] ? prev : { ...prev, [key]: p ?? "missing" }));
      });
    }
    return () => {
      alive = false;
    };
  }, [wantedKey]);

  const productFor = (s: StyleDraft): ProductEntry | undefined => (s.styleNumber ? products[`${s.catalog}:${s.styleNumber}`] : undefined);
  const colorFor = (s: StyleDraft) => {
    const p = productFor(s);
    return p && p !== "missing" ? p.colors.find((c) => c.colorName === s.colorName) : undefined;
  };
  const sizeOrders: Record<string, string[]> = {};
  for (const s of draft.styles) sizeOrders[s.uid] = (colorFor(s)?.sizes ?? []).map((x) => x.name);
  const sizeOrdersKey = JSON.stringify(sizeOrders);

  const qtyOf = (s: StyleDraft) => Object.values(s.qty).reduce((n, v) => n + Math.max(0, Math.floor(Number(v) || 0)), 0);
  const totalQty = draft.styles.reduce((n, s) => n + qtyOf(s), 0);
  const decoration = decorations.find((d) => d.id === draft.decorationId);
  const columns = decoration?.priceColumns ?? [];
  const needsColumn = columns.length > 0 && !draft.priceColumnId;
  // A garment that has been started must be finished (product + color).
  const unfinished = draft.styles.some((s) => (s.styleNumber && !s.colorName) || (!s.styleNumber && qtyOf(s) > 0));
  const ready = totalQty > 0 && !needsColumn && !unfinished;

  // Live pricing for this line item, priced together with the rest of the quote.
  const candidateKey = ready ? JSON.stringify(linesFromDraft(draft, record.input.lines, sizeOrders)) : "";
  useEffect(() => {
    if (!candidateKey) return;
    let alive = true;
    const t = setTimeout(() => {
      const built = JSON.parse(candidateKey) as QuoteLineInput[];
      const lines = [...record.input.lines.filter((_, i) => !draft.indexes.includes(i)), ...built];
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
            setProblem(d?.error ?? "Couldn't price this line item.");
            return;
          }
          const byId: Record<string, QuoteLineResult> = {};
          for (const l of (d.quote as ComputedQuote).lines) if (l.lineId) byId[l.lineId] = l;
          setProblem(null);
          setPreview(byId);
        })
        .catch(() => alive && setPreview(null))
        .finally(() => alive && setPreviewing(false));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // candidateKey carries everything that affects the price.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidateKey, record.input]);

  const shown = ready ? preview : null;
  const lineTotal = shown ? draft.styles.reduce((n, s) => n + (shown[s.lineId]?.subtotal ?? 0), 0) : null;
  const decoEach = shown ? draft.styles.map((s) => shown[s.lineId]?.sizes[0]?.decorationUnitPrice).find((v) => typeof v === "number") : undefined;

  const setStyle = (uid: string, patch: Partial<StyleDraft>) =>
    setDraft({ ...draft, styles: draft.styles.map((s) => (s.uid === uid ? { ...s, ...patch } : s)) });

  return (
    <section aria-label={draft.indexes.length === 0 ? "New line item" : "Edit line item"} className="rounded-2xl border-2 border-admin-accent/40 bg-admin-card p-4 shadow-sm">
      <div className="grid gap-3 md:grid-cols-12">
        <div className="md:col-span-4">
          <label className={labelCls} htmlFor="qf-deco">Decoration</label>
          <select id="qf-deco" className={fieldCls} value={draft.decorationId} onChange={(e) => setDraft({ ...draft, decorationId: e.target.value, priceColumnId: "" })}>
            <option value="">None — garment only</option>
            {decorations.map((d) => (
              <option key={d.id} value={d.id}>{d.label}</option>
            ))}
          </select>
        </div>
        {columns.length > 0 && (
          <div className="md:col-span-3">
            <label className={labelCls} htmlFor="qf-column">Locations or size</label>
            <select id="qf-column" className={fieldCls} value={draft.priceColumnId} onChange={(e) => setDraft({ ...draft, priceColumnId: e.target.value })}>
              <option value="">Choose…</option>
              {columns.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </div>
        )}
        <div className={columns.length > 0 ? "md:col-span-5" : "md:col-span-8"}>
          <label className={labelCls} htmlFor="qf-details">Location details (optional)</label>
          <input id="qf-details" className={fieldCls} placeholder="e.g. front center and full back" value={draft.personalization} onChange={(e) => setDraft({ ...draft, personalization: e.target.value })} />
        </div>
        {draft.decorationId && (
          <div className="md:col-span-4">
            <label className={labelCls} htmlFor="qf-deco-name">Name the customer sees (optional)</label>
            <input
              id="qf-deco-name"
              className={fieldCls}
              maxLength={60}
              placeholder={decorations.find((d) => d.id === draft.decorationId)?.label ?? ""}
              value={draft.decorationName}
              onChange={(e) => setDraft({ ...draft, decorationName: e.target.value })}
            />
            <p className="mt-1 text-xs text-admin-ink/70">Changes the wording on the quote, invoice and pay page only. Pricing and the work order stay the same.</p>
          </div>
        )}
      </div>

      <div className="mt-4 space-y-3">
        {draft.styles.map((s, i) => (
          <StyleEditor
            key={s.uid}
            index={i}
            style={s}
            product={productFor(s)}
            result={shown?.[s.lineId]}
            autoFocus={draft.styles.length === 1 || i === draft.styles.length - 1}
            canDelete={draft.styles.length > 1}
            onChange={(patch) => setStyle(s.uid, patch)}
            onCopy={() => {
              // Same garment at catalog pricing, with no quantities yet.
              const copy: StyleDraft = { ...s, uid: newLineId(), lineId: newLineId(), original: undefined, qty: {}, cost: {}, markup: {}, showMore: false };
              const at = draft.styles.findIndex((x) => x.uid === s.uid);
              setDraft({ ...draft, styles: [...draft.styles.slice(0, at + 1), copy, ...draft.styles.slice(at + 1)] });
            }}
            onDelete={() => setDraft({ ...draft, styles: draft.styles.filter((x) => x.uid !== s.uid) })}
          />
        ))}
        <div className="flex justify-end">
          <button className="text-sm font-medium text-admin-accent hover:underline" onClick={() => setDraft({ ...draft, styles: [...draft.styles, blankStyle()] })}>
            + Add style
          </button>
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
            <dd className="font-semibold text-admin-ink">{typeof decoEach === "number" ? money(decoEach) : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-admin-ink/60">Line total</dt>
            <dd className="font-semibold text-admin-ink">{lineTotal !== null ? money(lineTotal) : previewing ? "Pricing…" : "—"}</dd>
          </div>
          <label className="flex items-center gap-2 text-sm text-admin-ink">
            <input type="checkbox" className="h-4 w-4" checked={draft.taxable} onChange={(e) => setDraft({ ...draft, taxable: e.target.checked })} />
            Taxable
          </label>
        </dl>
        <div className="flex items-center gap-2">
          <button className={ghostBtn} onClick={onCancel} disabled={saving}>Cancel</button>
          <button className={primaryBtn} disabled={!ready || saving} onClick={() => onSave(draft, JSON.parse(sizeOrdersKey) as Record<string, string[]>)}>
            {saving ? "Saving…" : "Save line item"}
          </button>
        </div>
      </div>
      {problem && <p role="alert" className="mt-2 text-sm text-red-700">{problem}</p>}
      {!ready && draft.styles.some((s) => s.styleNumber) && (
        <p className="mt-2 text-xs text-admin-ink/70">
          {needsColumn
            ? "Choose the locations or size for this decoration to see the price."
            : unfinished
              ? "Finish each style: pick its product and color, or delete the style."
              : "Enter a quantity for at least one size."}
        </p>
      )}
    </section>
  );
}

// One garment inside the line item: catalog → product → color, then its size grid.
function StyleEditor({
  index,
  style,
  product,
  result,
  autoFocus,
  canDelete,
  onChange,
  onCopy,
  onDelete,
}: {
  index: number;
  style: StyleDraft;
  product?: ProductEntry;
  result?: QuoteLineResult;
  autoFocus: boolean;
  canDelete: boolean;
  onChange: (patch: Partial<StyleDraft>) => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ManualQuoteSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const id = `qf-s${index}`;

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      setSearching(true);
      fetch(`/api/admin/quote/search-products?q=${encodeURIComponent(q)}&catalog=${style.catalog}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => alive && setResults((d?.results as ManualQuoteSearchResult[]) ?? []))
        .catch(() => alive && setResults([]))
        .finally(() => alive && setSearching(false));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [query, style.catalog]);

  const loaded = product && product !== "missing" ? product : null;
  const color = loaded?.colors.find((c) => c.colorName === style.colorName);
  const sizeRows = color?.sizes ?? [];
  const totalQty = Object.values(style.qty).reduce((n, v) => n + Math.max(0, Math.floor(Number(v) || 0)), 0);
  const priced = new Map((result?.sizes ?? []).map((s) => [s.size, s] as const));
  const image = color?.imageUrl ? productPreviewImageUrl(color.imageUrl, color.imageFallbackUrl) : null;
  const hasOverrides = Object.values(style.cost).some((v) => v.trim() !== "") || Object.values(style.markup).some((v) => v.trim() !== "");
  const cellInput = "w-16 rounded-md border border-admin-ink/20 px-2 py-1.5 text-center text-sm focus:outline-none focus:ring-2 focus:ring-admin-accent/40";
  const rowLabel = "pr-3 py-1.5 text-left text-xs font-medium text-admin-ink/60 whitespace-nowrap";
  const cell = "px-2 py-1.5 text-center border border-admin-ink/10";

  // Garment price for a size: the server's number once priced, else an estimate.
  const garmentPrice = (s: (typeof sizeRows)[number]): number => {
    const p = priced.get(s.name);
    if (p) return p.garmentUnitPrice;
    const c = num(style.cost[s.name]);
    const m = num(style.markup[s.name]);
    if (c === null && m === null) return s.price;
    return (c ?? s.cost) * (1 + (m ?? s.markupPercent) / 100);
  };

  return (
    <div className="rounded-xl border border-admin-ink/10 p-3">
      <div className="grid gap-3 md:grid-cols-12">
        <div className="md:col-span-3">
          <label className={labelCls} htmlFor={`${id}-catalog`}>Catalog</label>
          <select
            id={`${id}-catalog`}
            className={fieldCls}
            value={style.catalog}
            onChange={(e) => {
              setResults([]);
              onChange({ catalog: e.target.value as Catalog, styleNumber: "", productLabel: "", colorName: "", qty: {}, cost: {}, markup: {} });
            }}
          >
            {CATALOGS.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <div className="md:col-span-5 relative">
          <label className={labelCls} htmlFor={`${id}-product`}>Product</label>
          {style.styleNumber ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-admin-ink/20 px-3 py-2">
              <span className="text-sm text-admin-ink truncate">{loaded?.productName ?? style.productLabel}</span>
              <button className="text-sm text-admin-accent underline shrink-0" onClick={() => onChange({ styleNumber: "", productLabel: "", colorName: "", qty: {}, cost: {}, markup: {} })}>
                Change
              </button>
            </div>
          ) : (
            <>
              <input
                id={`${id}-product`}
                className={fieldCls}
                placeholder="Style number or name, e.g. PC55"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
                autoFocus={autoFocus}
              />
              {query.trim().length >= 2 && (
                <ul className="absolute left-0 right-0 z-10 mt-1 max-h-72 overflow-y-auto rounded-lg border border-admin-ink/15 bg-admin-card shadow-lg">
                  {searching && results.length === 0 && <li className="px-3 py-2 text-sm text-admin-ink/70">Searching…</li>}
                  {!searching && results.length === 0 && <li className="px-3 py-2 text-sm text-admin-ink/70">No products match that.</li>}
                  {results.map((r) => (
                    <li key={r.styleNumber}>
                      <button
                        className="w-full text-left px-3 py-2 hover:bg-admin-ink/5"
                        onClick={() => {
                          onChange({ styleNumber: r.styleNumber, productLabel: r.name, colorName: "", qty: {}, cost: {}, markup: {} });
                          setQuery("");
                          setResults([]);
                        }}
                      >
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
        <div className="md:col-span-4">
          <label className={labelCls} htmlFor={`${id}-color`}>Color</label>
          <select id={`${id}-color`} className={fieldCls} value={style.colorName} disabled={!loaded} onChange={(e) => onChange({ colorName: e.target.value })}>
            <option value="">{!style.styleNumber ? "Pick a product first" : loaded ? "Choose a color…" : product === "missing" ? "No colors found" : "Loading colors…"}</option>
            {loaded?.colors.map((c) => (
              <option key={c.colorName} value={c.colorName}>{c.colorName}</option>
            ))}
          </select>
        </div>
      </div>

      {product === "missing" && (
        <p className="mt-3 text-sm text-red-700">Couldn&rsquo;t load {style.styleNumber} from this catalog. Try another catalog, or use the classic builder for this item.</p>
      )}

      {color && (
        <div className="mt-3 flex flex-col lg:flex-row gap-4">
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
                  <th scope="row" className={rowLabel}>Size</th>
                  {sizeRows.map((s) => (
                    <th key={s.name} scope="col" className="px-2 py-1.5 text-center font-semibold border border-admin-ink/10 bg-admin-ink/5 min-w-16">{s.name}</th>
                  ))}
                  <th scope="col" className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10 bg-admin-ink/5">Total</th>
                </tr>
                <tr>
                  <th scope="row" className={rowLabel}>Quantity</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className="p-1 border border-admin-ink/10">
                      <input
                        aria-label={`Quantity, size ${s.name}, style ${index + 1}`}
                        inputMode="numeric"
                        className={cellInput}
                        value={style.qty[s.name] ?? ""}
                        placeholder="0"
                        onChange={(e) => onChange({ qty: { ...style.qty, [s.name]: e.target.value.replace(/[^0-9]/g, "") } })}
                      />
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10">{totalQty}</td>
                </tr>
                {style.showMore && (
                  <>
                    <tr>
                      <th scope="row" className={rowLabel}>Item cost</th>
                      {sizeRows.map((s) => (
                        <td key={s.name} className="p-1 border border-admin-ink/10">
                          <input
                            aria-label={`Item cost, size ${s.name}, style ${index + 1}`}
                            inputMode="decimal"
                            className={cellInput}
                            value={style.cost[s.name] ?? ""}
                            placeholder={s.cost.toFixed(2)}
                            onChange={(e) => onChange({ cost: { ...style.cost, [s.name]: e.target.value.replace(/[^0-9.]/g, "") } })}
                          />
                        </td>
                      ))}
                      <td className="border border-admin-ink/10" />
                    </tr>
                    <tr>
                      <th scope="row" className={rowLabel}>Item markup (%)</th>
                      {sizeRows.map((s) => (
                        <td key={s.name} className="p-1 border border-admin-ink/10">
                          <input
                            aria-label={`Item markup percent, size ${s.name}, style ${index + 1}`}
                            inputMode="decimal"
                            className={cellInput}
                            value={style.markup[s.name] ?? ""}
                            placeholder={String(Math.round(s.markupPercent * 100) / 100)}
                            onChange={(e) => onChange({ markup: { ...style.markup, [s.name]: e.target.value.replace(/[^0-9.]/g, "") } })}
                          />
                        </td>
                      ))}
                      <td className="border border-admin-ink/10" />
                    </tr>
                  </>
                )}
                <tr>
                  <th scope="row" className={rowLabel}>Item price</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className={cell}>{garmentPrice(s).toFixed(2)}</td>
                  ))}
                  <td className="border border-admin-ink/10" />
                </tr>
                <tr>
                  <th scope="row" className={rowLabel}>Price each</th>
                  {sizeRows.map((s) => {
                    const p = priced.get(s.name);
                    return <td key={s.name} className={`${cell} font-medium`}>{p ? p.unitPrice.toFixed(2) : "—"}</td>;
                  })}
                  <td className="px-3 py-1.5 text-center font-semibold border border-admin-ink/10">{result ? money(result.subtotal) : "—"}</td>
                </tr>
                <tr>
                  <th scope="row" className={rowLabel}>In stock</th>
                  {sizeRows.map((s) => (
                    <td key={s.name} className={`${cell} text-xs text-admin-ink/70`}>{typeof s.inventory === "number" ? s.inventory : "—"}</td>
                  ))}
                  <td className="border border-admin-ink/10" />
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-end gap-x-5 gap-y-2 text-sm">
        {color && (
          <button className="font-medium text-admin-accent hover:underline" aria-expanded={style.showMore} onClick={() => onChange({ showMore: !style.showMore })}>
            {style.showMore ? "Show less" : "Show more (cost and markup)"}
          </button>
        )}
        {hasOverrides && (
          <button className="font-medium text-red-700 hover:underline" onClick={() => onChange({ cost: {}, markup: {} })}>
            Revert to catalog pricing
          </button>
        )}
        {style.styleNumber && (
          <button className="font-medium text-admin-accent hover:underline" onClick={onCopy}>Copy style</button>
        )}
        {canDelete && (
          <button className="font-medium text-red-700 hover:underline" onClick={onDelete}>Delete style</button>
        )}
      </div>
    </div>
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
