"use client";

import { PARTNER_CUSTOMER_IDS } from "@/lib/partner-orders";
import { itemPhotoUrl } from "@/lib/item-photo";
import PitbullHatPicker from "./PitbullHatPicker";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ComputedQuote, QuoteLineInput, QuoteSizeInput, MILITARY_DISCOUNT_PERCENT } from "@/lib/quote";
import type { JobFolderMockup, QuoteRecord } from "@/lib/quotes-store";
import {
  DecorationOption,
  SetupChargeType,
  PaymentTermOption,
  TaxRateOption,
  GarmentMarkupBreakpoint,
} from "@/lib/types";
import { getMarkupPercentForCost } from "@/lib/garment-markup";
import { formatUSD } from "@/lib/pricing";
import { responseToNamedObjectUrl } from "@/lib/client-download";
import {
  ManualQuoteProduct,
  ManualQuoteSizeRow,
  ManualQuoteColor,
} from "@/app/api/admin/quote/manual-product/route";
import { ManualQuoteSearchResult } from "@/app/api/admin/quote/search-products/route";
import { Customer, CustomerContact } from "@/lib/types";
import { productPreviewImageUrl } from "@/lib/product-image";
import AdminSendDocumentModal from "./AdminSendDocumentModal";

type CatalogSource = "sanmar" | "custom" | "ss" | "customer-supplied" | "pitbull";
const CATALOG_OPTIONS: { id: CatalogSource; label: string; disabled?: boolean }[] = [
  { id: "sanmar", label: "SanMar" },
  { id: "ss", label: "S&S Activewear" },
  { id: "pitbull", label: "Pitbull Cap (hats)" },
  { id: "custom", label: "Custom" },
  { id: "customer-supplied", label: "Customer-Supplied Item" },
];

export type PendingLine = QuoteLineInput & {
  key: string;
  brandName: string;
  productName: string;
  // Thumbnail for this exact color, carried over from the product/color
  // picker (see ManualQuoteColor.imageUrl) so the "Quote lines" list can
  // show a photo per line, mirroring the reference quoting tool — not
  // persisted with the saved quote record, so it's only present for lines
  // added this session, not ones loaded back from a saved quote.
  imageUrl?: string;
  imageFallbackUrl?: string;
  // Which catalog this line's styleNumber came from — set when a line is
  // added via the guided picker (see addLine) so "Copy Style" and inline
  // color-editing (see startEditLine) know which API to re-query for this
  // style's other colors, without the admin having to re-pick a catalog.
  // Not persisted with the saved quote record (same as imageUrl above), so
  // a line loaded back from a saved quote won't have it — inline color
  // editing falls back to trying every catalog in that case (see
  // fetchColorsForEdit).
  catalogSource?: CatalogSource;
};

// A one-off, ad-hoc charge added directly to this quote — e.g. a rush fee
// or a shipping surcharge. Distinct from Setup Charges (lib/types.ts's
// SetupChargeType), which are a named, reusable charge type managed on the
// "Setup Charges" tab; a misc fee only exists on this one quote. See
// lib/quote.ts's QuoteInput.miscFees.
type PendingMiscFee = {
  id: string;
  label: string;
  amount: number; // per-unit price
  quantity: number; // multiplies amount — e.g. a $0.35 polymailer x 50
  taxable: boolean;
  description?: string; // optional breakdown printed under the label
};

type PdfMode = "customer" | "internal" | "work-order" | "invoice";

// A size row for a customer-supplied "Apparel" or "Hat" item — unlike the
// catalog's SizeGrid (read-only columns pulled from the vendor feed), the
// admin types the size name themselves (so an arbitrary apparel size chart,
// or a hat's "One Size" row, can be added/renamed/removed freely) along
// with a manual cost and markup %; price is derived live from those two
// (see csRowPrice below), matching QuoteSizeInput.garmentCost/
// garmentMarkupPercent's cost -> markup -> price relationship in
// lib/quote.ts's computeQuote.
type CsPricedSizeRow = { size: string; quantity: number; cost: number; markupPercent: number };

const CS_APPAREL_SIZE_CHART = ["S", "M", "L", "XL", "2XL", "3XL"];

function csRowPrice(row: { cost: number; markupPercent: number }): number {
  return Math.round(row.cost * (1 + (row.markupPercent || 0) / 100) * 100) / 100;
}

function csDefaultRowsForType(itemType: "apparel" | "hat" | "other"): CsPricedSizeRow[] {
  if (itemType === "apparel") {
    return CS_APPAREL_SIZE_CHART.map((size) => ({ size, quantity: 0, cost: 0, markupPercent: 0 }));
  }
  if (itemType === "hat") {
    return [{ size: "One Size", quantity: 0, cost: 0, markupPercent: 0 }];
  }
  // "other" is unified onto the same editable grid as apparel/hat — just
  // seeded with a single generic row instead of a size chart.
  return [{ size: "Item", quantity: 0, cost: 0, markupPercent: 0 }];
}

// A row for the Custom catalog's "Add a garment" panel only (see
// CsCustomItemRows below) — unlike CsPricedSizeRow above (used for
// Customer-Supplied's apparel/hat/other grid, and for editing an
// already-added line's sizes), each row here is a fully independent item:
// its own Brand / Style number / Color, not just a size of whatever the
// admin picked at the top of the form. That's what lets "+ Add item
// row"/"Copy" build several totally different custom items (e.g. a tumbler
// and a koozie) in one go, sharing only the decoration/location settings
// chosen below the grid. Rows sharing the same brand+style+color (trimmed,
// case-insensitive — see csCustomItemGroupKey) are grouped into ONE quote
// line with multiple sizes when "Add to quote" runs, exactly like a real
// catalog line's multi-size grid — so same-item/different-size quantities
// still combine for the decoration's quantity price-break tier, while
// different items never do (each line prices off its own quantity — see
// lib/quote.ts's computeQuote).
type CsCustomItemRow = {
  brand: string;
  styleNumber: string;
  colorName: string;
  size: string;
  quantity: number;
  cost: number;
  markupPercent: number;
};

function csDefaultCustomItemRow(): CsCustomItemRow {
  return { brand: "", styleNumber: "", colorName: "", size: "", quantity: 0, cost: 0, markupPercent: 0 };
}

function csCustomItemGroupKey(r: CsCustomItemRow): string {
  return `${r.brand.trim().toLowerCase()}::${r.styleNumber.trim().toLowerCase()}::${r.colorName.trim().toLowerCase()}`;
}

// Editable size/cost/markup rows, shared by the "Add a garment" panel's
// Apparel/Hat/Other forms (both the free "Customer-Supplied Item" and the
// priced "Custom" catalog options — see CatalogSource) and the Items list's
// inline Edit view for an already-added line (see AdminQuoteBuilder's
// csPricedSizeRows state and startEditLine/saveEditLine's editDraftSizes
// adapter). showPricing hides the Cost $/Markup %/Price columns for a free
// customer-supplied item, where the garment is never charged for — only
// the size/quantity columns show in that case.
//
// Each row doesn't have to be a different SIZE of the same item — typing a
// different description into the row's text field (and using "Copy" to
// start the next row from the same cost/markup) lets several distinct
// custom items ride under one quote line, the same way a catalog line's
// size grid already lets several sizes of one product ride under it.
//
// markupBreakpoints wires in the admin's existing cost -> markup % table
// (lib/garment-markup.ts, same one SanMar/S&S items use) so a priced row's
// markup fills in automatically from its cost — the admin only has to type
// a cost, not a markup, for the common case. "Set markup manually" reveals
// a per-row override for the rare item that needs something different;
// hidden by default.
function CsPricedSizeRows({
  rows,
  onChange,
  showPricing = true,
  markupBreakpoints = [],
  defaultManualMarkup = false,
  itemPlaceholder = "Size (e.g. M, One Size)",
  addRowLabel = "+ Add size row",
}: {
  rows: CsPricedSizeRow[];
  onChange: (next: CsPricedSizeRow[]) => void;
  showPricing?: boolean;
  markupBreakpoints?: GarmentMarkupBreakpoint[];
  defaultManualMarkup?: boolean;
  itemPlaceholder?: string;
  addRowLabel?: string;
}) {
  const [manualMarkup, setManualMarkup] = useState(defaultManualMarkup);

  function updateRow(i: number, patch: Partial<CsPricedSizeRow>) {
    onChange(
      rows.map((r, idx) => {
        if (idx !== i) return r;
        const next = { ...r, ...patch };
        if (showPricing && !manualMarkup && "cost" in patch) {
          next.markupPercent = getMarkupPercentForCost(markupBreakpoints, next.cost);
        }
        return next;
      })
    );
  }

  function copyRow(i: number) {
    const next = [...rows];
    next.splice(i + 1, 0, { ...rows[i] });
    onChange(next);
  }

  function toggleManualMarkup() {
    if (manualMarkup) {
      // Switching back to automatic — recompute every row from its current
      // cost so the grid immediately reflects the breakpoint table again.
      onChange(rows.map((r) => ({ ...r, markupPercent: getMarkupPercentForCost(markupBreakpoints, r.cost) })));
    }
    setManualMarkup((v) => !v);
  }

  return (
    <div className="mt-1.5 space-y-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2 flex-wrap">
          <input
            value={row.size}
            onChange={(e) => updateRow(i, { size: e.target.value })}
            placeholder={itemPlaceholder}
            className="w-32 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
          />
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Qty
            <input
              type="number"
              min={0}
              value={row.quantity}
              onChange={(e) => updateRow(i, { quantity: Math.max(0, Number(e.target.value) || 0) })}
              className="w-16 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
            />
          </label>
          {showPricing && (
            <>
              <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
                Cost $
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={row.cost}
                  onChange={(e) => updateRow(i, { cost: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-20 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
                />
              </label>
              {manualMarkup ? (
                <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
                  Markup %
                  <input
                    type="number"
                    min={0}
                    step="1"
                    value={row.markupPercent}
                    onChange={(e) => updateRow(i, { markupPercent: Math.max(0, Number(e.target.value) || 0) })}
                    className="w-16 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
                  />
                </label>
              ) : (
                <span className="text-[11px] text-admin-ink/62">({row.markupPercent}% markup)</span>
              )}
              <span className="text-xs text-admin-ink/88 w-16 text-right shrink-0">${csRowPrice(row).toFixed(2)}</span>
            </>
          )}
          <button type="button" onClick={() => copyRow(i)} className="text-xs text-admin-ink/80 hover:underline">
            Copy
          </button>
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, idx) => idx !== i))}
            className="text-xs text-red-600 hover:underline"
          >
            Remove
          </button>
        </div>
      ))}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onChange([...rows, { size: "", quantity: 0, cost: 0, markupPercent: 0 }])}
          className="text-xs px-2 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
        >
          {addRowLabel}
        </button>
        {showPricing && (
          <button type="button" onClick={toggleManualMarkup} className="text-xs text-admin-ink/62 hover:underline">
            {manualMarkup ? "Use automatic markup" : "Set markup manually"}
          </button>
        )}
      </div>
    </div>
  );
}

// The Custom catalog's "Add a garment" grid — see CsCustomItemRow's comment
// above for why each row carries its own Brand/Style/Color instead of
// sharing one set across the whole panel. Always priced (a Custom item is
// always the shop's own charged item, never "free" like a Customer-Supplied
// one), so there's no showPricing toggle here the way CsPricedSizeRows has.
function CsCustomItemRows({
  rows,
  onChange,
  markupBreakpoints = [],
}: {
  rows: CsCustomItemRow[];
  onChange: (next: CsCustomItemRow[]) => void;
  markupBreakpoints?: GarmentMarkupBreakpoint[];
}) {
  const [manualMarkup, setManualMarkup] = useState(false);

  function updateRow(i: number, patch: Partial<CsCustomItemRow>) {
    onChange(
      rows.map((r, idx) => {
        if (idx !== i) return r;
        const next = { ...r, ...patch };
        if (!manualMarkup && "cost" in patch) {
          next.markupPercent = getMarkupPercentForCost(markupBreakpoints, next.cost);
        }
        return next;
      })
    );
  }

  function copyRow(i: number) {
    const next = [...rows];
    next.splice(i + 1, 0, { ...rows[i] });
    onChange(next);
  }

  function toggleManualMarkup() {
    if (manualMarkup) {
      onChange(rows.map((r) => ({ ...r, markupPercent: getMarkupPercentForCost(markupBreakpoints, r.cost) })));
    }
    setManualMarkup((v) => !v);
  }

  return (
    <div className="mt-1.5 space-y-2">
      {rows.map((row, i) => (
        <div key={i} className="flex items-center gap-2 flex-wrap border border-admin-ink/10 rounded-xl px-2 py-2">
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Brand
            <input
              value={row.brand}
              onChange={(e) => updateRow(i, { brand: e.target.value })}
              placeholder="e.g. Yeti"
              className="w-24 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
            />
          </label>
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Style / item
            <input
              value={row.styleNumber}
              onChange={(e) => updateRow(i, { styleNumber: e.target.value })}
              placeholder="e.g. 20oz Tumbler"
              className="w-32 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
            />
          </label>
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Color
            <input
              value={row.colorName}
              onChange={(e) => updateRow(i, { colorName: e.target.value })}
              placeholder="e.g. Black"
              className="w-24 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
            />
          </label>
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Size
            <input
              value={row.size}
              onChange={(e) => updateRow(i, { size: e.target.value })}
              placeholder="One Size"
              className="w-20 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
            />
          </label>
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Qty
            <input
              type="number"
              min={0}
              value={row.quantity}
              onChange={(e) => updateRow(i, { quantity: Math.max(0, Number(e.target.value) || 0) })}
              className="w-16 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
            />
          </label>
          <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
            Cost $
            <input
              type="number"
              min={0}
              step="0.01"
              value={row.cost}
              onChange={(e) => updateRow(i, { cost: Math.max(0, Number(e.target.value) || 0) })}
              className="w-20 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
            />
          </label>
          {manualMarkup ? (
            <label className="flex items-center gap-1 text-[11px] text-admin-ink/72">
              Markup %
              <input
                type="number"
                min={0}
                step="1"
                value={row.markupPercent}
                onChange={(e) => updateRow(i, { markupPercent: Math.max(0, Number(e.target.value) || 0) })}
                className="w-16 border border-admin-ink/20 rounded-xl px-1.5 py-1 text-center text-sm"
              />
            </label>
          ) : (
            <span className="text-[11px] text-admin-ink/62">({row.markupPercent}% markup)</span>
          )}
          <span className="text-xs text-admin-ink/88 w-16 text-right shrink-0">${csRowPrice(row).toFixed(2)}</span>
          <button type="button" onClick={() => copyRow(i)} className="text-xs text-admin-ink/80 hover:underline">
            Copy
          </button>
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, idx) => idx !== i))}
            className="text-xs text-red-600 hover:underline"
          >
            Remove
          </button>
        </div>
      ))}
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => onChange([...rows, csDefaultCustomItemRow()])}
          className="text-xs px-2 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
        >
          + Add item row
        </button>
        <button type="button" onClick={toggleManualMarkup} className="text-xs text-admin-ink/62 hover:underline">
          {manualMarkup ? "Use automatic markup" : "Set markup manually"}
        </button>
      </div>
    </div>
  );
}

function todayIso(): string {
  // Local calendar date (toISOString() is UTC and rolls evenings over to tomorrow).
  return new Date().toLocaleDateString("en-CA");
}

// Remembers the Item Markup hide/show toggle across refreshes and across
// remounts (switching which saved quote is loaded remounts this component —
// see Props' comment on initialRecord) so it stays wherever the admin last
// left it, rather than always coming back on. Scoped to this browser/device
// only (localStorage), which is fine here — it's a UI preference, not data.
const SHOW_MARKUP_STORAGE_KEY = "admin-quote-builder-show-markup";

// A garment color with no per-size pricing (e.g. a one-size hat like
// Richardson 112) has an empty `sizes` array from the catalog — there's
// nothing to build a SizeGrid out of. This is the synthetic size key used
// for a plain quantity input in that case instead. computeQuote (lib/quote.ts)
// looks up `color.sizes?.find((sz) => sz.name === s.size)` and falls back to
// the product's base price whenever that lookup misses, so this label is
// purely cosmetic for pricing purposes — it just has to be a non-empty,
// stable string so the line round-trips through save/reload correctly.
const ONE_SIZE_LABEL = "One Size";

function loadShowMarkup(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = window.localStorage.getItem(SHOW_MARKUP_STORAGE_KEY);
    return stored === null ? true : stored === "true";
  } catch {
    return true;
  }
}

type Props = {
  // A previously saved quote/invoice to load into the builder for editing
  // (see AdminSavedQuotesList's "Edit" action, wired up in AdminQuotesTab).
  // The parent renders this component with `key={initialRecord?.id ?? "new"}`
  // so switching which record is being edited remounts the builder with
  // fresh initial state, rather than mutating state from a prop change.
  initialRecord?: QuoteRecord | null;
  // Called after a successful save/update so a parent can refresh its
  // saved-quotes list and keep track of which record is now active.
  onSaved?: (record: QuoteRecord) => void;
  // "quick" powers the Quick Quote tab (components/AdminQuickQuoteTab.tsx) —
  // a fast price check with no customer/date/notes/payment-terms fields and
  // no save/convert/PDF actions. Instead of saving, it offers a single
  // "Create quote" button (onCreateQuote) that hands the admin's in-progress
  // lines + setup charges to the full Quotes tab so they can add customer
  // info and save for real. Defaults to "full", the original behavior.
  mode?: "full" | "quick";
  // Seeds a brand-new (unsaved) builder with lines/setup charges carried
  // over from a Quick Quote — ignored once initialRecord is set, since
  // editing a saved record always wins. See AdminQuotesTab's `seed` prop.
  initialLines?: PendingLine[];
  initialSetupChargeIds?: string[];
  // mode "quick" only: called with the current lines + setup charges when
  // the admin taps "Create quote" after a customer decides to order.
  onCreateQuote?: (lines: PendingLine[], setupChargeIds: string[]) => void;
  // Brand-new record only (ignored once initialRecord is set): whether the
  // first save creates a plain quote (the default) or an invoice directly —
  // see AdminQuotesTab's "+ New invoice" button and
  // app/admin/quotes/new/page.tsx's ?kind=invoice. "order" starts an order
  // (the Orders section, app/admin/orders/new).
  createAs?: "quote" | "invoice" | "order";
  // Pre-pick this saved customer on a brand-new quote (from the customer
  // page's "+ New quote" / "+ New invoice" buttons).
  initialCustomerId?: string;
  // …and fill in this one of the customer's extra contacts instead of the primary.
  initialContactId?: string;
  // Sales test version only (app/sales/builder): where saved-record PDFs are
  // opened from, and where "open the linked quote/invoice" goes. Defaults
  // are the real admin.
  apiBase?: string;
  recordHref?: (id: string) => string;
};

function linesFromRecord(record: QuoteRecord): PendingLine[] {
  return record.input.lines.map((l, i) => {
    const computedLine = record.computed.lines[i];
    return {
      key: `${l.customerSupplied ? "cs" : l.styleNumber}-${l.colorName ?? ""}-${i}-${Date.now()}`,
      lineId: l.lineId,
      styleNumber: l.styleNumber,
      colorName: l.colorName,
      sizes: l.sizes,
      decorationId: l.decorationId,
      priceColumnId: l.priceColumnId,
      customerSupplied: l.customerSupplied,
      itemDescription: l.itemDescription,
      itemType: l.itemType,
      manualSource: l.manualSource,
      brandNameInput: l.brandNameInput,
      taxable: l.taxable ?? true,
      optional: l.optional,
      decorationUnitPriceOverride: l.decorationUnitPriceOverride,
      decorationName: l.decorationName,
      personalization: l.personalization,
      lineItem: l.lineItem,
      brandName: computedLine?.brandName ?? "",
      productName: computedLine?.productName ?? "",
    };
  });
}

export default function AdminQuoteBuilder({
  initialRecord,
  onSaved,
  mode = "full",
  initialLines,
  initialSetupChargeIds,
  onCreateQuote,
  createAs = "quote",
  initialCustomerId,
  initialContactId,
  apiBase = "/api/admin",
  recordHref = (id: string) => `/admin/quotes/${id}`,
}: Props) {
  const router = useRouter();
  const [decorations, setDecorations] = useState<DecorationOption[]>([]);
  const [decorationsLoaded, setDecorationsLoaded] = useState(false);
  // Cost → markup % breakpoints from the shared Garment Markup settings
  // (same table used for SanMar/S&S) — used to auto-fill each Custom-catalog
  // row's markup from its typed cost, so the admin never has to type a
  // markup by hand unless they flip on the manual override.
  const [garmentMarkupBreakpoints, setGarmentMarkupBreakpoints] = useState<GarmentMarkupBreakpoint[]>([]);
  const [setupCharges, setSetupCharges] = useState<SetupChargeType[]>([]);
  const [selectedSetupChargeIds, setSelectedSetupChargeIds] = useState<string[]>(
    () => initialRecord?.input.setupChargeIds ?? initialSetupChargeIds ?? []
  );
  // Dropdown picker for setup charges — replaces the old always-expanded
  // checkbox block. The dropdown also doubles as a lightweight editor for
  // the shared Setup Charges catalog (edit/delete any charge, or add a new
  // custom one) right from the quote builder, instead of needing to jump to
  // the separate "Setup Charges" admin tab — see lib/setup-charges-store.ts.
  const [setupDropdownOpen, setSetupDropdownOpen] = useState(false);
  const setupDropdownRef = useRef<HTMLDivElement | null>(null);
  const [editingChargeId, setEditingChargeId] = useState<string | null>(null);
  const [chargeEditDraft, setChargeEditDraft] = useState<{ label: string; price: number; taxable: boolean }>({
    label: "",
    price: 0,
    taxable: true,
  });
  const [creatingCharge, setCreatingCharge] = useState(false);
  const [newChargeDraft, setNewChargeDraft] = useState<{ label: string; price: number; taxable: boolean }>({
    label: "",
    price: 0,
    taxable: true,
  });
  const [chargeBusyId, setChargeBusyId] = useState<string | null>(null);
  const [chargeError, setChargeError] = useState<string | null>(null);

  // Ad-hoc miscellaneous fees — see PendingMiscFee above. Only surfaced in
  // "full" mode (Quick Quote has no save/customer-info step either, so it
  // doesn't carry these over).
  const [miscFees, setMiscFees] = useState<PendingMiscFee[]>(
    () =>
      initialRecord?.input.miscFees?.map((f, i) => ({
        id: `misc-initial-${i}`,
        label: f.label,
        amount: f.amount,
        quantity: f.quantity ?? 1,
        taxable: f.taxable ?? true,
        description: f.description,
      })) ?? []
  );
  const [miscFeeLabel, setMiscFeeLabel] = useState("");
  const [miscFeeDescription, setMiscFeeDescription] = useState("");
  const [openFeeDescriptions, setOpenFeeDescriptions] = useState<Set<string>>(new Set());
  const [miscFeeAmount, setMiscFeeAmount] = useState("");
  const [miscFeeQuantity, setMiscFeeQuantity] = useState("1");
  const [miscFeeTaxable, setMiscFeeTaxable] = useState(true);
  const [miscFeeError, setMiscFeeError] = useState<string | null>(null);

  // Customer / quote header fields.
  const [customerName, setCustomerName] = useState(() => initialRecord?.input.customerName ?? "");
  const [customerCompany, setCustomerCompany] = useState(
    () => initialRecord?.input.customerCompany ?? ""
  );
  const [customerEmail, setCustomerEmail] = useState(() => initialRecord?.input.customerEmail ?? "");
  const [customerId, setCustomerId] = useState(() => initialRecord?.input.customerId ?? "");
  const [quoteDate, setQuoteDate] = useState(() => initialRecord?.input.quoteDate ?? todayIso());
  // Optional due date for quotes and invoices (see lib/quote.ts's
  // QuoteInput.dueDate). No default: with none set, nothing shows, rather
  // than silently assuming "today" or some fixed number of days out.
  const [dueDate, setDueDate] = useState(() => initialRecord?.input.dueDate ?? "");
  // Net terms (e.g. 60 = "Net 60") and whether the PDF shows the pay button
  // + QR — see lib/quote.ts's QuoteInput.netTermsDays / hidePaymentLink.
  // -1 = "Blank" (QuoteInput.termsBlank): no terms printed on a quote.
  const [netTermsDays, setNetTermsDays] = useState<number>(() =>
    initialRecord?.input.termsBlank ? -1 : (initialRecord?.input.netTermsDays ?? 0)
  );
  const [hidePaymentLink, setHidePaymentLink] = useState<boolean>(() => initialRecord?.input.hidePaymentLink ?? false);
  // Quotes: pay link off unless this is ticked (QuoteInput.showPaymentLink).
  const [showPaymentLink, setShowPaymentLink] = useState<boolean>(() => initialRecord?.input.showPaymentLink ?? false);
  // Partner's-customer record (QuoteInput.partnerCustomer) — only offered
  // when the customer is a white-label partner.
  const [partnerCustomer, setPartnerCustomer] = useState<boolean>(() => initialRecord?.input.partnerCustomer ?? false);
  const [notes, setNotes] = useState(() => initialRecord?.input.notes ?? "");
  const [customerNotes, setCustomerNotes] = useState(() => initialRecord?.input.customerNotes ?? "");
  // Payment terms — 100 means "pay in full" (the common case); anything
  // less is a deposit-now / balance-later split (most often 50-50). See
  // lib/quote.ts's QuoteInput.depositPercent and lib/types.ts's
  // Customer.defaultDepositPercent, which this is pre-filled from when a
  // saved customer is picked below.
  const [depositPercent, setDepositPercent] = useState<number>(
    () => initialRecord?.input.depositPercent ?? 100
  );

  // Payment terms — a dropdown of admin-editable, reusable presets (e.g.
  // "Pay in full", "50% deposit, 50% on pickup") that each just set
  // depositPercent above, plus a "Custom %" option for a one-off split that
  // isn't saved to the shared list. Same dropdown-doubles-as-editor pattern
  // as the Setup charges picker below. See lib/payment-terms-store.ts.
  const [paymentTerms, setPaymentTerms] = useState<PaymentTermOption[]>([]);
  const [paymentTermsOpen, setPaymentTermsOpen] = useState(false);
  const paymentTermsRef = useRef<HTMLDivElement | null>(null);
  const [customPercentMode, setCustomPercentMode] = useState(false);
  const [editingTermId, setEditingTermId] = useState<string | null>(null);
  const [termEditDraft, setTermEditDraft] = useState<{ label: string; depositPercent: number }>({
    label: "",
    depositPercent: 100,
  });
  const [creatingTerm, setCreatingTerm] = useState(false);
  const [newTermDraft, setNewTermDraft] = useState<{ label: string; depositPercent: number }>({
    label: "",
    depositPercent: 100,
  });
  const [termBusyId, setTermBusyId] = useState<string | null>(null);
  const [termError, setTermError] = useState<string | null>(null);

  // Tax rate — a dropdown of admin-editable, reusable presets (e.g. "No
  // tax", "8.25% sales tax") that each just set taxRatePercent below, plus
  // a "Custom %" option for a one-off rate that isn't saved to the shared
  // list. Same dropdown-doubles-as-editor pattern as Payment terms and
  // Setup charges. See lib/tax-rates-store.ts.
  const [taxRatePercent, setTaxRatePercent] = useState<number>(
    () => initialRecord?.input.taxRatePercent ?? 0
  );
  const [taxRates, setTaxRates] = useState<TaxRateOption[]>([]);
  const [militaryDiscount, setMilitaryDiscount] = useState<boolean>(
    () => initialRecord?.input.militaryDiscount ?? false
  );
  const [taxDropdownOpen, setTaxDropdownOpen] = useState(false);
  const taxDropdownRef = useRef<HTMLDivElement | null>(null);
  const [customTaxMode, setCustomTaxMode] = useState(false);
  const [editingTaxId, setEditingTaxId] = useState<string | null>(null);
  const [taxEditDraft, setTaxEditDraft] = useState<{ label: string; ratePercent: number }>({
    label: "",
    ratePercent: 0,
  });
  const [creatingTaxRate, setCreatingTaxRate] = useState(false);
  const [newTaxRateDraft, setNewTaxRateDraft] = useState<{ label: string; ratePercent: number }>({
    label: "",
    ratePercent: 0,
  });
  const [taxBusyId, setTaxBusyId] = useState<string | null>(null);
  const [taxError, setTaxError] = useState<string | null>(null);

  // Saved customer picker — loads the whole list once (see Customers tab)
  // and filters client-side, since this is expected to stay a small
  // address book, not a full CRM. Picking one just fills the three fields
  // above; it doesn't link the quote to the customer record in any
  // durable way (QuoteInput has no customerId), so editing/deleting a
  // customer later never affects a quote already saved.
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerSuggestionsOpen, setCustomerSuggestionsOpen] = useState(false);

  // "Add a garment" — guided flow: decoration -> catalog -> product (live
  // search-as-you-type) -> color -> sizes -> locations, mirroring the shop's
  // other quoting tool. Decoration is picked first (as in that tool) since
  // it decides whether the last step is "Locations" (Digital Print) or
  // "Stitch count" (Embroidered) or nothing at all (UV/Engraved Patch).
  const [selectedDecorationId, setSelectedDecorationId] = useState("");
  const [selectedColumnId, setSelectedColumnId] = useState("");
  const [catalogSource, setCatalogSource] = useState<CatalogSource>("sanmar");
  // Whether the next garment line added (via either the catalog flow or the
  // customer-supplied flow below) counts toward the taxable subtotal. See
  // lib/quote.ts's QuoteLineInput.taxable.
  const [lineTaxable, setLineTaxable] = useState(true);

  // Decoration type picker — a dropdown (same pattern as Setup charges)
  // that doubles as a lightweight editor for the shared decoration-types
  // catalog: rename any type in place, or quick-add a brand-new one with
  // sane $0 defaults (full pricing/turnaround/file-type setup stays on the
  // Pricing tab — see components/AdminDecorationTypesManager.tsx). This is
  // the "possible line items to add" dropdown from the quote builder.
  const [decorationDropdownOpen, setDecorationDropdownOpen] = useState(false);
  const decorationDropdownRef = useRef<HTMLDivElement | null>(null);
  const [editingDecorationId, setEditingDecorationId] = useState<string | null>(null);
  const [decorationEditLabel, setDecorationEditLabel] = useState("");
  const [creatingDecoration, setCreatingDecoration] = useState(false);
  const [newDecorationLabel, setNewDecorationLabel] = useState("");
  const [decorationBusyId, setDecorationBusyId] = useState<string | null>(null);
  const [decorationError, setDecorationError] = useState<string | null>(null);

  const [productQuery, setProductQuery] = useState("");
  const [productSuggestions, setProductSuggestions] = useState<ManualQuoteSearchResult[]>([]);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [foundProduct, setFoundProduct] = useState<ManualQuoteProduct | null>(null);
  const [foundProductLive, setFoundProductLive] = useState(false);
  const [selectedColor, setSelectedColor] = useState("");
  const [sizeQty, setSizeQty] = useState<Record<string, number>>({});
  // Per-size Item Cost / Item Markup (%) / Item Price edits in the catalog
  // picker, applied as overrides when the line is added (see GarmentEdit).
  const [garmentEdits, setGarmentEdits] = useState<Record<string, GarmentEdit>>({});

  // Ad-hoc (non-catalog-lookup) item form — shared by both
  // CatalogSource === "customer-supplied" and CatalogSource === "custom"
  // (see addCustomerSuppliedLine). A free-text description, a garment-type
  // selector ("Apparel" gets a sizes/cost/markup grid, "Hat" additionally
  // gets free-text brand/style/color, "Other" gets a single generic grid
  // row — see csDefaultRowsForType/CsPricedSizeRows above), and the grid of
  // size/quantity[/cost/markup] rows itself.
  const [csDescription, setCsDescription] = useState("");
  const [csError, setCsError] = useState<string | null>(null);
  const [csItemType, setCsItemType] = useState<"apparel" | "hat" | "other">("other");
  const [csBrand, setCsBrand] = useState("");
  const [csStyleNumber, setCsStyleNumber] = useState("");
  const [csColor, setCsColor] = useState("");
  const [csPricedSizeRows, setCsPricedSizeRows] = useState<CsPricedSizeRow[]>([]);
  // Custom catalog only — see CsCustomItemRows/CsCustomItemRow above. Kept
  // separate from csPricedSizeRows (which Customer-Supplied still uses)
  // since each row here carries its own brand/style/color.
  const [csCustomItemRows, setCsCustomItemRows] = useState<CsCustomItemRow[]>([csDefaultCustomItemRow()]);

  const [lines, setLines] = useState<PendingLine[]>(() =>
    initialRecord ? linesFromRecord(initialRecord) : initialLines ?? []
  );
  // Garment lines grouped into "line items" by decoration + price column
  // (same grouping as the PDF), in order of first appearance.
  const lineGroups = (() => {
    const out: { key: string; decorationId?: string; priceColumnId?: string; idxs: number[] }[] = [];
    const at = new Map<string, number>();
    lines.forEach((l, i) => {
      const key = `${l.decorationId ?? ""}::${l.priceColumnId ?? ""}::${l.lineItem ?? 0}`;
      let g = at.get(key);
      if (g === undefined) {
        g = out.length;
        at.set(key, g);
        out.push({ key, decorationId: l.decorationId, priceColumnId: l.priceColumnId, idxs: [] });
      }
      out[g].idxs.push(i);
    });
    return out;
  })();

  // Which "Add item" panel (if any) is currently open below the unified
  // Items list — Setup charges / Other charges / Garments stay the three
  // distinct item types they've always been, just reached through one "+
  // Add item" dropdown instead of three permanently-open cards. null means
  // every item type's picker/form is collapsed; the unified list above it
  // is always visible regardless.
  const [addItemMode, setAddItemMode] = useState<"setup" | "misc" | "garment" | null>(null);
  const [addItemMenuOpen, setAddItemMenuOpen] = useState(false);
  const addItemMenuRef = useRef<HTMLDivElement | null>(null);
  // "+ Add Style" on a line item box: the Add a garment panel opens preset
  // to that line item's decoration/stitch count, and garments added while
  // it's set go INTO that line item (same lineItem number, inserted right
  // after its last style) so they share its quantity price break — like
  // ShopVox's multiple styles per line item. Cleared when the panel closes.
  const [addStyleTarget, setAddStyleTarget] = useState<{
    decorationId?: string;
    priceColumnId?: string;
    lineItem?: number;
    itemNumber: number;
  } | null>(null);
  const garmentPanelRef = useRef<HTMLElement | null>(null);

  // Every "add garment(s)" path goes through here so "+ Add Style" can
  // place new styles inside the targeted line item.
  function insertNewLines(newLines: PendingLine[]) {
    const t = addStyleTarget;
    setLines((prev) => {
      if (!t) return [...prev, ...newLines];
      const sameDeco = (l: PendingLine) =>
        (l.decorationId ?? "") === (t.decorationId ?? "") && (l.priceColumnId ?? "") === (t.priceColumnId ?? "");
      const into = newLines.filter(sameDeco).map((l) => ({ ...l, lineItem: t.lineItem }));
      const rest = newLines.filter((l) => !sameDeco(l));
      let last = -1;
      prev.forEach((l, i) => {
        if (sameDeco(l) && (l.lineItem ?? 0) === (t.lineItem ?? 0)) last = i;
      });
      if (last === -1) return [...prev, ...into, ...rest];
      const next = [...prev];
      next.splice(last + 1, 0, ...into);
      return [...next, ...rest];
    });
  }

  function startAddStyle(group: { decorationId?: string; priceColumnId?: string; idxs: number[] }, itemNumber: number) {
    const first = lines[group.idxs[0]];
    setSelectedDecorationId(group.decorationId ?? "");
    setSelectedColumnId(group.priceColumnId ?? "");
    if (first) setLineTaxable(first.taxable !== false);
    setAddStyleTarget({ decorationId: group.decorationId, priceColumnId: group.priceColumnId, lineItem: first?.lineItem, itemNumber });
    setAddItemMode("garment");
    setTimeout(() => garmentPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  const [quote, setQuote] = useState<ComputedQuote | null>(() => initialRecord?.computed ?? null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  // Normally a PdfMode, but "linked-quote" marks the separate "Download
  // quote PDF" button below (for an invoice that was converted from a
  // quote) so its own spinner doesn't collide with the main PDF buttons'.
  const [pdfLoading, setPdfLoading] = useState<PdfMode | "linked-quote" | null>(null);
  const [sendModalOpen, setSendModalOpen] = useState(false);

  // The saved record currently loaded into the builder, if any — null means
  // "unsaved, brand-new quote." Set at mount from initialRecord, or by a
  // successful save/update/convert.
  const [activeRecord, setActiveRecord] = useState<QuoteRecord | null>(initialRecord ?? null);
  // Job-folder mock-ups linked to a given line (see JobFolderMockup.lineIds).
  function mockupsForLine(lineId: string | undefined): JobFolderMockup[] {
    if (!lineId) return [];
    return (activeRecord?.jobFolder?.mockups ?? []).filter((m) => m.lineIds?.includes(lineId));
  }
  // Whether this is (or will become) an invoice rather than a quote —
  // drives the "Due date" field below, which only invoices get. A saved
  // record's own status wins once one exists (quote -> invoice conversion
  // can't happen mid-edit here); a brand-new, not-yet-saved record goes by
  // which "+ New quote"/"+ New invoice" button started it (createAs).
  const isInvoice = activeRecord ? activeRecord.status === "invoice" : createAs !== "quote";
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  // Set when a save was refused because someone else saved this quote after
  // it was opened here (PUT → 409). While set, autosave pauses.
  const [editConflict, setEditConflict] = useState<{ updatedAt: string } | null>(null);
  const [converting, setConverting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);

  // The "⋯ More" menu in the top status bar (ShopVox-style header: a couple
  // of primary actions visible, everything else — Preview quote, Convert to
  // invoice, Create a copy, the four PDF downloads — tucked behind one
  // overflow menu) rather than a long row of buttons sitting below the
  // whole Items/Preview section.
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  // Hide/show toggle for the admin-only cost/markup breakdown (the "Item
  // Cost" and "Item Markup" rows in the size grid below, and the matching
  // "Cost"/"Markup" columns in the Preview table) — handy for Quick Quote
  // when a customer is looking at the screen and only the final price
  // should be visible. Persisted to localStorage (see loadShowMarkup above)
  // so it stays however it was last left, across refreshes and tabs.
  const [showMarkup, setShowMarkup] = useState<boolean>(loadShowMarkup);

  useEffect(() => {
    try {
      window.localStorage.setItem(SHOW_MARKUP_STORAGE_KEY, String(showMarkup));
    } catch {
      // Private browsing / storage disabled — the toggle still works for
      // this page view, it just won't be remembered next time.
    }
  }, [showMarkup]);

  useEffect(() => {
    fetch("/api/decorations")
      .then((r) => r.json())
      .then((d: DecorationOption[]) => setDecorations(d))
      .catch(() => setDecorations([]))
      .finally(() => setDecorationsLoaded(true));
    fetch("/api/admin/setup-charges")
      .then((r) => r.json())
      .then((d: { setupCharges: SetupChargeType[] }) => setSetupCharges(d.setupCharges ?? []))
      .catch(() => setSetupCharges([]));
    fetch("/api/admin/garment-markup")
      .then((r) => r.json())
      .then((d: { settings: { breakpoints: GarmentMarkupBreakpoint[] } }) =>
        setGarmentMarkupBreakpoints(d.settings?.breakpoints ?? [])
      )
      .catch(() => setGarmentMarkupBreakpoints([]));
    fetch("/api/admin/payment-terms")
      .then((r) => r.json())
      .then((d: { paymentTerms: PaymentTermOption[] }) => {
        const terms = d.paymentTerms ?? [];
        setPaymentTerms(terms);
        // If the quote's initial deposit % doesn't match any known preset
        // (e.g. a saved quote's one-off split), show it as "Custom" rather
        // than silently matching the wrong preset.
        if (!terms.some((t) => t.depositPercent === depositPercent)) {
          setCustomPercentMode(true);
        }
      })
      .catch(() => setPaymentTerms([]));
    fetch("/api/admin/tax-rates")
      .then((r) => r.json())
      .then((d: { taxRates: TaxRateOption[] }) => {
        const rates = d.taxRates ?? [];
        setTaxRates(rates);
        // If the quote's initial tax rate doesn't match any known preset
        // (e.g. a saved quote's one-off rate), show it as "Custom" rather
        // than silently matching the wrong preset.
        if (!rates.some((t) => t.ratePercent === taxRatePercent)) {
          setCustomTaxMode(true);
        }
      })
      .catch(() => setTaxRates([]));
    fetch("/api/admin/customers")
      .then((r) => r.json())
      .then((d: { customers: Customer[] }) => {
        const list = d.customers ?? [];
        setCustomers(list);
        if (!initialRecord && initialCustomerId) {
          const c = list.find((x) => x.id === initialCustomerId);
          if (c) selectCustomer(c, c.contacts?.find((ct) => ct.id === initialContactId));
        }
      })
      .catch(() => setCustomers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each saved customer and each of their extra contacts is its own pick.
  const customerSuggestions: { c: Customer; ct?: CustomerContact; key: string }[] =
    customerQuery.trim().length < 1
      ? []
      : customers
          .flatMap((c) => [
            { c, ct: undefined as CustomerContact | undefined, key: c.id },
            ...(c.contacts ?? []).map((ct) => ({ c, ct, key: `${c.id}:${ct.id}` })),
          ])
          .filter(({ c, ct }) =>
            (ct ? [ct.name, ct.email, ct.role, c.name, c.company] : [c.name, c.contactName, c.company, c.email]).some((f) =>
              f?.toLowerCase().includes(customerQuery.trim().toLowerCase())
            )
          )
          .slice(0, 10);

  function selectCustomer(c: Customer, contact?: CustomerContact) {
    setCustomerId(c.id);
    // c.name is the company (or the person, for individuals); c.contactName
    // is the primary person at that company.
    setCustomerName(contact ? contact.name : c.contactName || c.name);
    setCustomerCompany(contact || c.contactName ? c.name : c.company ?? "");
    setCustomerEmail(contact ? contact.email ?? "" : c.email ?? "");
    setDepositPercent(c.defaultDepositPercent ?? 100);
    setCustomerQuery("");
    setCustomerSuggestionsOpen(false);
  }

  // ShopVox-style "add new customer": a name typed into the customer fields
  // that matches no saved customer gets a prompt to save it to the customer
  // list and link this quote/invoice to it.
  const [addCustomerBusy, setAddCustomerBusy] = useState(false);
  const [addCustomerError, setAddCustomerError] = useState<string | null>(null);
  const [addCustomerDismissed, setAddCustomerDismissed] = useState("");
  const typedCustomerKey = `${customerName.trim()}|${customerCompany.trim()}`.toLowerCase();
  const typedCustomerIsNew = (() => {
    if (customerId) return false;
    const who = customerName.trim().toLowerCase();
    const co = customerCompany.trim().toLowerCase();
    if (!who && !co) return false;
    return !customers.some((c) => {
      const names = [c.name, c.contactName, c.company, ...(c.contacts ?? []).map((ct) => ct.name)]
        .filter(Boolean)
        .map((v) => (v as string).trim().toLowerCase());
      return (co && names.includes(co)) || (!co && names.includes(who));
    });
  })();

  async function addTypedCustomer() {
    setAddCustomerBusy(true);
    setAddCustomerError(null);
    try {
      const company = customerCompany.trim();
      const person = customerName.trim();
      // Same shape the customer picker reads back (see selectCustomer):
      // name is the company (or the person), contactName the person there.
      const res = await fetch("/api/admin/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: company || person,
          contactName: company && person ? person : undefined,
          email: customerEmail.trim() || undefined,
          defaultDepositPercent: depositPercent < 100 ? depositPercent : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.customer) {
        setAddCustomerError(data?.error ?? "Couldn't add the customer.");
        return;
      }
      const c = data.customer as Customer;
      setCustomers((prev) => [c, ...prev]);
      setCustomerId(c.id);
      // Link a record that's already saved right away.
      if (activeRecord) setTimeout(() => saveQuoteRef.current(), 0);
    } catch {
      setAddCustomerError("Couldn't reach the server.");
    } finally {
      setAddCustomerBusy(false);
    }
  }

  function startNewQuote() {
    setActiveRecord(null);
    setCustomerId("");
    setCustomerName("");
    setCustomerCompany("");
    setCustomerEmail("");
    setQuoteDate(todayIso());
    setNotes("");
    setDepositPercent(100);
    setSelectedSetupChargeIds([]);
    setMiscFees([]);
    setMiscFeeLabel("");
    setMiscFeeAmount("");
    setMiscFeeError(null);
    setLines([]);
    setQuote(null);
    setFoundProduct(null);
    setQuoteError(null);
    setSaveMessage(null);
  }

  function toggleSetupCharge(id: string, checked: boolean) {
    setSelectedSetupChargeIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)));
    setQuote(null);
  }

  // Close the setup-charges dropdown (and any in-progress edit/create form
  // inside it) on an outside click — needed instead of a simple onBlur
  // because the dropdown contains its own inputs/buttons, whose clicks
  // would otherwise blur-and-close the panel before the click registers.
  useEffect(() => {
    if (!setupDropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (setupDropdownRef.current && !setupDropdownRef.current.contains(e.target as Node)) {
        setSetupDropdownOpen(false);
        setEditingChargeId(null);
        setCreatingCharge(false);
        setChargeError(null);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [setupDropdownOpen]);

  useEffect(() => {
    if (!addItemMenuOpen) return;
    function handleClick(e: MouseEvent) {
      if (addItemMenuRef.current && !addItemMenuRef.current.contains(e.target as Node)) {
        setAddItemMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [addItemMenuOpen]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    function handleClick(e: MouseEvent) {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!paymentTermsOpen) return;
    function handleClick(e: MouseEvent) {
      if (paymentTermsRef.current && !paymentTermsRef.current.contains(e.target as Node)) {
        setPaymentTermsOpen(false);
        setEditingTermId(null);
        setCreatingTerm(false);
        setTermError(null);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [paymentTermsOpen]);

  useEffect(() => {
    if (!taxDropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (taxDropdownRef.current && !taxDropdownRef.current.contains(e.target as Node)) {
        setTaxDropdownOpen(false);
        setEditingTaxId(null);
        setCreatingTaxRate(false);
        setTaxError(null);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [taxDropdownOpen]);

  useEffect(() => {
    if (!decorationDropdownOpen) return;
    function handleClick(e: MouseEvent) {
      if (decorationDropdownRef.current && !decorationDropdownRef.current.contains(e.target as Node)) {
        setDecorationDropdownOpen(false);
        setEditingDecorationId(null);
        setCreatingDecoration(false);
        setDecorationError(null);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [decorationDropdownOpen]);

  function selectPaymentTerm(term: PaymentTermOption) {
    setDepositPercent(term.depositPercent);
    setCustomPercentMode(false);
    setPaymentTermsOpen(false);
  }

  function startEditTerm(t: PaymentTermOption) {
    setEditingTermId(t.id);
    setTermEditDraft({ label: t.label, depositPercent: t.depositPercent });
    setCreatingTerm(false);
    setTermError(null);
  }

  async function saveTermEdit(id: string) {
    if (!termEditDraft.label.trim()) {
      setTermError("Enter a label before saving.");
      return;
    }
    setTermBusyId(id);
    setTermError(null);
    try {
      const res = await fetch("/api/admin/payment-terms", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          label: termEditDraft.label.trim(),
          depositPercent: termEditDraft.depositPercent,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setPaymentTerms((prev) => prev.map((t) => (t.id === id ? data.term : t)));
      setEditingTermId(null);
    } catch (e) {
      setTermError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTermBusyId(null);
    }
  }

  async function handleDeleteTerm(t: PaymentTermOption) {
    if (!confirm(`Delete "${t.label}" from the payment terms list? This removes it everywhere, not just this quote.`)) {
      return;
    }
    setTermBusyId(t.id);
    setTermError(null);
    try {
      const res = await fetch(`/api/admin/payment-terms?id=${encodeURIComponent(t.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Delete failed");
      setPaymentTerms((prev) => prev.filter((x) => x.id !== t.id));
      if (editingTermId === t.id) setEditingTermId(null);
    } catch (e) {
      setTermError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTermBusyId(null);
    }
  }

  async function handleCreateTerm() {
    const label = newTermDraft.label.trim();
    if (!label) {
      setTermError("Enter a label before adding.");
      return;
    }
    setTermBusyId("__new__");
    setTermError(null);
    try {
      const res = await fetch("/api/admin/payment-terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, depositPercent: newTermDraft.depositPercent }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Create failed");
      setPaymentTerms((prev) => [...prev, data.term]);
      setDepositPercent(data.term.depositPercent);
      setCustomPercentMode(false);
      setNewTermDraft({ label: "", depositPercent: 100 });
      setCreatingTerm(false);
      setPaymentTermsOpen(false);
    } catch (e) {
      setTermError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTermBusyId(null);
    }
  }

  function selectTaxRate(rate: TaxRateOption) {
    setTaxRatePercent(rate.ratePercent);
    setCustomTaxMode(false);
    setTaxDropdownOpen(false);
  }

  function startEditTaxRate(t: TaxRateOption) {
    setEditingTaxId(t.id);
    setTaxEditDraft({ label: t.label, ratePercent: t.ratePercent });
    setCreatingTaxRate(false);
    setTaxError(null);
  }

  async function saveTaxRateEdit(id: string) {
    if (!taxEditDraft.label.trim()) {
      setTaxError("Enter a label before saving.");
      return;
    }
    setTaxBusyId(id);
    setTaxError(null);
    try {
      const res = await fetch("/api/admin/tax-rates", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          label: taxEditDraft.label.trim(),
          ratePercent: taxEditDraft.ratePercent,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setTaxRates((prev) => prev.map((t) => (t.id === id ? data.rate : t)));
      setEditingTaxId(null);
    } catch (e) {
      setTaxError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTaxBusyId(null);
    }
  }

  async function handleDeleteTaxRate(t: TaxRateOption) {
    if (!confirm(`Delete "${t.label}" from the tax rates list? This removes it everywhere, not just this quote.`)) {
      return;
    }
    setTaxBusyId(t.id);
    setTaxError(null);
    try {
      const res = await fetch(`/api/admin/tax-rates?id=${encodeURIComponent(t.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Delete failed");
      setTaxRates((prev) => prev.filter((x) => x.id !== t.id));
      if (editingTaxId === t.id) setEditingTaxId(null);
    } catch (e) {
      setTaxError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTaxBusyId(null);
    }
  }

  async function handleCreateTaxRate() {
    const label = newTaxRateDraft.label.trim();
    if (!label) {
      setTaxError("Enter a label before adding.");
      return;
    }
    setTaxBusyId("__new__");
    setTaxError(null);
    try {
      const res = await fetch("/api/admin/tax-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, ratePercent: newTaxRateDraft.ratePercent }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Create failed");
      setTaxRates((prev) => [...prev, data.rate]);
      setTaxRatePercent(data.rate.ratePercent);
      setCustomTaxMode(false);
      setNewTaxRateDraft({ label: "", ratePercent: 0 });
      setCreatingTaxRate(false);
      setTaxDropdownOpen(false);
    } catch (e) {
      setTaxError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setTaxBusyId(null);
    }
  }

  function startEditDecoration(d: DecorationOption) {
    setEditingDecorationId(d.id);
    setDecorationEditLabel(d.label);
    setCreatingDecoration(false);
    setDecorationError(null);
  }

  async function saveDecorationEdit(id: string) {
    const label = decorationEditLabel.trim();
    if (!label) {
      setDecorationError("Enter a name before saving.");
      return;
    }
    const existing = decorations.find((d) => d.id === id);
    if (!existing) return;
    setDecorationBusyId(id);
    setDecorationError(null);
    try {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id: _ignored, ...fields } = existing;
      const res = await fetch("/api/admin/decoration-types", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...fields, label }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setDecorations((prev) => prev.map((d) => (d.id === id ? data.decoration : d)));
      setEditingDecorationId(null);
    } catch (e) {
      setDecorationError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setDecorationBusyId(null);
    }
  }

  async function handleDeleteDecoration(d: DecorationOption) {
    if (
      !confirm(
        `Delete "${d.label}" from decoration types? This removes it everywhere — including the customer-facing catalog — not just this quote.`
      )
    ) {
      return;
    }
    setDecorationBusyId(d.id);
    setDecorationError(null);
    try {
      const res = await fetch(`/api/admin/decoration-types?id=${encodeURIComponent(d.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Delete failed");
      setDecorations((prev) => prev.filter((x) => x.id !== d.id));
      if (selectedDecorationId === d.id) setSelectedDecorationId("");
      if (editingDecorationId === d.id) setEditingDecorationId(null);
    } catch (e) {
      setDecorationError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setDecorationBusyId(null);
    }
  }

  // Quick-add a brand-new decoration type right from this dropdown, with
  // sane $0 defaults — full pricing/turnaround/file-type setup can be
  // filled in later from the Pricing tab's AdminDecorationTypesManager.
  async function handleCreateDecoration() {
    const label = newDecorationLabel.trim();
    if (!label) {
      setDecorationError("Enter a name before adding.");
      return;
    }
    setDecorationBusyId("__new__");
    setDecorationError(null);
    try {
      const res = await fetch("/api/admin/decoration-types", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label,
          shortLabel: label,
          description: "",
          productTypes: ["hat", "shirt", "tumbler", "polo"],
          minQuantity: 0,
          setupFee: 0,
          setupFeeEnabled: false,
          pricingTiers: [{ minQty: 1, pricePerUnit: 0 }],
          turnaroundDays: "",
          acceptedFileTypes: [],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Create failed");
      setDecorations((prev) => [...prev, data.decoration]);
      setSelectedDecorationId(data.decoration.id);
      setSelectedColumnId("");
      setNewDecorationLabel("");
      setCreatingDecoration(false);
      setDecorationDropdownOpen(false);
    } catch (e) {
      setDecorationError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setDecorationBusyId(null);
    }
  }

  function startEditCharge(c: SetupChargeType) {
    setEditingChargeId(c.id);
    setChargeEditDraft({ label: c.label, price: c.price, taxable: c.taxable ?? true });
    setCreatingCharge(false);
    setChargeError(null);
  }

  async function saveChargeEdit(id: string) {
    if (!chargeEditDraft.label.trim()) {
      setChargeError("Enter a label before saving.");
      return;
    }
    setChargeBusyId(id);
    setChargeError(null);
    try {
      const res = await fetch("/api/admin/setup-charges", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          label: chargeEditDraft.label.trim(),
          price: chargeEditDraft.price,
          taxable: chargeEditDraft.taxable,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Save failed");
      setSetupCharges((prev) => prev.map((c) => (c.id === id ? data.charge : c)));
      setEditingChargeId(null);
      setQuote(null);
    } catch (e) {
      setChargeError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setChargeBusyId(null);
    }
  }

  // Deletes a charge from the shared catalog entirely (not just this quote)
  // — matches AdminSetupChargesManager's own delete behavior, since this is
  // the same underlying list. Also drops it from this quote's selection if
  // it was checked.
  async function handleDeleteCharge(c: SetupChargeType) {
    if (!confirm(`Delete "${c.label}" from the setup charges list? This removes it everywhere, not just this quote.`)) {
      return;
    }
    setChargeBusyId(c.id);
    setChargeError(null);
    try {
      const res = await fetch(`/api/admin/setup-charges?id=${encodeURIComponent(c.id)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Delete failed");
      setSetupCharges((prev) => prev.filter((x) => x.id !== c.id));
      setSelectedSetupChargeIds((prev) => prev.filter((x) => x !== c.id));
      if (editingChargeId === c.id) setEditingChargeId(null);
      setQuote(null);
    } catch (e) {
      setChargeError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setChargeBusyId(null);
    }
  }

  // Creates a brand-new reusable setup charge (saved to the shared catalog,
  // same as adding one on the "Setup Charges" tab) and immediately selects
  // it for this quote.
  async function handleCreateCharge() {
    const label = newChargeDraft.label.trim();
    if (!label) {
      setChargeError("Enter a label before adding.");
      return;
    }
    setChargeBusyId("__new__");
    setChargeError(null);
    try {
      const res = await fetch("/api/admin/setup-charges", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, price: newChargeDraft.price, taxable: newChargeDraft.taxable }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Create failed");
      setSetupCharges((prev) => [...prev, data.charge]);
      setSelectedSetupChargeIds((prev) => [...prev, data.charge.id]);
      setNewChargeDraft({ label: "", price: 0, taxable: true });
      setCreatingCharge(false);
      setQuote(null);
    } catch (e) {
      setChargeError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setChargeBusyId(null);
    }
  }

  function updateMiscFee(id: string, patch: Partial<PendingMiscFee>) {
    setMiscFees((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  }

  function addMiscFee() {
    const label = miscFeeLabel.trim();
    const amount = Number(miscFeeAmount);
    const quantity = Number(miscFeeQuantity);
    if (!label) {
      setMiscFeeError("Enter an item name before adding.");
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      setMiscFeeError("Enter an amount greater than 0.");
      return;
    }
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isInteger(quantity)) {
      setMiscFeeError("Enter a quantity of 1 or more.");
      return;
    }
    const feeId = `misc-${Date.now()}`;
    const description = miscFeeDescription.trim() || undefined;
    setMiscFees((prev) => [...prev, { id: feeId, label, amount, quantity, taxable: miscFeeTaxable, description }]);
    setMiscFeeLabel("");
    setMiscFeeDescription("");
    setMiscFeeAmount("");
    setMiscFeeQuantity("1");
    setMiscFeeTaxable(true);
    setMiscFeeError(null);
    setQuote(null);
  }

  function removeMiscFee(id: string) {
    setMiscFees((prev) => prev.filter((f) => f.id !== id));
    setQuote(null);
  }

  const selectedDecoration = decorations.find((d) => d.id === selectedDecorationId);
  const columnLabel =
    selectedDecoration?.priceColumns?.some((c) => c.label.toLowerCase().includes("stitch"))
      ? "Stitch count"
      : "Locations";

  function resetProductPicker() {
    setProductQuery("");
    setProductSuggestions([]);
    setSuggestionsOpen(false);
    setFoundProduct(null);
    setFoundProductLive(false);
    setSelectedColor("");
    setSizeQty({});
    setGarmentEdits({});
    setLookupError(null);
  }

  // `itemType` defaults to the admin's current selection (csItemType) —
  // pass it explicitly to also reset the type itself (see
  // onCustomerSuppliedItemTypeChange/onCatalogChange below).
  function resetCustomerSuppliedForm(itemType: "apparel" | "hat" | "other" = csItemType) {
    setCsDescription("");
    setCsBrand("");
    setCsStyleNumber("");
    setCsColor("");
    setCsPricedSizeRows(csDefaultRowsForType(itemType));
    setCsCustomItemRows([csDefaultCustomItemRow()]);
    setCsError(null);
  }

  function onCustomerSuppliedItemTypeChange(next: "apparel" | "hat" | "other") {
    setCsItemType(next);
    resetCustomerSuppliedForm(next);
  }

  function onCatalogChange(next: CatalogSource) {
    setCatalogSource(next);
    resetProductPicker();
    setCsItemType("other");
    resetCustomerSuppliedForm("other");
  }

  function onProductQueryChange(value: string) {
    setProductQuery(value);
    setFoundProduct(null);
    if (searchDebounce.current) clearTimeout(searchDebounce.current);
    const q = value.trim();
    if (q.length < 2) {
      setProductSuggestions([]);
      setSuggestionsOpen(false);
      return;
    }
    searchDebounce.current = setTimeout(async () => {
      setSearchLoading(true);
      try {
        const res = await fetch(
          `/api/admin/quote/search-products?catalog=${catalogSource}&q=${encodeURIComponent(q)}`
        );
        const data = await res.json();
        setProductSuggestions(data.results ?? []);
        setSuggestionsOpen(true);
      } catch {
        setProductSuggestions([]);
      } finally {
        setSearchLoading(false);
      }
    }, 250);
  }

  async function selectProduct(result: ManualQuoteSearchResult) {
    setSuggestionsOpen(false);
    setProductQuery(`${result.styleNumber} — ${result.name}`);
    setLookupLoading(true);
    setLookupError(null);
    setFoundProduct(null);
    try {
      const res = await fetch(
        `/api/admin/quote/manual-product?catalog=${catalogSource}&style=${encodeURIComponent(result.styleNumber)}`
      );
      const data = await res.json();
      if (!res.ok) {
        setLookupError(data.error || "Failed to load that product");
        return;
      }
      const product = data.product as ManualQuoteProduct;
      setFoundProduct(product);
      setFoundProductLive(Boolean(data.livePricingApplied));
      setSelectedColor(product.colors[0]?.colorName ?? "");
      const initialQty: Record<string, number> = {};
      const initialSizes = product.colors[0]?.sizes ?? [];
      if (initialSizes.length > 0) {
        for (const sz of initialSizes) initialQty[sz.name] = 0;
      } else {
        initialQty[ONE_SIZE_LABEL] = 0;
      }
      setSizeQty(initialQty);
      setGarmentEdits({});
    } catch {
      setLookupError("Failed to load that product — check your connection and try again.");
    } finally {
      setLookupLoading(false);
    }
  }

  const selectedColorRow = foundProduct?.colors.find((c) => c.colorName === selectedColor);
  // Colors come back from the catalog API in whatever order the feed has
  // them (not alphabetical) — sort just for display here so the admin can
  // scan/find a color quickly; doesn't affect selectedColor/selectedColorRow
  // lookups above, which still match by name regardless of list order.
  const sortedProductColors = foundProduct
    ? [...foundProduct.colors].sort((a, b) => a.colorName.localeCompare(b.colorName))
    : [];

  function fillOneEach() {
    if (!selectedColorRow) return;
    const next: Record<string, number> = {};
    for (const sz of selectedColorRow.sizes) next[sz.name] = 1;
    setSizeQty(next);
  }

  function clearQuantities() {
    if (!selectedColorRow) return;
    const next: Record<string, number> = {};
    for (const sz of selectedColorRow.sizes) next[sz.name] = 0;
    setSizeQty(next);
  }

  function addLine() {
    if (!foundProduct) return;
    const pickedColor = foundProduct.colors.find((c) => c.colorName === selectedColor);
    const sizes = Object.entries(sizeQty)
      .filter(([, qty]) => qty > 0)
      .map(([size, quantity]): QuoteSizeInput => {
        const e = garmentEdits[size];
        const hasEdit = e && (e.cost !== undefined || e.markup !== undefined || e.price !== undefined);
        // Pin the cost the admin saw in the picker (live vendor pricing)
        // whenever they edited this size, so markup applies to that cost.
        const shownCost = pickedColor?.sizes.find((r) => r.name === size)?.cost;
        const cost = e?.cost ?? (hasEdit ? shownCost : undefined);
        return {
          size,
          quantity,
          ...(cost !== undefined ? { garmentCostOverride: cost } : {}),
          ...(e?.markup !== undefined ? { garmentMarkupPercentOverride: e.markup } : {}),
          ...(e?.price !== undefined ? { garmentPriceOverride: e.price } : {}),
        };
      });
    if (sizes.length === 0) {
      setLookupError("Enter a quantity for at least one size before adding.");
      return;
    }
    // Looked up fresh here (rather than reading the render-scoped
    // selectedColorRow above) so this function stays a plain, self-contained
    // event handler for the purposes of React's purity analysis.
    const colorRow = foundProduct.colors.find((c) => c.colorName === selectedColor);
    const lineKey = `${foundProduct.styleNumber}-${selectedColor}-${Date.now()}`;
    const line: PendingLine = {
      key: lineKey,
      styleNumber: foundProduct.styleNumber,
      brandName: foundProduct.brandName,
      productName: foundProduct.productName,
      colorName: selectedColor,
      sizes,
      decorationId: selectedDecorationId || undefined,
      priceColumnId: selectedColumnId || undefined,
      taxable: lineTaxable,
      imageUrl: colorRow?.imageUrl,
      imageFallbackUrl: colorRow?.imageFallbackUrl,
      catalogSource,
    };
    insertNewLines([line]);
    // Reset the product picker for the next garment, but keep the chosen
    // decoration/catalog/locations — a real order is usually several
    // styles/colors under the same decoration and location count.
    resetProductPicker();
    setQuote(null);
  }

  // "Add to quote" for an ad-hoc (non-catalog-lookup) item — shared by both
  // CatalogSource === "customer-supplied" (free: the customer brought the
  // item in, so no garment cost is ever charged) and CatalogSource ===
  // "custom" (priced: the shop's own one-off item, charged like a catalog
  // garment). Both go through the same Apparel/Hat/Other garment-type
  // selector and csPricedSizeRows grid; the only difference is whether the
  // typed cost/markup actually gets attached to the line (isCustomPriced)
  // and how the line is labeled (see manualSource in lib/quote.ts).
  function addCustomerSuppliedLine() {
    const isCustomPriced = catalogSource === "custom";

    if (isCustomPriced) {
      // Each row is its own item (brand/style/color/size) — see
      // CsCustomItemRow's comment. Only quantity gates whether a row counts
      // (a blank Size defaults to "One Size" rather than silently dropping
      // the row's cost — that's what was causing costs to go missing when
      // a row's Size/Style text was left blank).
      const rowsWithQty = csCustomItemRows.filter((r) => r.quantity > 0);
      if (rowsWithQty.length === 0) {
        setCsError("Add a quantity for at least one item before adding.");
        return;
      }

      const order: string[] = [];
      const groups = new Map<string, CsCustomItemRow[]>();
      for (const r of rowsWithQty) {
        const key = csCustomItemGroupKey(r);
        if (!groups.has(key)) {
          groups.set(key, []);
          order.push(key);
        }
        groups.get(key)!.push(r);
      }

      const newLines: PendingLine[] = order.map((key, idx) => {
        const groupRows = groups.get(key)!;
        const first = groupRows[0];
        const brand = first.brand.trim();
        const styleNumber = first.styleNumber.trim();
        const colorName = first.colorName.trim();
        const sizes: QuoteSizeInput[] = groupRows.map((r) => ({
          size: r.size.trim() || "One Size",
          quantity: r.quantity,
          garmentCost: r.cost,
          garmentMarkupPercent: r.markupPercent,
        }));
        const description = styleNumber || brand || "Custom item";
        return {
          key: `custom-${Date.now()}-${idx}`,
          customerSupplied: true,
          itemDescription: description,
          itemType: "other",
          manualSource: "custom",
          brandNameInput: brand || undefined,
          styleNumber: styleNumber || undefined,
          colorName: colorName || undefined,
          sizes,
          decorationId: selectedDecorationId || undefined,
          priceColumnId: selectedColumnId || undefined,
          brandName: brand,
          productName: description,
          taxable: lineTaxable,
        };
      });

      insertNewLines(newLines);
      resetCustomerSuppliedForm(csItemType);
      setQuote(null);
      return;
    }

    const isHat = csItemType === "hat";

    const rowsWithQty = csPricedSizeRows.filter((r) => r.size.trim() && r.quantity > 0);
    if (rowsWithQty.length === 0) {
      setCsError("Add a quantity for at least one size before adding.");
      return;
    }

    const typedDescription = csDescription.trim();
    // For a hat, the default (when left blank) is just the style number —
    // not brand + style, since brandName is already shown on its own in
    // every "{brandName} {productName}" display (Items list, Preview,
    // PDFs); including the brand in both would duplicate it there.
    const description = typedDescription || (isHat ? csStyleNumber.trim() || "Hat" : "");
    if (!description) {
      setCsError("Enter an item description before adding.");
      return;
    }

    const sizes: QuoteSizeInput[] = rowsWithQty.map((r) => ({
      size: r.size.trim(),
      quantity: r.quantity,
    }));

    const line: PendingLine = {
      key: `customer-supplied-${Date.now()}`,
      customerSupplied: true,
      itemDescription: description,
      itemType: csItemType,
      manualSource: "customer-supplied",
      brandNameInput: isHat ? csBrand.trim() || undefined : undefined,
      styleNumber: isHat ? csStyleNumber.trim() || undefined : undefined,
      colorName: isHat ? csColor.trim() || undefined : undefined,
      sizes,
      decorationId: selectedDecorationId || undefined,
      priceColumnId: selectedColumnId || undefined,
      brandName: isHat ? csBrand.trim() || "Hat" : "Customer-supplied item",
      productName: description,
      taxable: lineTaxable,
    };
    insertNewLines([line]);
    resetCustomerSuppliedForm(csItemType);
    setQuote(null);
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key));
    setQuote(null);
    if (editingLineKey === key) setEditingLineKey(null);
  }

  // Sets (or clears, with override: undefined) one size row's manual price
  // override — see QuoteSizeInput.priceOverride. Only one kind is ever
  // active per row; setting a new one here replaces whatever was there
  // before ("last edit wins"), matching the Unit/Total/Discount % inputs in
  // the Items list below, each of which calls this with its own `kind`.
  function updateSizeOverride(lineKey: string, size: string, override: QuoteSizeInput["priceOverride"]) {
    setLines((prev) =>
      prev.map((l) =>
        l.key === lineKey
          ? { ...l, sizes: l.sizes.map((s) => (s.size === size ? { ...s, priceOverride: override } : s)) }
          : l
      )
    );
  }

  // Item Cost / Item Markup (%) / Item Price on a catalog line's size row.
  // Item Price is the final word when set; editing cost or markup clears it
  // (and any Unit/Total override) so the new cost × markup flows through.
  function updateSizeGarment(lineKey: string, size: string, field: keyof GarmentEdit, value: number | undefined) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== lineKey) return l;
        return {
          ...l,
          sizes: l.sizes.map((s) => {
            if (s.size !== size) return s;
            const n: QuoteSizeInput = { ...s };
            if (field === "cost") n.garmentCostOverride = value;
            if (field === "markup") n.garmentMarkupPercentOverride = value;
            if (field === "price") n.garmentPriceOverride = value;
            if (value !== undefined && field !== "price") n.garmentPriceOverride = undefined;
            if (value !== undefined && n.priceOverride && n.priceOverride.kind !== "discountPercent") {
              n.priceOverride = undefined;
            }
            return n;
          }),
        };
      })
    );
  }

  // Cost / markup / garment price on a shop-priced custom line (Pitbull hats,
  // Custom catalog items): those store garmentCost + garmentMarkupPercent on
  // each size directly, so edit them in place. Typing a garment price works
  // the markup out from the cost.
  function updateCustomSize(lineKey: string, size: string, field: "cost" | "markup" | "price", value: number | undefined) {
    if (value === undefined) return;
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== lineKey) return l;
        return {
          ...l,
          sizes: l.sizes.map((s) => {
            if (s.size !== size) return s;
            const n: QuoteSizeInput = { ...s };
            const cost = n.garmentCost ?? 0;
            if (field === "cost") n.garmentCost = value;
            if (field === "markup") n.garmentMarkupPercent = value;
            if (field === "price") {
              if (cost > 0) n.garmentMarkupPercent = Math.round((value / cost - 1) * 1000) / 10;
              else {
                n.garmentCost = value;
                n.garmentMarkupPercent = 0;
              }
            }
            if (n.priceOverride && n.priceOverride.kind !== "discountPercent") n.priceOverride = undefined;
            return n;
          }),
        };
      })
    );
  }

  // Sets (or clears, with value: undefined) a line's decoration per-unit
  // price override — see QuoteLineInput.decorationUnitPriceOverride.
  // Applies to every size row in the line uniformly, same as the computed
  // decoration price it replaces.
  function updatePersonalization(lineKey: string, value: string) {
    setLines((prev) => prev.map((l) => (l.key === lineKey ? { ...l, personalization: value || undefined } : l)));
  }

  function updateDecorationOverride(lineKey: string, value: number | undefined) {
    setLines((prev) =>
      prev.map((l) => (l.key === lineKey ? { ...l, decorationUnitPriceOverride: value } : l))
    );
  }

  // "Copy Style" — duplicates an already-added garment line as a new line
  // with the same catalog/product/decoration/color, right after the
  // original. The point (per the admin's request) isn't to create an exact
  // duplicate to keep as-is; it's a quick starting point for adding the
  // *same* garment in a *different* color — the admin is expected to open
  // the new line's inline editor right after and change its color. Works
  // for customer-supplied lines too (nothing color-specific to change,
  // but still a handy way to duplicate a repeated description/size
  // breakdown).
  function duplicateLine(key: string) {
    setLines((prev) => {
      const idx = prev.findIndex((l) => l.key === key);
      if (idx === -1) return prev;
      const source = prev[idx];
      const copy: PendingLine = {
        ...source,
        key: `${source.customerSupplied ? "cs" : source.styleNumber}-${source.colorName ?? ""}-copy-${Date.now()}`,
        sizes: source.sizes.map((s) => ({ ...s })),
        // A copy is a new line: it must not keep the source's id, or both
        // lines collide wherever lines are matched by id (new quote flow).
        lineId: undefined,
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
    setQuote(null);
  }

  // "Copy line item" — duplicates every garment in a numbered line item into
  // a NEW, separate line item (next free lineItem number for that
  // decoration), so the two are priced on their own quantities instead of
  // pooling for the decoration price break.
  function copyLineItem(idxs: number[]) {
    setLines((prev) => {
      const sources = idxs.map((i) => prev[i]).filter(Boolean);
      if (!sources.length) return prev;
      const deco = sources[0].decorationId ?? "";
      const col = sources[0].priceColumnId ?? "";
      const used = prev
        .filter((l) => (l.decorationId ?? "") === deco && (l.priceColumnId ?? "") === col)
        .map((l) => l.lineItem ?? 0);
      let n = 1;
      while (used.includes(n)) n++;
      const stamp = Date.now();
      const copies: PendingLine[] = sources.map((src, k) => ({
        ...src,
        key: `${src.customerSupplied ? "cs" : src.styleNumber}-${src.colorName ?? ""}-li${n}-${stamp}-${k}`,
        sizes: src.sizes.map((sz) => ({ ...sz })),
        lineItem: n,
        lineId: undefined,
      }));
      const insertAt = Math.max(...idxs) + 1;
      const next = [...prev];
      next.splice(insertAt, 0, ...copies);
      return next;
    });
    setQuote(null);
  }

  // Inline editing of an already-added garment line's color and/or
  // size/quantity breakdown, directly in the Items list — without removing
  // and re-adding it through the "Add a garment" picker. See
  // editingLineKey/editDraft state and the render block in the Items list
  // below.
  const [editingLineKey, setEditingLineKey] = useState<string | null>(null);
  const [editDraftColorName, setEditDraftColorName] = useState("");
  const [editDraftSizes, setEditDraftSizes] = useState<QuoteSizeInput[]>([]);
  const [editColors, setEditColors] = useState<ManualQuoteColor[] | null>(null);
  const [editColorsLoading, setEditColorsLoading] = useState(false);
  const [editColorsError, setEditColorsError] = useState<string | null>(null);
  // Customer-supplied "hat" lines only — free-text brand/style/color
  // (editDraftColorName above is only used for a catalog line's dropdown,
  // so a hat's color gets its own draft field here alongside brand/style).
  const [editDraftBrand, setEditDraftBrand] = useState("");
  const [editDraftStyleText, setEditDraftStyleText] = useState("");
  const [editDraftColorText, setEditDraftColorText] = useState("");

  // Tries each catalog in turn until one returns this style — used when a
  // line's catalogSource isn't known (e.g. it was loaded back from a saved
  // quote rather than added this session; see PendingLine.catalogSource).
  // Starts with the line's own catalogSource when it is known, so the
  // common case (editing a line added this session) is a single request.
  async function fetchColorsForEdit(line: PendingLine): Promise<{ colors: ManualQuoteColor[]; catalog: CatalogSource } | null> {
    const tryOrder: CatalogSource[] = line.catalogSource
      ? [line.catalogSource, ...(["sanmar", "ss", "custom"] as CatalogSource[]).filter((c) => c !== line.catalogSource)]
      : ["sanmar", "ss", "custom"];
    for (const catalog of tryOrder) {
      try {
        const res = await fetch(
          `/api/admin/quote/manual-product?catalog=${catalog}&style=${encodeURIComponent(line.styleNumber ?? "")}`
        );
        if (!res.ok) continue;
        const data = await res.json();
        const product = data.product as ManualQuoteProduct | undefined;
        if (product && product.colors.length > 0) {
          return { colors: product.colors, catalog };
        }
      } catch {
        // try the next catalog
      }
    }
    return null;
  }

  // Thumbnails (PendingLine.imageUrl) aren't persisted with a saved quote
  // (see that field's comment), so every line in a record just loaded back
  // from the server starts with no picture — the Items cards would show a
  // blank placeholder for every row until the admin opened "Edit" on each
  // one. Quietly re-look each catalog line up by style + color right after
  // mount so the thumbnails fill in on their own. Runs once per record (this
  // component remounts per record — see AdminQuotePageClient's
  // key={record?.id ?? "new"} — so the `lines` this effect starts from are
  // exactly what that record loaded with).
  useEffect(() => {
    const candidates = lines.filter((l) => !l.imageUrl && !l.customerSupplied && l.styleNumber && l.colorName);
    if (candidates.length === 0) return;
    let cancelled = false;
    candidates.forEach(async (line) => {
      const result = await fetchColorsForEdit(line);
      if (cancelled || !result) return;
      const target = line.colorName!.trim().toLowerCase();
      const color = result.colors.find((c) => c.colorName.trim().toLowerCase() === target);
      if (!color || (!color.imageUrl && !color.imageFallbackUrl)) return;
      setLines((prev) =>
        prev.map((l) =>
          l.key === line.key
            ? {
                ...l,
                imageUrl: color.imageUrl,
                imageFallbackUrl: color.imageFallbackUrl,
                catalogSource: l.catalogSource ?? result.catalog,
              }
            : l
        )
      );
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function startEditLine(line: PendingLine) {
    setEditingLineKey(line.key);
    setEditDraftColorName(line.colorName ?? "");
    setEditDraftSizes(line.sizes.map((s) => ({ ...s })));
    setEditDraftBrand(line.brandNameInput ?? "");
    setEditDraftStyleText(line.styleNumber ?? "");
    setEditDraftColorText(line.colorName ?? "");
    setEditColors(null);
    setEditColorsError(null);
    if (line.customerSupplied) return; // no catalog colors to fetch
    setEditColorsLoading(true);
    const result = await fetchColorsForEdit(line);
    setEditColorsLoading(false);
    if (!result) {
      setEditColorsError("Couldn't load this style's other colors — you can still edit quantities below.");
      return;
    }
    setEditColors(result.colors);
    // Now that we know which catalog this style actually lives in, remember
    // it on the line so a later edit/Copy Style skips the fallback search.
    if (!line.catalogSource) {
      setLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, catalogSource: result.catalog } : l)));
    }
  }

  function cancelEditLine() {
    setEditingLineKey(null);
    setEditColors(null);
    setEditColorsError(null);
  }

  // Changing color while editing re-maps the quantity breakdown onto the
  // new color's size list — carrying over a quantity wherever the size name
  // matches (the normal case: colors of the same style share the same size
  // run), dropping sizes the new color doesn't have, and adding any of the
  // new color's sizes not already present at quantity 0.
  function editDraftChangeColor(newColorName: string) {
    setEditDraftColorName(newColorName);
    const color = editColors?.find((c) => c.colorName === newColorName);
    if (!color) return;
    setEditDraftSizes((prev) => {
      const prevByName = new Map(prev.map((s) => [s.size, s.quantity]));
      if (color.sizes.length === 0) {
        return [{ size: ONE_SIZE_LABEL, quantity: prevByName.get(ONE_SIZE_LABEL) ?? 0 }];
      }
      return color.sizes.map((sz) => ({ size: sz.name, quantity: prevByName.get(sz.name) ?? 0 }));
    });
  }

  function editDraftSetQty(sizeName: string, quantity: number) {
    setEditDraftSizes((prev) => prev.map((s) => (s.size === sizeName ? { ...s, quantity } : s)));
  }

  function editDraftAddCustomSizeRow() {
    setEditDraftSizes((prev) => [...prev, { size: "", quantity: 0 }]);
  }

  function editDraftUpdateCustomSizeRow(index: number, patch: Partial<QuoteSizeInput>) {
    setEditDraftSizes((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function editDraftRemoveCustomSizeRow(index: number) {
    setEditDraftSizes((prev) => prev.filter((_, i) => i !== index));
  }

  function saveEditLine() {
    if (!editingLineKey) return;
    const cleanedSizes = editDraftSizes.filter((s) => s.size.trim() && s.quantity > 0);
    if (cleanedSizes.length === 0) {
      setEditColorsError("Enter a quantity for at least one size before saving.");
      return;
    }
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== editingLineKey) return l;
        const color = editColors?.find((c) => c.colorName === editDraftColorName);
        const isHat = l.customerSupplied && l.itemType === "hat";
        const showIdentity = l.customerSupplied && (l.itemType === "hat" || l.manualSource === "custom");
        return {
          ...l,
          colorName: !l.customerSupplied
            ? editDraftColorName
            : showIdentity
              ? editDraftColorText.trim() || undefined
              : l.colorName,
          styleNumber: showIdentity ? editDraftStyleText.trim() || undefined : l.styleNumber,
          brandNameInput: showIdentity ? editDraftBrand.trim() || undefined : l.brandNameInput,
          brandName: showIdentity ? editDraftBrand.trim() || (isHat ? "Hat" : "") : l.brandName,
          sizes: cleanedSizes,
          imageUrl: color?.imageUrl ?? l.imageUrl,
          imageFallbackUrl: color?.imageFallbackUrl ?? l.imageFallbackUrl,
        };
      })
    );
    setQuote(null);
    setEditingLineKey(null);
    setEditColors(null);
    setEditColorsError(null);
  }

  function buildQuoteInput() {
    return {
      customerId: customerId || undefined,
      customerName: customerName || undefined,
      customerCompany: customerCompany || undefined,
      customerEmail: customerEmail || undefined,
      quoteDate,
      dueDate: dueDate || undefined,
      netTermsDays: netTermsDays > 0 ? netTermsDays : undefined,
      termsBlank: netTermsDays === -1 || undefined,
      hidePaymentLink: hidePaymentLink || undefined,
      showPaymentLink: showPaymentLink || undefined,
      partnerCustomer: (partnerCustomer && PARTNER_CUSTOMER_IDS.has(customerId)) || undefined,
      notes: notes || undefined,
      customerNotes: customerNotes || undefined,
      depositPercent: depositPercent < 100 ? depositPercent : undefined,
      taxRatePercent: taxRatePercent > 0 ? taxRatePercent : undefined,
      militaryDiscount: militaryDiscount || undefined,
      lines: lines.map((l) => ({
        // Stable id (job-folder mock-ups link to it); new lines use their key.
        lineId: l.lineId || l.key,
        styleNumber: l.styleNumber,
        catalogSource: l.catalogSource === "ss" || l.catalogSource === "sanmar" ? l.catalogSource : undefined,
        colorName: l.colorName,
        sizes: l.sizes,
        decorationId: l.decorationId,
        priceColumnId: l.priceColumnId,
        customerSupplied: l.customerSupplied,
        itemDescription: l.itemDescription,
        itemType: l.itemType,
        manualSource: l.manualSource,
        brandNameInput: l.brandNameInput,
        taxable: l.taxable,
        decorationUnitPriceOverride: l.decorationUnitPriceOverride,
        decorationName: l.decorationId ? l.decorationName?.trim() || undefined : undefined,
        personalization: l.personalization?.trim() || undefined,
        ...(l.lineItem ? { lineItem: l.lineItem } : {}),
        ...(l.optional ? { optional: true } : {}),
      })),
      setupChargeIds: selectedSetupChargeIds,
      miscFees:
        miscFees.length > 0
          ? miscFees
              .filter((f) => f.label.trim() && f.amount > 0 && f.quantity > 0)
              .map(({ label, amount, quantity, taxable, description }) => ({
              label: label.trim(),
              amount,
              quantity,
              taxable,
              ...(description?.trim() ? { description: description.trim() } : {}),
            }))
          : undefined,
    };
  }

  async function generateQuote() {
    if (lines.length === 0 && selectedSetupChargeIds.length === 0 && miscFees.length === 0) return;
    setQuoteLoading(true);
    setQuoteError(null);
    setQuote(null);
    try {
      const res = await fetch("/api/admin/quote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildQuoteInput()),
      });
      const data = await res.json();
      if (!res.ok) {
        setQuoteError(data.error || "Failed to compute quote");
        return;
      }
      setQuote(data.quote as ComputedQuote);
    } catch {
      setQuoteError("Failed to compute quote — check your connection and try again.");
    } finally {
      setQuoteLoading(false);
    }
  }

  // Keep the Preview section's total always in sync with the current lines
  // and setup charges, instead of only computing it once and then going
  // stale until the admin remembers to click "Preview quote" again — a
  // short debounce (rather than firing on every keystroke of a quantity
  // input) coalesces rapid edits into one recompute.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (lines.length === 0 && selectedSetupChargeIds.length === 0 && miscFees.length === 0) {
        setQuote(null);
        return;
      }
      generateQuote();
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, selectedSetupChargeIds, miscFees, taxRatePercent, militaryDiscount]);

  // Autosave on a saved record: previously, adding/removing a garment,
  // setup charge, or other charge only updated this component's in-memory
  // state — nothing reached the server until the admin scrolled back up and
  // explicitly clicked "Save changes" again. Several reports of a saved
  // quote reopening with its items missing turned out to be this: the admin
  // added items after the first save, then navigated away (e.g. "Back to
  // quotes") without a second explicit save, and nothing had actually been
  // persisted. Once a record exists (activeRecord is set — i.e. it's been
  // saved at least once, via the "Save & add line item" button above),
  // every further change to the items themselves is now pushed to the
  // server automatically on the same short debounce as the live preview.
  // Skipped entirely for a brand-new, not-yet-saved quote (no activeRecord
  // yet — the Items section isn't even shown until then) and for the Quick
  // Quote builder (mode "quick" has no save step at all) — and skipped on
  // the very first run after a record loads/saves, so hydrating from the
  // server doesn't immediately re-PUT the same data.
  //
  // autosavePendingRef / saveQuoteRef below exist to close a narrower
  // version of that exact same bug: this effect's own cleanup
  // (`clearTimeout(timer)`) also fires on a real unmount — e.g. the admin
  // adds an item, then clicks "← Back to quotes" within the 800ms debounce
  // window — which silently cancelled the pending save instead of letting
  // it go out, so the edit was lost even though autosave was "on." The
  // dedicated empty-deps effect further down flushes that pending save
  // immediately when the component actually unmounts, instead of just
  // cancelling it.
  const skipNextAutosaveRef = useRef(true);
  const autosavePendingRef = useRef(false);
  const saveQuoteRef = useRef<(opts?: { force?: boolean }) => Promise<boolean>>(async () => true);
  const saveInFlightRef = useRef(false);
  const saveQueuedRef = useRef<null | "normal" | "force">(null);
  const lastSavedBodyRef = useRef<string | null>(null);
  // The save now running (resolves true when it was stored), what the form
  // holds right now, and the version of the record the next save builds on.
  // Refs, so code that waits on a save (ensureSaved, the queued re-save)
  // reads the latest values instead of the ones from an earlier render.
  const savePromiseRef = useRef<Promise<boolean> | null>(null);
  const currentBodyRef = useRef("");
  const saveMessageOwedRef = useRef(false);
  const editConflictRef = useRef(false);
  const expectedUpdatedAtRef = useRef<string | undefined>(initialRecord?.contentUpdatedAt);
  useEffect(() => {
    saveQuoteRef.current = (opts) => saveQuote(opts);
    currentBodyRef.current = JSON.stringify(buildQuoteInput());
    editConflictRef.current = !!editConflict;
  });
  // A record opens already saved: remember what it looked like, so only a
  // real change counts as unsaved. Without this, opening a quote always
  // started a background save a moment later (the thumbnails loading was
  // enough), and "Save changes" was greyed out for the seconds it took —
  // notes typed in that window were never sent, yet "Quote updated." showed.
  useEffect(() => {
    if (activeRecord) lastSavedBodyRef.current = JSON.stringify(buildQuoteInput());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (skipNextAutosaveRef.current) {
      skipNextAutosaveRef.current = false;
      return;
    }
    if (mode !== "full" || !activeRecord) return;
    autosavePendingRef.current = true;
    const timer = setTimeout(() => {
      autosavePendingRef.current = false;
      saveQuote();
    }, 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, selectedSetupChargeIds, miscFees, militaryDiscount]);
  // Fires exactly once, on the component's real unmount (empty dep array —
  // a dependency-change cleanup is a different function instance each time,
  // this one never changes). If an autosave was debounced and still
  // pending, send it now as a fire-and-forget request instead of letting it
  // get silently cancelled — the fetch keeps running after unmount since
  // it isn't tied to React's lifecycle, it just won't update this
  // component's own (now-gone) state.
  useEffect(() => {
    return () => {
      if (autosavePendingRef.current) {
        autosavePendingRef.current = false;
        saveQuoteRef.current();
      }
    };
  }, []);

  // `recordId`/`loadingKey` let this also download a DIFFERENT saved
  // record's PDF (the linked quote an invoice was converted from — see the
  // "Download quote PDF" button below) while still defaulting to the
  // record currently open in the builder.
  async function downloadPdf(mode: PdfMode, opts?: { recordId?: string; loadingKey?: PdfMode | "linked-quote" }) {
    const recordId = opts?.recordId ?? activeRecord?.id;
    setPdfLoading(opts?.loadingKey ?? mode);
    setQuoteError(null);
    // Open the tab synchronously, in direct response to the click — doing
    // this only after an `await` below (or using a.download on a same-tab
    // anchor, which mobile Safari largely ignores) is what was actually
    // navigating the admin's current tab away instead of leaving the PDF
    // open in a new one.
    const tab = window.open("", "_blank");
    try {
      if (recordId) {
        // The PDF is built from the saved record: save what's on screen first.
        if (!opts?.recordId && !(await ensureSaved())) {
          tab?.close();
          setQuoteError(NOT_SAVED_MESSAGE);
          return;
        }
        // A saved record: navigate the tab straight to the PDF route
        // instead of fetching it here and building a Blob object URL. The
        // route's own Content-Disposition ("inline; filename=...") is what
        // actually determines the saved filename once the admin does
        // Save As/download from that tab — a real navigation honors it
        // natively, where a fetch()-built Blob loses it entirely (the
        // "wrap it in a File" workaround some browsers use for Blob URLs
        // isn't reliably honored by every browser's own PDF viewer/Save
        // As, which is why this still showed a random blob-id filename).
        // Cookies go along automatically since it's same-origin.
        if (tab) {
          tab.location.href = `${apiBase}/quotes/${recordId}/pdf?mode=${mode}`;
        } else {
          window.open(`${apiBase}/quotes/${recordId}/pdf?mode=${mode}`, "_blank");
        }
        return;
      }
      // An unsaved quote has no saved record to navigate to — falls back
      // to the ad-hoc compute-and-render endpoint, which needs a POST body
      // and so can't be reached by a plain tab navigation. Named from the
      // response's own Content-Disposition header via a File-wrapped Blob
      // instead (see lib/client-download.ts) — not as reliable as a real
      // navigation, but this path is just a quick, not-yet-saved preview.
      const res = await fetch("/api/admin/quote/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...buildQuoteInput(), mode }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setQuoteError(data.error || "Failed to generate PDF");
        tab?.close();
        return;
      }
      const url = await responseToNamedObjectUrl(res, "document.pdf");
      if (tab) {
        tab.location.href = url;
      } else {
        window.open(url, "_blank");
      }
      // Give the new tab time to actually load the blob before revoking it.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setQuoteError("Failed to generate PDF — check your connection and try again.");
      tab?.close();
    } finally {
      setPdfLoading(null);
    }
  }

  // Resolves true when the record on the server matches what was sent (or
  // nothing needed saving), false when the save was refused or failed.
  // `manual` is the "Save changes" button: it always saves, even when the
  // form looks unchanged, so the click is never silently ignored.
  async function saveQuote(opts?: { force?: boolean; manual?: boolean }): Promise<boolean> {
    // Autosave stays quiet while a conflict is waiting on the admin's choice.
    if (editConflict && !opts?.force) return false;
    // One save at a time: opening an invoice used to fire several background
    // saves at once (each takes seconds), and overlapping saves could undo a
    // payment recorded meanwhile. A save asked for mid-flight runs once after.
    if (saveInFlightRef.current) {
      saveQueuedRef.current = opts?.force ? "force" : saveQueuedRef.current || "normal";
      return savePromiseRef.current ?? false;
    }
    // Nothing changed since the last save: skip it.
    if (activeRecord && !opts?.force && !opts?.manual) {
      const body = JSON.stringify(buildQuoteInput());
      if (body === lastSavedBodyRef.current) {
        setSaving(false);
        // The save before this one already stored everything: say so now.
        if (saveMessageOwedRef.current) {
          saveMessageOwedRef.current = false;
          setSaveMessage("Quote updated.");
        }
        return true;
      }
    }
    saveInFlightRef.current = true;
    setSaving(true);
    setSaveMessage(null);
    setQuoteError(null);
    const run = (async (): Promise<boolean> => {
      try {
        const isUpdate = !!activeRecord;
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        const expected = expectedUpdatedAtRef.current ?? activeRecord?.contentUpdatedAt;
        if (isUpdate && !opts?.force && expected) {
          headers["x-expected-updated-at"] = expected;
        }
        const sentBody = JSON.stringify(buildQuoteInput());
        const res = await fetch(isUpdate ? `/api/admin/quotes/${activeRecord!.id}` : "/api/admin/quotes", {
          method: isUpdate ? "PUT" : "POST",
          headers,
          body: isUpdate ? sentBody : JSON.stringify({ ...buildQuoteInput(), kind: createAs }),
        });
        const data = await res.json();
        if (res.status === 409 && data.conflict) {
          editConflictRef.current = true;
          setEditConflict({ updatedAt: data.conflict.updatedAt });
          return false;
        }
        if (!res.ok) {
          setQuoteError(data.error || "Failed to save quote");
          return false;
        }
        const record = data.record as QuoteRecord;
        lastSavedBodyRef.current = sentBody;
        expectedUpdatedAtRef.current = record.contentUpdatedAt;
        editConflictRef.current = false;
        setEditConflict(null);
        setActiveRecord(record);
        setQuote(record.computed);
        // Another save is waiting (something changed, or "Save changes" was
        // pressed, while this one was on its way): not done yet, so don't
        // say "updated" until that one lands.
        saveMessageOwedRef.current = !!saveQueuedRef.current;
        if (!saveQueuedRef.current) {
          setSaveMessage(
            (isUpdate ? "Quote updated." : record.status === "invoice" ? "Invoice saved." : "Quote saved.") +
              (data.persisted === false ? " No durable storage connected yet — see the list below." : "")
          );
        }
        onSaved?.(record);
        return true;
      } catch {
        setQuoteError("Failed to save quote — check your connection and try again.");
        return false;
      } finally {
        saveInFlightRef.current = false;
        savePromiseRef.current = null;
        const queued = saveQueuedRef.current;
        saveQueuedRef.current = null;
        if (queued) {
          // Keeps showing "Saving…" until the follow-up save is done.
          setTimeout(() => saveQuoteRef.current(queued === "force" ? { force: true } : undefined), 0);
        } else {
          setSaving(false);
        }
      }
    })();
    savePromiseRef.current = run;
    return run;
  }

  // Before anything that reads the SAVED record on the server (a PDF, Send
  // to customer, Convert, Create a copy): wait for a save that's on its way
  // and send any edit that hasn't been saved yet — otherwise the PDF or
  // email shows the previous version (e.g. the old customer notes). False
  // when the changes could not be saved.
  async function ensureSaved(): Promise<boolean> {
    if (mode !== "full" || !activeRecord) return true;
    for (let i = 0; i < 5; i++) {
      if (savePromiseRef.current) {
        await savePromiseRef.current;
        // Let a queued follow-up save start before looking again.
        await new Promise((r) => setTimeout(r, 30));
        continue;
      }
      if (editConflictRef.current) return false;
      if (currentBodyRef.current === lastSavedBodyRef.current) return true;
      autosavePendingRef.current = false;
      const ok = await saveQuoteRef.current();
      if (!ok) return false;
      await new Promise((r) => setTimeout(r, 30));
    }
    return !savePromiseRef.current && currentBodyRef.current === lastSavedBodyRef.current;
  }
  const NOT_SAVED_MESSAGE = "Your latest changes could not be saved, so this was not done. Press Save changes and try again.";

  // Creates (or, if this quote was already converted before, just opens)
  // the linked invoice — a brand-new, separate record (see
  // lib/quotes-store.ts's convertQuoteToInvoice), not this same one with a
  // flipped status. Navigates the admin straight there, same as clicking
  // Edit on it from the Invoices tab, since this builder instance is still
  // showing the quote.
  async function convertToInvoice() {
    if (!activeRecord) return;
    setConverting(true);
    setQuoteError(null);
    try {
      if (!(await ensureSaved())) {
        setQuoteError(NOT_SAVED_MESSAGE);
        return;
      }
      const res = await fetch(`/api/admin/quotes/${activeRecord.id}/convert`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setQuoteError(data.error || "Failed to convert to invoice");
        return;
      }
      const record = data.record as QuoteRecord;
      router.push(recordHref(record.id));
    } catch {
      setQuoteError("Failed to convert to invoice — check your connection and try again.");
    } finally {
      setConverting(false);
    }
  }

  // Creates an independent copy of this record as a brand-new quote or
  // invoice (lib/quotes-store.ts's duplicateQuote) — not a conversion, no
  // link back to this one — then jumps straight to editing the copy. See
  // copyMenuOpen/handleDuplicate's twin in AdminSavedQuotesList.tsx for the
  // same action from the saved-list rows.
  async function handleDuplicate(kind: "quote" | "invoice") {
    if (!activeRecord) return;
    setCopyMenuOpen(false);
    setDuplicating(true);
    setQuoteError(null);
    try {
      if (!(await ensureSaved())) {
        setQuoteError(NOT_SAVED_MESSAGE);
        return;
      }
      const res = await fetch(`/api/admin/quotes/${activeRecord.id}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const data = await res.json();
      if (!res.ok) {
        setQuoteError(data.error || "Failed to create a copy");
        return;
      }
      const record = data.record as QuoteRecord;
      router.push(recordHref(record.id));
    } catch {
      setQuoteError("Failed to create a copy — check your connection and try again.");
    } finally {
      setDuplicating(false);
    }
  }

  return (
    <>
    <div className="space-y-8">
      {activeRecord && (
        <div className="bg-admin-ink/5 border border-admin-ink/10 shadow-sm rounded-2xl px-4 py-2.5 text-sm space-y-2.5">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="text-admin-ink/88">
            Editing{" "}
            {activeRecord.order
              ? `order #${activeRecord.order.number}`
              : activeRecord.status === "invoice"
              ? `invoice ${activeRecord.invoiceNumber}`
              : activeRecord.potential
                ? "potential quote"
                : activeRecord.quoteNumber
                  ? `quote ${activeRecord.quoteNumber}`
                  : "saved quote"}{" "}
            <span className="text-admin-ink/62">
              (saved {new Date(activeRecord.updatedAt).toLocaleDateString()})
            </span>
            {activeRecord.status === "quote" && activeRecord.potential && (
              <button
                type="button"
                onClick={async () => {
                  const res = await fetch(`/api/admin/quotes/${activeRecord.id}/to-order`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({}),
                  });
                  const data = await res.json().catch(() => null);
                  if (res.ok && data?.record) setActiveRecord(data.record);
                  else alert(data?.error ?? "Couldn't create the order");
                }}
                className="ml-2 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90"
                title="Accept this draft — it becomes an order (with its quote and invoice) in Orders"
              >
                Create order
              </button>
            )}
            {activeRecord.status === "invoice" && activeRecord.invoiceStatus && !activeRecord.order && (
              <span
                className={`ml-2 px-2 py-0.5 rounded-full text-xs font-medium ${
                  activeRecord.invoiceStatus === "paid"
                    ? "bg-green-100 text-green-800"
                    : activeRecord.invoiceStatus === "partially_paid"
                      ? "bg-amber-100 text-amber-800"
                      : "bg-red-100 text-red-700"
                }`}
              >
                {activeRecord.invoiceStatus.replace("_", " ")}
              </span>
            )}
            {activeRecord.status === "quote" && activeRecord.linkedInvoiceId && (
              <button
                onClick={() => router.push(recordHref(activeRecord.linkedInvoiceId!))}
                className="ml-2 px-2 py-0.5 rounded-full text-xs font-medium border border-admin-ink/20 text-admin-ink/88 hover:bg-admin-ink/5"
                title="Open the invoice created from this quote"
              >
                → Invoice {activeRecord.linkedInvoiceNumber ?? ""}
              </button>
            )}
            {activeRecord.status === "invoice" && activeRecord.linkedQuoteId && (
              <button
                onClick={() => router.push(recordHref(activeRecord.linkedQuoteId!))}
                className="ml-2 px-2 py-0.5 rounded-full text-xs font-medium border border-admin-ink/20 text-admin-ink/88 hover:bg-admin-ink/5"
                title="Open the quote this invoice was created from"
              >
                from Quote {activeRecord.linkedQuoteNumber ?? ""}
              </button>
            )}
          </div>
          {!activeRecord.order && (
            <button
              onClick={startNewQuote}
              className="text-xs text-admin-ink/80 px-3 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-card shrink-0"
            >
              Start a new quote
            </button>
          )}
        </div>

        {/* Primary actions, moved up here next to the record status instead
            of sitting below the whole Items/Preview section where they were
            easy to lose track of while scrolling — matching the reference
            quoting tool's header (a couple of direct actions, everything
            else behind one "⋯ More" menu). Only a couple stay directly
            visible: Save, and Send to customer; Preview/refresh, Convert to
            invoice, Create a copy, and all four PDF downloads move into the
            menu. */}
        {editConflict && (
          <div className="mt-2.5 rounded-xl border border-amber-400 bg-amber-50 text-amber-900 px-3 py-2.5 text-xs">
            <p className="font-semibold">Someone else saved changes to this {activeRecord?.status === "invoice" ? "invoice" : "quote"}.</p>
            <p className="mt-0.5">
              It was saved on another device at{" "}
              {new Date(editConflict.updatedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}, after you
              opened it here. Your latest changes have <strong>not</strong> been saved yet.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-semibold hover:bg-amber-700"
              >
                Load their version (discard mine)
              </button>
              <button
                type="button"
                onClick={() => saveQuote({ force: true })}
                className="px-3 py-1.5 rounded-lg border border-amber-500 hover:bg-amber-100"
              >
                Keep mine (overwrite theirs)
              </button>
            </div>
          </div>
        )}

        {mode === "full" && (
          <div className="flex items-center gap-2 flex-wrap pt-2.5 border-t border-admin-ink/10">
            <button
              onClick={() => saveQuote({ manual: true })}
              className="text-xs px-3 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink font-semibold hover:bg-admin-accent/90 disabled:opacity-40"
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
            <button
              onClick={async () => {
                if (await ensureSaved()) setSendModalOpen(true);
                else setQuoteError(NOT_SAVED_MESSAGE);
              }}
              className="text-xs px-3 py-1.5 rounded-xl bg-admin-ink/10 text-admin-ink hover:bg-admin-ink/15"
            >
              Send to customer
            </button>
            {activeRecord.status === "quote" && (
              <button
                onClick={convertToInvoice}
                disabled={converting}
                className="text-xs px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5 disabled:opacity-40"
              >
                {converting ? "Converting…" : "Convert to invoice"}
              </button>
            )}
            <div className="relative ml-auto" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setMoreMenuOpen((o) => !o)}
                title="More actions"
                className="text-xs px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
              >
                ⋯ More
              </button>
              {moreMenuOpen && (
                <div className="absolute right-0 z-40 mt-1 w-64 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-1.5">
                  <button
                    onClick={() => {
                      generateQuote();
                      setMoreMenuOpen(false);
                    }}
                    disabled={quoteLoading}
                    className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5 disabled:opacity-40"
                  >
                    {quoteLoading ? "Calculating…" : "Refresh preview"}
                  </button>
                  <div className="h-px bg-admin-ink/10 my-1" />
                  <button
                    onClick={() => {
                      // Reflects whatever this record actually is — an
                      // invoice always downloads as an invoice (mode
                      // "invoice"; the server only honors that mode once
                      // record.status is "invoice", same guard as before),
                      // a quote always downloads as a quote (mode
                      // "customer"). Previously this always used "customer"
                      // mode, which rendered a Quote-titled PDF even while
                      // editing an invoice.
                      downloadPdf(isInvoice ? "invoice" : "customer");
                      setMoreMenuOpen(false);
                    }}
                    disabled={pdfLoading !== null}
                    className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5 disabled:opacity-40"
                  >
                    {pdfLoading === "customer" || pdfLoading === "invoice"
                      ? "Generating…"
                      : isInvoice
                        ? "Download customer PDF (invoice)"
                        : "Download customer PDF (quote)"}
                  </button>
                  {activeRecord.status === "invoice" && activeRecord.linkedQuoteId && (
                    <button
                      onClick={() => {
                        downloadPdf("customer", {
                          recordId: activeRecord.linkedQuoteId,
                          loadingKey: "linked-quote",
                        });
                        setMoreMenuOpen(false);
                      }}
                      disabled={pdfLoading !== null}
                      className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5 disabled:opacity-40"
                      title={`Download the original quote ${activeRecord.linkedQuoteNumber ?? ""} this invoice was converted from`}
                    >
                      {pdfLoading === "linked-quote" ? "Generating…" : "Download quote PDF"}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      downloadPdf("internal");
                      setMoreMenuOpen(false);
                    }}
                    disabled={pdfLoading !== null}
                    className="w-full text-left text-sm text-admin-accent px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5 disabled:opacity-40"
                  >
                    {pdfLoading === "internal" ? "Generating…" : "Download company PDF (with cost)"}
                  </button>
                  <button
                    onClick={() => {
                      downloadPdf("work-order");
                      setMoreMenuOpen(false);
                    }}
                    disabled={pdfLoading !== null}
                    className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5 disabled:opacity-40"
                  >
                    {pdfLoading === "work-order" ? "Generating…" : "Download work order"}
                  </button>
                  <div className="h-px bg-admin-ink/10 my-1" />
                  {copyMenuOpen ? (
                    <div className="px-2.5 py-1.5">
                      <p className="text-xs text-admin-ink/72 mb-1.5">Copy as:</p>
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => handleDuplicate("quote")}
                          disabled={duplicating}
                          className="flex-1 text-xs px-2.5 py-1 rounded-lg bg-admin-ink/10 hover:bg-admin-ink/20 disabled:opacity-40"
                        >
                          {duplicating ? "…" : "Quote"}
                        </button>
                        <button
                          onClick={() => handleDuplicate("invoice")}
                          disabled={duplicating}
                          className="flex-1 text-xs px-2.5 py-1 rounded-lg bg-admin-ink/10 hover:bg-admin-ink/20 disabled:opacity-40"
                        >
                          {duplicating ? "…" : "Invoice"}
                        </button>
                        <button
                          onClick={() => setCopyMenuOpen(false)}
                          className="text-xs px-2 py-1 text-admin-ink/62 hover:text-admin-ink"
                          title="Cancel"
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => setCopyMenuOpen(true)}
                      title="Create an independent copy of this as a new quote or invoice"
                      className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5"
                    >
                      Create a copy
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        {mode === "full" && saveMessage && <p className="text-xs text-green-700">{saveMessage}</p>}
        {quoteError && <p className="text-xs text-red-600">{quoteError}</p>}
        </div>
      )}

      {/* Customer / quote header — skipped entirely in "quick" mode (Quick
          Quote tab): no customer to look up, no payment terms to set. */}
      {mode === "full" && (
      <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
        <h3 className="text-sm font-semibold text-admin-ink mb-3">{isInvoice ? "Invoice details" : "Quote details"}</h3>

        {customers.length > 0 && (
          <div className="relative max-w-sm mb-3">
            <label className="text-xs text-admin-ink/80">
              Load a saved customer (optional)
              <input
                value={customerQuery}
                onChange={(e) => {
                  setCustomerQuery(e.target.value);
                  setCustomerSuggestionsOpen(true);
                }}
                onFocus={() => setCustomerSuggestionsOpen(true)}
                onBlur={() => setTimeout(() => setCustomerSuggestionsOpen(false), 150)}
                className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                placeholder="Search by name, company, or email…"
              />
            </label>
            {customerSuggestionsOpen && customerSuggestions.length > 0 && (
              <ul className="absolute z-40 mt-1 w-full max-h-56 overflow-y-auto bg-admin-card border border-admin-ink/20 rounded-xl shadow-lg text-sm">
                {customerSuggestions.map(({ c, ct, key }) => (
                  <li key={key}>
                    <button
                      type="button"
                      onMouseDown={() => selectCustomer(c, ct)}
                      className="block w-full text-left px-3 py-2 hover:bg-admin-ink/5"
                    >
                      <span className="font-medium text-admin-ink">{ct ? ct.name : c.contactName || c.name}</span>{" "}
                      <span className="text-admin-ink/62">
                        {(ct ? [c.name, ct.role, ct.email] : [c.contactName ? c.name : c.company, c.email]).filter(Boolean).join(" · ")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <label className="text-xs text-admin-ink/80">
            Customer name
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
              placeholder="Jane Smith"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Company (optional)
            <input
              value={customerCompany}
              onChange={(e) => setCustomerCompany(e.target.value)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Email (optional)
            <input
              value={customerEmail}
              onChange={(e) => setCustomerEmail(e.target.value)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            {isInvoice ? "Invoice date" : "Quote date"}
            <input
              type="date"
              value={quoteDate}
              onChange={(e) => setQuoteDate(e.target.value)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Due date (optional)
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Net terms
            <select
              value={netTermsDays}
              onChange={(e) => {
                const v = Number(e.target.value);
                setNetTermsDays(v);
                // Net-terms accounts usually pay by PO/check — hide the pay
                // button by default when net terms are picked (still toggleable).
                if (v && netTermsDays <= 0) setHidePaymentLink(true);
              }}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            >
              <option value={0}>None (use payment terms)</option>
              <option value={-1}>Blank (pricing-only quote)</option>
              {[15, 30, 45, 60, 90].map((d) => (
                <option key={d} value={d}>
                  Net {d}
                </option>
              ))}
            </select>
          </label>
          {isInvoice ? (
            <label className="text-xs text-admin-ink/80 flex items-center gap-2 mt-5">
              <input type="checkbox" checked={hidePaymentLink} onChange={(e) => setHidePaymentLink(e.target.checked)} />
              Hide online payment link on PDF
            </label>
          ) : (
            <label className="text-xs text-admin-ink/80 flex items-center gap-2 mt-5">
              <input type="checkbox" checked={showPaymentLink} onChange={(e) => setShowPaymentLink(e.target.checked)} />
              Show payment link on quote
            </label>
          )}
          {PARTNER_CUSTOMER_IDS.has(customerId) && (
            <label className="text-xs text-admin-ink/80 flex items-center gap-2 mt-5" title="Priced at your retail for the partner's own customer. Shows on the partner site so they can add their markup.">
              <input type="checkbox" checked={partnerCustomer} onChange={(e) => setPartnerCustomer(e.target.checked)} />
              For partner&apos;s customer
            </label>
          )}
        </div>
        {typedCustomerIsNew && addCustomerDismissed !== typedCustomerKey && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-green-700/30 bg-green-50 px-3 py-2 text-sm">
            <span className="text-admin-ink">
              &lsquo;{customerCompany.trim() || customerName.trim()}&rsquo; isn&rsquo;t a saved customer.
            </span>
            <button
              type="button"
              onClick={addTypedCustomer}
              disabled={addCustomerBusy}
              className="px-3 py-1 rounded-lg font-semibold text-green-800 border border-green-700/40 hover:bg-green-100 disabled:opacity-50"
            >
              {addCustomerBusy ? "Adding…" : "+ Add as new customer"}
            </button>
            <button
              type="button"
              onClick={() => setAddCustomerDismissed(typedCustomerKey)}
              className="px-2 py-1 text-admin-ink/70 underline"
            >
              Not now
            </button>
            {addCustomerError && <span role="alert" className="text-red-700">{addCustomerError}</span>}
          </div>
        )}
        <label className="block text-xs text-admin-ink/80 mt-3">
          Customer notes (optional, printed on the customer quote &amp; invoice)
          <textarea
            value={customerNotes}
            onChange={(e) => setCustomerNotes(e.target.value)}
            className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            rows={2}
          />
        </label>
        <label className="block text-xs text-admin-ink/80 mt-3">
          Internal notes (internal PDF &amp; work order only, never shown to the customer)
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm bg-amber-50/60"
            rows={2}
          />
        </label>

        <div className="mt-3">
          <p className="text-xs text-admin-ink/80 mb-1">Payment terms</p>
          <div className="relative inline-block" ref={paymentTermsRef}>
            <button
              type="button"
              onClick={() => setPaymentTermsOpen((o) => !o)}
              className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
            >
              {customPercentMode
                ? `Custom — ${depositPercent}% deposit`
                : (paymentTerms.find((t) => t.depositPercent === depositPercent)?.label ??
                  `${depositPercent}% deposit`)}
              <span className="text-admin-ink/62">{paymentTermsOpen ? "▲" : "▼"}</span>
            </button>

            {paymentTermsOpen && (
              <div className="absolute z-40 mt-1 w-80 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-2 max-h-96 overflow-y-auto">
                {paymentTerms.map((t) => {
                  const isEditing = editingTermId === t.id;
                  const busy = termBusyId === t.id;
                  if (isEditing) {
                    return (
                      <div key={t.id} className="px-2 py-2 border-b border-admin-ink/5 last:border-b-0">
                        <div className="flex flex-col gap-1.5">
                          <input
                            value={termEditDraft.label}
                            onChange={(e) => setTermEditDraft((d) => ({ ...d, label: e.target.value }))}
                            className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                            placeholder="Label"
                          />
                          <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                            Deposit
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={termEditDraft.depositPercent}
                              onChange={(e) =>
                                setTermEditDraft((d) => ({
                                  ...d,
                                  depositPercent: Math.min(100, Math.max(1, Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-16 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                            />
                            %
                          </label>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => saveTermEdit(t.id)}
                              disabled={busy}
                              className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                            >
                              {busy ? "Saving…" : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingTermId(null)}
                              className="text-xs text-admin-ink/80 hover:underline"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={t.id}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5 last:border-b-0"
                    >
                      <button
                        type="button"
                        onClick={() => selectPaymentTerm(t)}
                        className="flex-1 min-w-0 text-left text-sm text-admin-ink/94"
                      >
                        <span className="truncate">{t.label}</span>{" "}
                        <span className="text-admin-ink/62">({t.depositPercent}%)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditTerm(t)}
                        className="text-xs text-admin-ink/72 hover:text-admin-ink hover:underline shrink-0"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTerm(t)}
                        disabled={busy}
                        className="text-xs text-red-600 hover:underline shrink-0 disabled:text-admin-ink/35"
                      >
                        {busy ? "…" : "Delete"}
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setCustomPercentMode(true);
                    setPaymentTermsOpen(false);
                  }}
                  className="w-full text-left text-sm text-admin-ink/94 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5"
                >
                  Custom % (this quote only)
                </button>

                <div className="mt-1 pt-1 border-t border-admin-ink/10">
                  {!creatingTerm ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCreatingTerm(true);
                        setEditingTermId(null);
                        setTermError(null);
                      }}
                      className="w-full text-left text-sm font-medium text-admin-accent px-2 py-1.5 rounded-xl hover:bg-admin-ink/5"
                    >
                      + Add custom payment term
                    </button>
                  ) : (
                    <div className="px-2 py-1.5 flex flex-col gap-1.5">
                      <input
                        value={newTermDraft.label}
                        onChange={(e) => setNewTermDraft((d) => ({ ...d, label: e.target.value }))}
                        placeholder="e.g. 25% deposit, balance on delivery"
                        className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                        autoFocus
                      />
                      <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                        Deposit
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={newTermDraft.depositPercent}
                          onChange={(e) =>
                            setNewTermDraft((d) => ({
                              ...d,
                              depositPercent: Math.min(100, Math.max(1, Number(e.target.value) || 0)),
                            }))
                          }
                          className="w-16 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                        />
                        %
                      </label>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={handleCreateTerm}
                          disabled={termBusyId === "__new__"}
                          className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                        >
                          {termBusyId === "__new__" ? "Adding…" : "Add & select"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingTerm(false);
                            setNewTermDraft({ label: "", depositPercent: 100 });
                            setTermError(null);
                          }}
                          className="text-xs text-admin-ink/80 hover:underline"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {termError && <p className="px-2 py-1.5 text-xs text-red-500">{termError}</p>}
              </div>
            )}
          </div>

          {customPercentMode && (
            <label className="mt-2 flex items-center gap-1.5 text-xs text-admin-ink/80">
              Deposit
              <input
                type="number"
                min={1}
                max={99}
                value={depositPercent}
                onChange={(e) => setDepositPercent(Math.min(99, Math.max(1, Number(e.target.value) || 0)))}
                className="w-16 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
              />
              %
            </label>
          )}

          {depositPercent < 100 && (
            <p className="mt-1.5 text-xs text-admin-ink/62">
              {depositPercent}% deposit due now, {100 - depositPercent}% balance due at pickup
            </p>
          )}
        </div>

        <div className="mt-3">
          <p className="text-xs text-admin-ink/80 mb-1">Tax</p>
          <div className="relative inline-block" ref={taxDropdownRef}>
            <button
              type="button"
              onClick={() => setTaxDropdownOpen((o) => !o)}
              className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
            >
              {customTaxMode
                ? `Custom — ${taxRatePercent}% tax`
                : (taxRates.find((t) => t.ratePercent === taxRatePercent)?.label ??
                  (taxRatePercent === 0 ? "No tax" : `${taxRatePercent}% tax`))}
              <span className="text-admin-ink/62">{taxDropdownOpen ? "▲" : "▼"}</span>
            </button>

            {taxDropdownOpen && (
              <div className="absolute z-40 mt-1 w-80 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-2 max-h-96 overflow-y-auto">
                {taxRates.map((t) => {
                  const isEditing = editingTaxId === t.id;
                  const busy = taxBusyId === t.id;
                  if (isEditing) {
                    return (
                      <div key={t.id} className="px-2 py-2 border-b border-admin-ink/5 last:border-b-0">
                        <div className="flex flex-col gap-1.5">
                          <input
                            value={taxEditDraft.label}
                            onChange={(e) => setTaxEditDraft((d) => ({ ...d, label: e.target.value }))}
                            className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                            placeholder="Label"
                          />
                          <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                            Rate
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.01"
                              value={taxEditDraft.ratePercent}
                              onChange={(e) =>
                                setTaxEditDraft((d) => ({
                                  ...d,
                                  ratePercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                                }))
                              }
                              className="w-20 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                            />
                            %
                          </label>
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => saveTaxRateEdit(t.id)}
                              disabled={busy}
                              className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                            >
                              {busy ? "Saving…" : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingTaxId(null)}
                              className="text-xs text-admin-ink/80 hover:underline"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={t.id}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5 last:border-b-0"
                    >
                      <button
                        type="button"
                        onClick={() => selectTaxRate(t)}
                        className="flex-1 min-w-0 text-left text-sm text-admin-ink/94"
                      >
                        <span className="truncate">{t.label}</span>{" "}
                        <span className="text-admin-ink/62">({t.ratePercent}%)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => startEditTaxRate(t)}
                        className="text-xs text-admin-ink/72 hover:text-admin-ink hover:underline shrink-0"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteTaxRate(t)}
                        disabled={busy}
                        className="text-xs text-red-600 hover:underline shrink-0 disabled:text-admin-ink/35"
                      >
                        {busy ? "…" : "Delete"}
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() => {
                    setCustomTaxMode(true);
                    setTaxDropdownOpen(false);
                  }}
                  className="w-full text-left text-sm text-admin-ink/94 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5"
                >
                  Custom % (this quote only)
                </button>

                <div className="mt-1 pt-1 border-t border-admin-ink/10">
                  {!creatingTaxRate ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCreatingTaxRate(true);
                        setEditingTaxId(null);
                        setTaxError(null);
                      }}
                      className="w-full text-left text-sm font-medium text-admin-accent px-2 py-1.5 rounded-xl hover:bg-admin-ink/5"
                    >
                      + Add custom tax rate
                    </button>
                  ) : (
                    <div className="px-2 py-1.5 flex flex-col gap-1.5">
                      <input
                        value={newTaxRateDraft.label}
                        onChange={(e) => setNewTaxRateDraft((d) => ({ ...d, label: e.target.value }))}
                        placeholder="e.g. 8.25% sales tax"
                        className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                        autoFocus
                      />
                      <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                        Rate
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.01"
                          value={newTaxRateDraft.ratePercent}
                          onChange={(e) =>
                            setNewTaxRateDraft((d) => ({
                              ...d,
                              ratePercent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                            }))
                          }
                          className="w-20 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                        />
                        %
                      </label>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={handleCreateTaxRate}
                          disabled={taxBusyId === "__new__"}
                          className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                        >
                          {taxBusyId === "__new__" ? "Adding…" : "Add & select"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCreatingTaxRate(false);
                            setNewTaxRateDraft({ label: "", ratePercent: 0 });
                            setTaxError(null);
                          }}
                          className="text-xs text-admin-ink/80 hover:underline"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {taxError && <p className="px-2 py-1.5 text-xs text-red-500">{taxError}</p>}
              </div>
            )}
          </div>

          {customTaxMode && (
            <label className="mt-2 flex items-center gap-1.5 text-xs text-admin-ink/80">
              Rate
              <input
                type="number"
                min={0}
                max={100}
                step="0.01"
                value={taxRatePercent}
                onChange={(e) => setTaxRatePercent(Math.min(100, Math.max(0, Number(e.target.value) || 0)))}
                className="w-20 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
              />
              %
            </label>
          )}
        </div>

        <label className="mt-3 flex items-center gap-2 text-sm text-admin-ink">
          <input
            type="checkbox"
            checked={militaryDiscount}
            onChange={(e) => setMilitaryDiscount(e.target.checked)}
          />
          Military discount ({MILITARY_DISCOUNT_PERCENT}% off, before tax)
        </label>
      </section>
      )}

      {mode === "full" && !activeRecord && (
        <div className="flex flex-col items-start gap-2">
          <button
            onClick={() => saveQuote()}
            disabled={saving}
            className="text-sm font-semibold px-6 py-2.5 rounded-xl bg-green-600 text-admin-ink hover:bg-green-700 disabled:opacity-40"
          >
            {saving ? "Saving…" : "Save & add line item"}
          </button>
          <p className="text-xs text-admin-ink/62">
            Saves the customer details, payment terms, and tax above, assigns this quote a quote
            number, and unlocks the Items section below so you can add garments and charges.
          </p>
          {quoteError && <p className="text-xs text-red-600">{quoteError}</p>}
        </div>
      )}

      {/* Items — everything that adds to the quote total, grouped into its
          own clearly separate sections: Setup charges, Other charges (ad-hoc
          one-off fees), and Garments. Each stays its own card below, same as
          before — this just gives them a shared heading, matching the
          "Quote details" section above it. Hidden until the quote has been
          saved at least once in "full" mode (see the "Save & add line
          item" button above) so a brand-new quote always has an explicit
          save step — mirroring the reference quoting tool's two-phase flow. */}
      {(mode === "quick" || activeRecord) && (
      <div>
        <h2 className="text-lg font-bold text-admin-ink mb-1">Items</h2>
        <p className="text-sm text-admin-ink/72 mb-4">
          Everything that adds to this quote&apos;s total — garments, setup charges, and any other
          one-off charges. Starts blank; use &quot;+ Add item&quot; below to add a garment, a setup
          charge, or another one-off charge, and it shows up here right away.
        </p>

        <div className="space-y-6">

        {/* Unified running list of every item on this quote so far — garment
            lines, selected setup charges, and ad-hoc other charges together,
            in the order they were added, each removable right from this
            list. Blank by design until something's added (no empty
            "Setup charges" / "Garments" cards sitting around with nothing
            in them), matching the reference quoting tool's single central
            Items list. */}
        <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
          <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
            <h3 className="text-sm font-semibold text-admin-ink">
              Items ({lineGroups.length + selectedSetupChargeIds.length + miscFees.length})
            </h3>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setShowMarkup((v) => !v)}
                title={
                  showMarkup
                    ? "Hide item cost and item markup — show only the item price"
                    : "Show item cost and item markup"
                }
                className="text-xs px-2 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
              >
                {showMarkup ? "Item Markup" : "IM%"}
              </button>
            <div className="relative" ref={addItemMenuRef}>
              <button
                type="button"
                onClick={() => setAddItemMenuOpen((o) => !o)}
                className="flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink font-semibold hover:bg-admin-accent/90"
              >
                + Add item <span className="text-admin-accent-ink/60">{addItemMenuOpen ? "▲" : "▼"}</span>
              </button>
              {addItemMenuOpen && (
                <div className="absolute right-0 z-40 mt-1 w-48 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-1.5">
                  {(
                    [
                      ["garment", "Garment"],
                      ["setup", "Setup charge"],
                      ["misc", "Other charge"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setAddStyleTarget(null);
                        setAddItemMode(key);
                        setAddItemMenuOpen(false);
                      }}
                      className="w-full text-left text-sm text-admin-ink/94 px-2.5 py-1.5 rounded-xl hover:bg-admin-ink/5"
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            </div>
          </div>

          {lines.length === 0 && selectedSetupChargeIds.length === 0 && miscFees.length === 0 ? (
            <p className="text-sm text-admin-ink/62">
              No items yet — tap &quot;+ Add item&quot; above to add a garment or a charge.
            </p>
          ) : (
            <div className="space-y-2">
              {lineGroups.map((group, gi) => {
                const groupDeco = decorations.find((d) => d.id === group.decorationId);
                const groupCol = groupDeco?.priceColumns?.find((c) => c.id === group.priceColumnId);
                const groupQty = group.idxs.reduce(
                  (sum, i) => sum + (lines[i].optional ? 0 : lines[i].sizes.reduce((a, b) => a + b.quantity, 0)),
                  0
                );
                const groupTotal = group.idxs.reduce(
                  (sum, i) => sum + (lines[i].optional ? 0 : (quote?.lines[i]?.subtotal ?? 0)),
                  0
                );
                return (
                  // One box per decoration (like ShopVox line items), shaded
                  // alternately so neighbouring line items read apart.
                  <div
                    key={group.key}
                    className={`rounded-xl border border-admin-ink/12 p-3 ${gi % 2 ? "bg-[#e9edf4]" : "bg-[#f5f7fa]"}`}
                  >
                    <div className="flex items-center justify-between gap-3 mb-2.5">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="shrink-0 w-7 h-7 rounded-full bg-admin-accent text-admin-accent-ink text-sm font-bold flex items-center justify-center">
                          {gi + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="font-semibold text-admin-ink truncate">
                            {groupDeco ? groupDeco.label : "No decoration — garment only"}
                            {groupCol ? ` (${groupCol.label})` : ""}
                          </div>
                          <div className="text-xs text-admin-ink/60">
                            {group.idxs.length} style{group.idxs.length === 1 ? "" : "s"} · {groupQty} pc{groupQty === 1 ? "" : "s"}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => copyLineItem(group.idxs)}
                          title="Copy this whole line item into a new, separate line item — the two are priced on their own quantities"
                          className="text-xs px-2.5 py-1 rounded-lg border border-admin-ink/25 bg-admin-card text-admin-ink/88 hover:bg-admin-ink/5"
                        >
                          Copy line item
                        </button>
                        <div className="text-right">
                          <div className="text-[11px] uppercase tracking-wide text-admin-ink/50">Line total</div>
                          <div className="font-semibold text-admin-ink">{formatUSD(groupTotal)}</div>
                        </div>
                      </div>
                    </div>
                    <div className="space-y-2">
              {group.idxs.map((idx) => {
                const line = lines[idx];
                const decoration = decorations.find((d) => d.id === line.decorationId);
                const column = decoration?.priceColumns?.find((c) => c.id === line.priceColumnId);
                const totalQty = line.sizes.reduce((sum, s) => sum + s.quantity, 0);
                // Every item on this quote — garment, setup charge, or other
                // charge alike — is numbered as one continuous "Item N" list
                // in the order it's rendered here, regardless of which kind
                // it is (lines first, then setup charges, then other
                // charges — the same order Items (N)'s count above adds
                // them up in). See the matching offsets on
                // selectedSetupChargeIds/miscFees below.
                const isEditing = editingLineKey === line.key;
                // The priced version of this exact line, from the live
                // (debounced) recompute below — same index as `lines` since
                // buildQuoteInput() maps lines 1:1 in order. Lets this card
                // show a real size/qty/price grid (merging what used to be
                // a separate "Preview" section into the Items list itself,
                // matching the reference quoting tool's per-item layout)
                // instead of just a plain qty summary; falls back to that
                // summary for the brief window before the first compute
                // finishes, or if pricing failed.
                const computedLine = quote?.lines[idx];
                return (
                  <div
                    key={line.key}
                    className="border border-admin-ink/12 rounded-lg px-3 py-3 bg-admin-card shadow-sm"
                  >
                    <div className="flex items-start gap-3">
                      {line.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={productPreviewImageUrl(line.imageUrl, line.imageFallbackUrl)}
                          alt=""
                          className="shrink-0 w-14 h-14 rounded-lg object-contain bg-admin-ink/5 border border-admin-ink/10"
                        />
                      ) : (
                        <div className="shrink-0 w-14 h-14 rounded-lg bg-admin-ink/5 border border-admin-ink/10" />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-3">
                          <div className="text-sm text-admin-ink">
                            {line.customerSupplied && line.itemType !== "hat" && line.manualSource !== "custom" ? (
                              <>
                                <span className="font-medium">Customer-supplied item</span>{" "}
                                <span className="text-admin-ink/62 whitespace-pre-line">({line.itemDescription})</span>
                              </>
                            ) : (
                              <>
                                <span className="font-medium">
                                  {[line.brandName, line.productName].filter(Boolean).join(" ")}
                                </span>
                                {(line.styleNumber || line.colorName) && (
                                  <span className="text-admin-ink/62">
                                    {" "}
                                    ({[line.styleNumber, line.colorName].filter(Boolean).join(" — ")})
                                  </span>
                                )}
                              </>
                            )}
                            {(() => {
                              const linked = mockupsForLine(line.lineId || line.key);
                              return linked.length > 0 ? (
                                <div className="mt-1 flex items-center flex-wrap gap-1.5">
                                  {linked.map((m) => (
                                    // eslint-disable-next-line @next/next/no-img-element
                                    <img
                                      key={m.id}
                                      src={itemPhotoUrl(m.blobUrl)}
                                      alt={`Mock-up${m.location ? ` — ${m.location}` : ""}`}
                                      title={`Mock-up${m.location ? ` — ${m.location}` : ""}${m.showOnQuote === false ? " (internal only)" : ""}`}
                                      className="w-11 h-11 rounded-md object-contain bg-white border border-admin-ink/15"
                                    />
                                  ))}
                                  <span className="text-[11px] text-admin-ink/62">
                                    Mock-up{linked.length > 1 ? "s" : ""} from job folder
                                    {(() => {
                                      const hidden = linked.filter((m) => m.showOnQuote === false).length;
                                      return hidden === linked.length
                                        ? " · internal only"
                                        : hidden > 0
                                          ? ` · ${linked.length - hidden} shown on PDF, ${hidden} internal only`
                                          : " · shown on PDF";
                                    })()}
                                  </span>
                                </div>
                              ) : null;
                            })()}
                            {decoration && (
                              <div className="text-xs text-admin-ink/80 mt-0.5 flex items-center flex-wrap gap-x-2 gap-y-1">
                                <span>
                                  {decoration.label}
                                  {column ? ` (${column.label})` : ""}
                                </span>
                                <span className="inline-flex items-center gap-1 text-admin-ink/62">
                                  <span>Deco/unit $</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={
                                      line.decorationUnitPriceOverride ??
                                      computedLine?.sizes[0]?.decorationUnitPrice ??
                                      ""
                                    }
                                    onChange={(e) =>
                                      updateDecorationOverride(
                                        line.key,
                                        e.target.value === "" ? undefined : Math.max(0, Number(e.target.value) || 0)
                                      )
                                    }
                                    title="Override this line's decoration price per unit — applies to every size row below"
                                    className={`w-16 border rounded px-1 py-0.5 text-xs ${
                                      line.decorationUnitPriceOverride !== undefined
                                        ? "border-amber-400 bg-amber-50 text-amber-900"
                                        : "border-admin-ink/20 bg-transparent text-admin-ink"
                                    }`}
                                  />
                                  {line.decorationUnitPriceOverride !== undefined && (
                                    <button
                                      type="button"
                                      onClick={() => updateDecorationOverride(line.key, undefined)}
                                      title="Revert to auto pricing (the computed decoration price)"
                                      className="text-admin-ink/50 hover:text-admin-ink"
                                    >
                                      ↺
                                    </button>
                                  )}
                                </span>
                              </div>
                            )}
                            {line.decorationId && (
                              <input
                                type="text"
                                value={line.personalization ?? ""}
                                onChange={(e) => updatePersonalization(line.key, e.target.value)}
                                placeholder="Personalization (optional) — e.g. names on side"
                                title="Printed under this item on the quote. Put any extra charge in Deco/unit — it isn't shown separately."
                                className="mt-1 w-full max-w-md border border-admin-ink/15 rounded px-2 py-1 text-xs bg-transparent text-admin-ink placeholder:text-admin-ink/40"
                              />
                            )}
                          </div>
                          <div className="flex items-center gap-3 shrink-0">
                            {computedLine && (
                              <span
                                className={`text-sm font-semibold whitespace-nowrap ${
                                  line.optional ? "text-admin-ink/50 line-through decoration-admin-ink/30" : "text-admin-ink"
                                }`}
                                title={line.optional ? "Option — not included in the total" : undefined}
                              >
                                ${computedLine.subtotal.toFixed(2)}
                              </span>
                            )}
                            <div className="flex flex-col items-end gap-1">
                              <button
                                onClick={() => (isEditing ? cancelEditLine() : startEditLine(line))}
                                className="text-xs text-admin-ink/88 hover:underline"
                              >
                                {isEditing ? "Cancel" : "Edit"}
                              </button>
                              <button
                                onClick={() => duplicateLine(line.key)}
                                title="Add a copy of this garment line — handy for adding the same item in a different color"
                                className="text-xs text-admin-ink/88 hover:underline"
                              >
                                Copy Style
                              </button>
                              <label
                                className="flex items-center gap-1 text-xs text-admin-ink/88 cursor-pointer"
                                title="Show this line as an option for comparison — priced, but not added to the total"
                              >
                                <input
                                  type="checkbox"
                                  checked={!!line.optional}
                                  onChange={(e) =>
                                    setLines((prev) =>
                                      prev.map((l) => (l.key === line.key ? { ...l, optional: e.target.checked || undefined } : l))
                                    )
                                  }
                                />
                                Option only
                              </label>
                              <label
                                className="flex items-center gap-1 text-xs text-admin-ink/88"
                                title="Put this garment in its own numbered line item (own box and own quantity pricing), even if another line has the same decoration"
                              >
                                Line item
                                <select
                                  value={line.lineItem ?? 0}
                                  onChange={(e) => {
                                    const v = Number(e.target.value) || undefined;
                                    setLines((prev) => prev.map((l) => (l.key === line.key ? { ...l, lineItem: v } : l)));
                                    setQuote(null);
                                  }}
                                  className="border border-admin-ink/20 rounded-lg px-1 py-0.5 text-xs bg-admin-card"
                                >
                                  <option value={0}>With decoration</option>
                                  {Array.from({ length: Math.max(4, ...lines.map((l) => l.lineItem ?? 0)) }, (_, k) => k + 1).map((n) => (
                                    <option key={n} value={n}>
                                      Separate {String.fromCharCode(64 + n)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <button
                                onClick={() => removeLine(line.key)}
                                className="text-xs text-red-600 hover:underline"
                              >
                                Delete Style
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* SanMar cost fell back to catalog list price
                            (live account pricing failed or didn't match) —
                            the customer price would be built on a cost the
                            shop doesn't actually pay. */}
                        {(() => {
                          const listSizes = (computedLine?.sizes ?? []).filter(
                            (s) =>
                              s.costSource === "catalog" &&
                              line.sizes.find((rs) => rs.size === s.size)?.garmentCostOverride === undefined,
                          );
                          if (!listSizes.length) return null;
                          return (
                            <div
                              role="alert"
                              className="mt-2 flex items-start gap-2 rounded-lg border border-red-500 bg-red-50 px-3 py-2 text-xs text-red-900"
                            >
                              <svg aria-hidden="true" viewBox="0 0 24 24" className="mt-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
                                <path d="M12 9v4" />
                                <path d="M12 17h.01" />
                              </svg>
                              <p className="m-0">
                                <span className="font-semibold">No live SanMar price — this quote can&apos;t go out yet.</span>{" "}
                                Couldn&apos;t get your account price for{" "}
                                {listSizes.length === computedLine!.sizes.length
                                  ? "this item"
                                  : `size${listSizes.length > 1 ? "s" : ""} ${listSizes.map((s) => s.size).join(", ")}`}
                                ; the cost shown is SanMar&apos;s catalog list price, which is never used for quotes.
                                Check the price in your SanMar account and enter it in the Cost column, or re-save the
                                quote to retry the live price. Sending, the customer PDF, invoicing and the pay page stay
                                blocked until then.
                              </p>
                            </div>
                          );
                        })()}

                        {/* SanMar didn't answer just now, so this line is
                            priced from the account price saved the last time
                            it did (still the shop's real cost, not list). */}
                        {(() => {
                          const saved = (computedLine?.sizes ?? []).filter((s) => s.costSource === "saved");
                          if (!saved.length) return null;
                          const when = saved
                            .map((s) => s.costSavedAt)
                            .filter((d): d is string => Boolean(d))
                            .sort()[0];
                          return (
                            <p className="mt-2 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                              <span className="font-semibold">Saved SanMar account price.</span> SanMar didn&apos;t answer
                              just now, so this uses your account price saved{" "}
                              {when ? new Date(when).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "recently"}.
                              Re-save the quote later to recheck it live.
                            </p>
                          );
                        })()}

                        {/* Per-size price grid — the merged-in "Preview"
                            table for this one line. */}
                        <div className="mt-2 overflow-x-auto">
                          {computedLine ? (
                            <table className="text-xs border-collapse w-full">
                              <thead>
                                <tr className="text-admin-ink/72">
                                  <th className="text-left pr-3 pb-1 font-medium">Size</th>
                                  <th className="text-left pr-3 pb-1 font-medium">Qty</th>
                                  {showMarkup && (
                                    <>
                                      <th className="text-left pr-3 pb-1 font-medium">Cost</th>
                                      <th className="text-left pr-3 pb-1 font-medium">Markup</th>
                                    </>
                                  )}
                                  <th className="text-left pr-3 pb-1 font-medium">Garment</th>
                                  <th className="text-left pr-3 pb-1 font-medium">Decoration</th>
                                  <th className="text-left pr-3 pb-1 font-medium">Disc %</th>
                                  <th className="text-left pr-3 pb-1 font-medium">Unit</th>
                                  <th className="text-right pb-1 font-medium">Total</th>
                                </tr>
                              </thead>
                              <tbody>
                                {computedLine.sizes.map((s) => {
                                  const rawSize = line.sizes.find((rs) => rs.size === s.size);
                                  const overrideKind = rawSize?.priceOverride?.kind;
                                  return (
                                    <tr
                                      key={s.size}
                                      className={`border-t border-admin-ink/5 text-admin-ink/94 ${
                                        s.isOverridden ? "bg-amber-50/50" : ""
                                      }`}
                                    >
                                      <td className="pr-3 py-1">{s.size}</td>
                                      <td className="pr-3 py-1">{s.quantity}</td>
                                      {showMarkup && (
                                        <>
                                          <td className="pr-3 py-1">
                                            {!line.customerSupplied ? (
                                              <GarmentInput
                                                prefix="$"
                                                step="0.01"
                                                value={rawSize?.garmentCostOverride ?? s.garmentCost}
                                                active={rawSize?.garmentCostOverride !== undefined}
                                                onChange={(v) => updateSizeGarment(line.key, s.size, "cost", v)}
                                                resetTitle={`Revert to catalog cost ($${(s.catalogGarmentCost ?? s.garmentCost).toFixed(2)})`}
                                                title="Item cost — marked up by the item markup"
                                              />
                                            ) : line.manualSource === "custom" ? (
                                              <GarmentInput
                                                prefix="$"
                                                step="0.01"
                                                value={rawSize?.garmentCost ?? s.garmentCost ?? 0}
                                                active={false}
                                                onChange={(v) => updateCustomSize(line.key, s.size, "cost", v)}
                                                title="Item cost"
                                              />
                                            ) : (
                                              `$${(s.garmentCost ?? s.garmentUnitPrice).toFixed(2)}`
                                            )}
                                          </td>
                                          <td className="pr-3 py-1">
                                            {!line.customerSupplied ? (
                                              <GarmentInput
                                                suffix="%"
                                                step="1"
                                                value={
                                                  rawSize?.garmentMarkupPercentOverride ??
                                                  Math.round((s.garmentMarkupPercent ?? 0) * 10) / 10
                                                }
                                                active={rawSize?.garmentMarkupPercentOverride !== undefined}
                                                onChange={(v) => updateSizeGarment(line.key, s.size, "markup", v)}
                                                resetTitle="Revert to the markup table"
                                                title={`Item markup % (+$${(s.garmentMarkupAmount ?? 0).toFixed(2)})`}
                                              />
                                            ) : line.manualSource === "custom" ? (
                                              <GarmentInput
                                                suffix="%"
                                                step="1"
                                                value={Math.round((rawSize?.garmentMarkupPercent ?? s.garmentMarkupPercent ?? 0) * 10) / 10}
                                                active={false}
                                                onChange={(v) => updateCustomSize(line.key, s.size, "markup", v)}
                                                title={`Item markup % (+$${(s.garmentMarkupAmount ?? 0).toFixed(2)})`}
                                              />
                                            ) : (s.garmentMarkupAmount ?? 0) > 0 ? (
                                              `+$${(s.garmentMarkupAmount ?? 0).toFixed(2)}`
                                            ) : (
                                              "—"
                                            )}
                                          </td>
                                        </>
                                      )}
                                      <td className="pr-3 py-1">
                                        {!line.customerSupplied ? (
                                          <GarmentInput
                                            prefix="$"
                                            step="0.01"
                                            value={rawSize?.garmentPriceOverride ?? s.garmentUnitPrice}
                                            active={rawSize?.garmentPriceOverride !== undefined}
                                            onChange={(v) => updateSizeGarment(line.key, s.size, "price", v)}
                                            resetTitle={`Revert to cost × markup`}
                                            title="Item price — overrides cost and markup when set"
                                          />
                                        ) : line.manualSource === "custom" ? (
                                          <GarmentInput
                                            prefix="$"
                                            step="0.01"
                                            value={Math.round(s.garmentUnitPrice * 100) / 100}
                                            active={false}
                                            onChange={(v) => updateCustomSize(line.key, s.size, "price", v)}
                                            title="Item price — sets the markup from the cost"
                                          />
                                        ) : (
                                          `$${s.garmentUnitPrice.toFixed(2)}`
                                        )}
                                      </td>
                                      <td className="pr-3 py-1">
                                        {line.decorationId ? (
                                          <GarmentInput
                                            prefix="$"
                                            step="0.01"
                                            value={line.decorationUnitPriceOverride ?? s.decorationUnitPrice}
                                            active={line.decorationUnitPriceOverride !== undefined}
                                            onChange={(v) => updateDecorationOverride(line.key, v)}
                                            resetTitle="Revert to the decoration price table"
                                            title="Decoration price per unit — applies to every size in this line"
                                          />
                                        ) : s.decorationUnitPrice > 0 ? (
                                          `+$${s.decorationUnitPrice.toFixed(2)}`
                                        ) : (
                                          "—"
                                        )}
                                      </td>
                                      <td className="pr-3 py-1">
                                        <span className="inline-flex items-center gap-0.5">
                                          <input
                                            type="number"
                                            step="0.1"
                                            min="0"
                                            max="100"
                                            placeholder="0"
                                            value={overrideKind === "discountPercent" ? s.effectiveDiscountPercent ?? "" : ""}
                                            onChange={(e) =>
                                              updateSizeOverride(
                                                line.key,
                                                s.size,
                                                e.target.value === ""
                                                  ? undefined
                                                  : { kind: "discountPercent", value: Math.max(0, Number(e.target.value) || 0) }
                                              )
                                            }
                                            title="Discount % off the computed price — editing this, the unit price, or the total overrides whichever was set before"
                                            className={`w-12 border rounded px-1 py-0.5 ${
                                              overrideKind === "discountPercent"
                                                ? "border-amber-400 bg-amber-50 text-amber-900"
                                                : "border-admin-ink/20 bg-transparent"
                                            }`}
                                          />
                                          {overrideKind === "discountPercent" && (
                                            <button
                                              type="button"
                                              onClick={() => updateSizeOverride(line.key, s.size, undefined)}
                                              title={`Revert to auto pricing ($${s.computedUnitPrice.toFixed(2)}/unit)`}
                                              className="text-admin-ink/50 hover:text-admin-ink shrink-0"
                                            >
                                              ↺
                                            </button>
                                          )}
                                        </span>
                                      </td>
                                      <td className="pr-3 py-1">
                                        <span className="inline-flex items-center gap-0.5">
                                          $
                                          <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            value={overrideKind === "unitPrice" ? rawSize!.priceOverride!.value : s.unitPrice}
                                            onChange={(e) =>
                                              updateSizeOverride(line.key, s.size, {
                                                kind: "unitPrice",
                                                value: Math.max(0, Number(e.target.value) || 0),
                                              })
                                            }
                                            title="Override this row's unit price directly — recalculates the total"
                                            className={`w-16 border rounded px-1 py-0.5 ${
                                              overrideKind === "unitPrice"
                                                ? "border-amber-400 bg-amber-50 text-amber-900"
                                                : "border-admin-ink/20 bg-transparent"
                                            }`}
                                          />
                                          {overrideKind === "unitPrice" && (
                                            <button
                                              type="button"
                                              onClick={() => updateSizeOverride(line.key, s.size, undefined)}
                                              title={`Revert to auto pricing ($${s.computedUnitPrice.toFixed(2)}/unit)`}
                                              className="text-admin-ink/50 hover:text-admin-ink shrink-0"
                                            >
                                              ↺
                                            </button>
                                          )}
                                        </span>
                                      </td>
                                      <td className="py-1 text-right">
                                        <span className="inline-flex items-center gap-0.5 justify-end">
                                          $
                                          <input
                                            type="number"
                                            step="0.01"
                                            min="0"
                                            value={overrideKind === "total" ? rawSize!.priceOverride!.value : s.lineTotal}
                                            onChange={(e) =>
                                              updateSizeOverride(line.key, s.size, {
                                                kind: "total",
                                                value: Math.max(0, Number(e.target.value) || 0),
                                              })
                                            }
                                            title="Override this row's total directly — recalculates the unit price"
                                            className={`w-16 border rounded px-1 py-0.5 text-right ${
                                              overrideKind === "total"
                                                ? "border-amber-400 bg-amber-50 text-amber-900"
                                                : "border-admin-ink/20 bg-transparent"
                                            }`}
                                          />
                                          {overrideKind === "total" && (
                                            <button
                                              type="button"
                                              onClick={() => updateSizeOverride(line.key, s.size, undefined)}
                                              title={`Revert to auto pricing ($${s.computedUnitPrice.toFixed(2)}/unit)`}
                                              className="text-admin-ink/50 hover:text-admin-ink shrink-0"
                                            >
                                              ↺
                                            </button>
                                          )}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          ) : (
                            <div className="text-xs text-admin-ink/80">
                              {line.sizes.map((s) => `${s.size}×${s.quantity}`).join(", ")} · {totalQty} total
                              <span className="text-admin-ink/50"> (pricing…)</span>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="mt-3 pt-3 border-t border-admin-ink/10">
                        {!line.customerSupplied && (
                          <label className="block text-xs text-admin-ink/80 max-w-xs">
                            Color
                            {editColorsLoading ? (
                              <p className="mt-1 text-xs text-admin-ink/62">Loading colors…</p>
                            ) : editColors && editColors.length > 0 ? (
                              <select
                                value={editDraftColorName}
                                onChange={(e) => editDraftChangeColor(e.target.value)}
                                className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                              >
                                {[...editColors]
                                  .sort((a, b) => a.colorName.localeCompare(b.colorName))
                                  .map((c) => (
                                    <option key={c.colorName} value={c.colorName}>
                                      {c.colorName}
                                    </option>
                                  ))}
                              </select>
                            ) : (
                              <p className="mt-1 text-xs text-admin-ink/62">
                                {editDraftColorName || "—"} (color list unavailable — quantities below can still be
                                edited)
                              </p>
                            )}
                          </label>
                        )}

                        {line.customerSupplied && (line.itemType === "hat" || line.manualSource === "custom") && (
                          <div className="flex flex-wrap gap-2">
                            <label className="block text-xs text-admin-ink/80">
                              Brand
                              <input
                                value={editDraftBrand}
                                onChange={(e) => setEditDraftBrand(e.target.value)}
                                className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                              />
                            </label>
                            <label className="block text-xs text-admin-ink/80">
                              Style number
                              <input
                                value={editDraftStyleText}
                                onChange={(e) => setEditDraftStyleText(e.target.value)}
                                className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                              />
                            </label>
                            <label className="block text-xs text-admin-ink/80">
                              Color
                              <input
                                value={editDraftColorText}
                                onChange={(e) => setEditDraftColorText(e.target.value)}
                                className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                              />
                            </label>
                          </div>
                        )}

                        <div className="mt-3">
                          <span className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide">
                            {line.customerSupplied
                              ? line.manualSource === "custom"
                                ? "Items, cost & pricing"
                                : "Sizes & quantities"
                              : "Quantities"}
                          </span>
                          {line.customerSupplied ? (
                            <CsPricedSizeRows
                              rows={editDraftSizes.map((s) => ({
                                size: s.size,
                                quantity: s.quantity,
                                cost: s.garmentCost ?? 0,
                                markupPercent: s.garmentMarkupPercent ?? 0,
                              }))}
                              onChange={(next) =>
                                setEditDraftSizes(
                                  next.map((r) => ({
                                    size: r.size,
                                    quantity: r.quantity,
                                    garmentCost: r.cost,
                                    garmentMarkupPercent: r.markupPercent,
                                  }))
                                )
                              }
                              showPricing={line.manualSource === "custom"}
                              markupBreakpoints={garmentMarkupBreakpoints}
                              defaultManualMarkup
                              itemPlaceholder={
                                line.manualSource === "custom" ? "Item (e.g. S, Tumbler, Keychain)" : undefined
                              }
                              addRowLabel={line.manualSource === "custom" ? "+ Add item row" : undefined}
                            />
                          ) : (
                            <div className="mt-1.5 space-y-1.5">
                              {editDraftSizes.map((s, i) => (
                                <div key={i} className="flex items-center gap-2">
                                  {line.customerSupplied ? (
                                    <input
                                      value={s.size}
                                      onChange={(e) => editDraftUpdateCustomSizeRow(i, { size: e.target.value })}
                                      placeholder="Size / label"
                                      className="w-32 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                                    />
                                  ) : (
                                    <span className="w-20 text-sm text-admin-ink/88">{s.size}</span>
                                  )}
                                  <input
                                    type="number"
                                    min={0}
                                    value={s.quantity}
                                    onChange={(e) =>
                                      line.customerSupplied
                                        ? editDraftUpdateCustomSizeRow(i, {
                                            quantity: Math.max(0, Number(e.target.value) || 0),
                                          })
                                        : editDraftSetQty(s.size, Math.max(0, Number(e.target.value) || 0))
                                    }
                                    className="w-20 border border-admin-ink/20 rounded-xl px-2 py-1 text-center text-sm"
                                  />
                                  {line.customerSupplied && (
                                    <button
                                      onClick={() => editDraftRemoveCustomSizeRow(i)}
                                      className="text-xs text-red-600 hover:underline"
                                    >
                                      ✕
                                    </button>
                                  )}
                                </div>
                              ))}
                              {line.customerSupplied && (
                                <button
                                  onClick={editDraftAddCustomSizeRow}
                                  className="text-xs text-admin-ink/80 hover:underline"
                                >
                                  + Add size row
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {editColorsError && <p className="mt-2 text-xs text-red-600">{editColorsError}</p>}

                        <div className="mt-3 flex gap-2">
                          <button
                            onClick={saveEditLine}
                            className="text-sm px-3 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink font-semibold hover:bg-admin-accent/90"
                          >
                            Save
                          </button>
                          <button
                            onClick={cancelEditLine}
                            className="text-sm px-3 py-1.5 rounded-xl border border-admin-ink/20 text-admin-ink/88 hover:bg-admin-ink/5"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
                    </div>
                    <div className="mt-2.5 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => startAddStyle(group, gi + 1)}
                        title="Add another garment style to this line item — it shares this line item's decoration and quantity price break"
                        className="text-xs px-2.5 py-1 rounded-lg border border-admin-accent/40 bg-admin-card text-admin-accent font-semibold hover:bg-admin-accent/5"
                      >
                        + Add Style
                      </button>
                      <span className="text-[11px] text-admin-ink/50">
                        Copy Style on a garment duplicates it here (e.g. same garment, new color).
                      </span>
                    </div>
                  </div>
                );
              })}

              {selectedSetupChargeIds.map((id, idx) => {
                const c = setupCharges.find((sc) => sc.id === id);
                if (!c) return null;
                // Continues the numbering from the garment lines above —
                // see that map's itemNumber comment.
                const itemNumber = lineGroups.length + idx + 1;
                return (
                  <div
                    key={id}
                    className="flex items-center gap-3 border border-admin-ink/15 rounded-xl px-3 py-2.5 bg-admin-ink/[0.015]"
                  >
                    <div className="shrink-0 w-6 h-6 rounded-full bg-admin-ink/10 text-admin-ink/80 text-xs font-semibold flex items-center justify-center">
                      {itemNumber}
                    </div>
                    <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                      <div className="text-sm text-admin-ink">
                        <span className="font-medium">{c.label}</span>{" "}
                        <span className="text-admin-ink/62">({formatUSD(c.price)}) · Setup charge</span>
                      </div>
                      <button
                        onClick={() => toggleSetupCharge(id, false)}
                        className="text-xs text-red-600 hover:underline shrink-0"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })}

              {miscFees.map((f, idx) => {
                // Continues the numbering from the lines + setup charges
                // above — see the garment map's itemNumber comment.
                const itemNumber = lineGroups.length + selectedSetupChargeIds.length + idx + 1;
                return (
                <div
                  key={f.id}
                  className="flex flex-wrap items-center gap-x-3 border border-admin-ink/15 rounded-xl px-3 py-2.5 bg-admin-ink/[0.015]"
                >
                  <div className="shrink-0 w-6 h-6 rounded-full bg-admin-ink/10 text-admin-ink/80 text-xs font-semibold flex items-center justify-center">
                    {itemNumber}
                  </div>
                  <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
                    <div className="text-sm text-admin-ink">
                      <span className="font-medium">{f.label}</span>{" "}
                      <span className="text-admin-ink/62">
                        (
                        {f.quantity > 1
                          ? `${f.quantity} × ${formatUSD(f.amount)} = ${formatUSD(f.amount * f.quantity)}`
                          : formatUSD(f.amount)}
                        ) · Other charge
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <button
                        onClick={() =>
                          setOpenFeeDescriptions((p) => {
                            const n = new Set(p);
                            if (n.has(f.id)) n.delete(f.id);
                            else n.add(f.id);
                            return n;
                          })
                        }
                        className="text-xs text-admin-ink/88 hover:underline"
                      >
                        {openFeeDescriptions.has(f.id) ? "Done" : "Edit"}
                      </button>
                      <button
                        onClick={() => removeMiscFee(f.id)}
                        className="text-xs text-red-600 hover:underline"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                  {openFeeDescriptions.has(f.id) ? (
                    <div className="mt-2 basis-full pl-9 space-y-2">
                      <div className="flex flex-wrap items-end gap-2">
                        <label className="text-xs text-admin-ink/80">
                          Item
                          <input
                            value={f.label}
                            onChange={(e) => updateMiscFee(f.id, { label: e.target.value })}
                            className="mt-1 block w-56 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm bg-admin-card"
                          />
                        </label>
                        <label className="text-xs text-admin-ink/80">
                          Amount
                          <input
                            type="number"
                            min={0}
                            step="0.01"
                            value={Number.isFinite(f.amount) && f.amount !== 0 ? f.amount : ""}
                            onChange={(e) => updateMiscFee(f.id, { amount: Math.max(0, Number(e.target.value) || 0) })}
                            className="mt-1 block w-28 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm bg-admin-card"
                          />
                        </label>
                        <label className="text-xs text-admin-ink/80">
                          Quantity
                          <input
                            type="number"
                            min={1}
                            step="1"
                            value={f.quantity || ""}
                            onChange={(e) => updateMiscFee(f.id, { quantity: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                            className="mt-1 block w-20 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm bg-admin-card"
                          />
                        </label>
                        <label className="flex items-center gap-1.5 text-xs text-admin-ink/80 pb-2">
                          <input type="checkbox" checked={f.taxable} onChange={(e) => updateMiscFee(f.id, { taxable: e.target.checked })} />
                          Taxable
                        </label>
                      </div>
                      {(!f.label.trim() || !(f.amount > 0) || !(f.quantity > 0)) && (
                        <p className="text-xs text-red-600">Needs an item name, an amount above $0 and a quantity of 1 or more — it isn&apos;t saved until then.</p>
                      )}
                      <label className="block text-xs text-admin-ink/80">
                        Description (optional, printed under the item)
                        <textarea
                          value={f.description ?? ""}
                          onChange={(e) => updateMiscFee(f.id, { description: e.target.value })}
                          rows={Math.min(14, Math.max(4, (f.description ?? "").split("\n").length + 1))}
                          placeholder="Breakdown printed under this item on the quote/invoice"
                          className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm bg-admin-card"
                        />
                      </label>
                    </div>
                  ) : (
                    f.description && (
                      <p className="mt-1.5 basis-full pl-9 text-xs text-admin-ink/70 whitespace-pre-line">{f.description}</p>
                    )
                  )}
                </div>
                );
              })}
            </div>
          )}

        </section>

      {/* Setup charges — flat, quote-wide, independent of any decoration.
          A dropdown picker that also doubles as an inline editor for the
          shared catalog (edit label/price, delete, or add a brand-new
          custom one) — applies to every charge in the list, including the
          three seeded defaults (Digitizing, Logo vectorization, Screen
          print screen fee), not just ones added here. Only shown while
          "Setup charge" is the open "+ Add item" panel — the charges
          already picked live in the unified Items list above, not here. */}
      {addItemMode === "setup" && (
      <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
        <div className="flex items-start justify-between gap-3 mb-1">
          <h3 className="text-sm font-semibold text-admin-ink">Add a setup charge</h3>
          <button
            type="button"
            onClick={() => setAddItemMode(null)}
            className="text-xs text-admin-ink/62 hover:text-admin-ink shrink-0"
          >
            ✕ Close
          </button>
        </div>
        <p className="text-xs text-admin-ink/72 mb-3">
          One-time charges for this quote as a whole — not tied to any garment or decoration.
        </p>

        <div className="relative inline-block" ref={setupDropdownRef}>
          <button
            type="button"
            onClick={() => setSetupDropdownOpen((o) => !o)}
            className="flex items-center gap-2 text-sm px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
          >
            {selectedSetupChargeIds.length > 0
              ? `${selectedSetupChargeIds.length} setup charge${selectedSetupChargeIds.length === 1 ? "" : "s"} selected`
              : "Add setup charges"}
            <span className="text-admin-ink/62">{setupDropdownOpen ? "▲" : "▼"}</span>
          </button>

          {setupDropdownOpen && (
            <div className="absolute z-40 mt-1 w-80 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-2 max-h-96 overflow-y-auto">
              {setupCharges.length === 0 && !creatingCharge && (
                <p className="text-xs text-admin-ink/62 px-2 py-2">No setup charges configured yet.</p>
              )}
              {setupCharges.map((c) => {
                const checked = selectedSetupChargeIds.includes(c.id);
                const isEditing = editingChargeId === c.id;
                const busy = chargeBusyId === c.id;
                if (isEditing) {
                  return (
                    <div key={c.id} className="px-2 py-2 border-b border-admin-ink/5 last:border-b-0">
                      <div className="flex flex-col gap-1.5">
                        <input
                          value={chargeEditDraft.label}
                          onChange={(e) => setChargeEditDraft((d) => ({ ...d, label: e.target.value }))}
                          className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                          placeholder="Label"
                        />
                        <input
                          type="number"
                          min={0}
                          step="0.01"
                          value={chargeEditDraft.price}
                          onChange={(e) =>
                            setChargeEditDraft((d) => ({ ...d, price: Math.max(0, Number(e.target.value) || 0) }))
                          }
                          className="w-28 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                          placeholder="Price"
                        />
                        <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                          <input
                            type="checkbox"
                            checked={chargeEditDraft.taxable}
                            onChange={(e) =>
                              setChargeEditDraft((d) => ({ ...d, taxable: e.target.checked }))
                            }
                          />
                          Taxable
                        </label>
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => saveChargeEdit(c.id)}
                            disabled={busy}
                            className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                          >
                            {busy ? "Saving…" : "Save"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingChargeId(null)}
                            className="text-xs text-admin-ink/80 hover:underline"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }
                return (
                  <div
                    key={c.id}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5 last:border-b-0"
                  >
                    <label className="flex items-center gap-2 flex-1 min-w-0 text-sm text-admin-ink/94 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => toggleSetupCharge(c.id, e.target.checked)}
                      />
                      <span className="truncate">{c.label}</span>
                      <span className="text-admin-ink/62 shrink-0">({formatUSD(c.price)})</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => startEditCharge(c)}
                      className="text-xs text-admin-ink/72 hover:text-admin-ink hover:underline shrink-0"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteCharge(c)}
                      disabled={busy}
                      className="text-xs text-red-600 hover:underline shrink-0 disabled:text-admin-ink/35"
                    >
                      {busy ? "…" : "Delete"}
                    </button>
                  </div>
                );
              })}

              <div className="mt-1 pt-1 border-t border-admin-ink/10">
                {!creatingCharge ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCreatingCharge(true);
                      setEditingChargeId(null);
                      setChargeError(null);
                    }}
                    className="w-full text-left text-sm font-medium text-admin-accent px-2 py-1.5 rounded-xl hover:bg-admin-ink/5"
                  >
                    + Add custom setup charge
                  </button>
                ) : (
                  <div className="px-2 py-1.5 flex flex-col gap-1.5">
                    <input
                      value={newChargeDraft.label}
                      onChange={(e) => setNewChargeDraft((d) => ({ ...d, label: e.target.value }))}
                      placeholder="e.g. Rush digitizing"
                      className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                      autoFocus
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={newChargeDraft.price}
                      onChange={(e) =>
                        setNewChargeDraft((d) => ({ ...d, price: Math.max(0, Number(e.target.value) || 0) }))
                      }
                      placeholder="Price"
                      className="w-28 border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                    />
                    <label className="flex items-center gap-1.5 text-xs text-admin-ink/80">
                      <input
                        type="checkbox"
                        checked={newChargeDraft.taxable}
                        onChange={(e) => setNewChargeDraft((d) => ({ ...d, taxable: e.target.checked }))}
                      />
                      Taxable
                    </label>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={handleCreateCharge}
                        disabled={chargeBusyId === "__new__"}
                        className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                      >
                        {chargeBusyId === "__new__" ? "Adding…" : "Add & select"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingCharge(false);
                          setNewChargeDraft({ label: "", price: 0, taxable: true });
                          setChargeError(null);
                        }}
                        className="text-xs text-admin-ink/80 hover:underline"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {chargeError && <p className="px-2 py-1.5 text-xs text-red-500">{chargeError}</p>}
            </div>
          )}
        </div>

        {selectedSetupChargeIds.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {selectedSetupChargeIds.map((id) => {
              const c = setupCharges.find((sc) => sc.id === id);
              if (!c) return null;
              return (
                <span
                  key={id}
                  className="flex items-center gap-1.5 text-xs bg-admin-ink/5 border border-admin-ink/10 shadow-sm rounded-full pl-3 pr-1.5 py-1 text-admin-ink/94"
                >
                  {c.label} <span className="text-admin-ink/62">({formatUSD(c.price)})</span>
                  <button
                    type="button"
                    onClick={() => toggleSetupCharge(id, false)}
                    aria-label={`Remove ${c.label} from this quote`}
                    className="w-4 h-4 flex items-center justify-center rounded-full hover:bg-admin-ink/10 text-admin-ink/72 hover:text-admin-ink"
                  >
                    ✕
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </section>
      )}

      {/* Other charges — ad-hoc, one-off charges for this quote only (a rush
          fee, a shipping surcharge), distinct from the reusable Setup
          Charges above. Internally still "misc fees" (lib/quote.ts's
          QuoteInput.miscFees) — only the admin-facing label changed. Only
          shown in "full" mode, and only while "Other charge" is the open
          "+ Add item" panel — fees already added live in the unified Items
          list above, not here. */}
      {mode === "full" && addItemMode === "misc" && (
      <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
        <div className="flex items-start justify-between gap-3 mb-1">
          <h3 className="text-sm font-semibold text-admin-ink">Add another charge</h3>
          <button
            type="button"
            onClick={() => setAddItemMode(null)}
            className="text-xs text-admin-ink/62 hover:text-admin-ink shrink-0"
          >
            ✕ Close
          </button>
        </div>
        <p className="text-xs text-admin-ink/72 mb-3">
          One-off charges for this quote only — a rush fee, a shipping surcharge, anything that
          isn&apos;t a garment or a reusable setup charge. These aren&apos;t added to the Setup
          Charges list.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-admin-ink/80">
            Item
            <input
              value={miscFeeLabel}
              onChange={(e) => setMiscFeeLabel(e.target.value)}
              placeholder="e.g. DTF Transfers, Rush fee"
              className="mt-1 w-48 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Amount
            <input
              type="number"
              min={0}
              step="0.01"
              value={miscFeeAmount}
              onChange={(e) => setMiscFeeAmount(e.target.value)}
              placeholder="0.00"
              className="mt-1 w-28 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs text-admin-ink/80">
            Quantity
            <input
              type="number"
              min={1}
              step="1"
              value={miscFeeQuantity}
              onChange={(e) => setMiscFeeQuantity(e.target.value)}
              placeholder="1"
              className="mt-1 w-20 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-admin-ink/80 pb-1.5">
            <input
              type="checkbox"
              checked={miscFeeTaxable}
              onChange={(e) => setMiscFeeTaxable(e.target.checked)}
            />
            Taxable
          </label>
          <button
            type="button"
            onClick={addMiscFee}
            className="text-sm px-4 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90"
          >
            + Add fee
          </button>
          {(() => {
            const amt = Math.max(0, Number(miscFeeAmount) || 0);
            const qty = Math.max(1, Number(miscFeeQuantity) || 1);
            return amt > 0 ? (
              <span className="text-xs text-admin-ink/72 pb-1.5">
                Total: <span className="font-semibold text-admin-ink">{formatUSD(amt * qty)}</span>
              </span>
            ) : null;
          })()}
        </div>
        <label className="mt-3 block text-xs text-admin-ink/80 max-w-xl">
          Description (optional, printed under the item — e.g. a breakdown by job and date)
          <textarea
            value={miscFeeDescription}
            onChange={(e) => setMiscFeeDescription(e.target.value)}
            rows={4}
            placeholder={"Bears Academy - $10 - 9/14\nSILA Insurance - $42 - 9/14"}
            className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
          />
        </label>
        {miscFeeError && <p className="mt-2 text-xs text-red-600">{miscFeeError}</p>}
      </section>
      )}

      {/* Add a garment — guided flow: decoration, catalog, product, color,
          sizes, locations, in that order, matching the shop's other
          quoting tool. Only shown while "Garment" is the open "+ Add item"
          panel; stays open after each "Add to quote" (rather than
          auto-closing) since a real order is usually several
          styles/colors added back-to-back under the same decoration. */}
      {addItemMode === "garment" && (
      <section ref={garmentPanelRef} className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4 scroll-mt-4">
        <div className="flex items-start justify-between gap-3 mb-3">
          <h3 className="text-sm font-semibold text-admin-ink">
            {addStyleTarget ? `Add a style to line item ${addStyleTarget.itemNumber}` : "Add a garment"}
          </h3>
          <button
            type="button"
            onClick={() => setAddItemMode(null)}
            className="text-xs text-admin-ink/62 hover:text-admin-ink shrink-0"
          >
            ✕ Close
          </button>
        </div>

        {addStyleTarget && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-admin-accent/30 bg-admin-accent/5 px-3 py-2 text-xs text-admin-ink/88">
            <span>
              Garments you add go into <b>line item {addStyleTarget.itemNumber}</b> and share its quantity pricing. Keep the
              same decoration and stitch count (changing them adds a separate line item instead).
            </span>
            <button type="button" onClick={() => setAddStyleTarget(null)} className="shrink-0 text-admin-ink/62 hover:text-admin-ink">
              Add as new line item instead
            </button>
          </div>
        )}
        <label className="flex items-center gap-1.5 text-xs text-admin-ink/80 mb-3">
          <input
            type="checkbox"
            checked={lineTaxable}
            onChange={(e) => setLineTaxable(e.target.checked)}
          />
          Taxable (applies to the next garment added below)
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-w-xl">
          <div className="text-xs text-admin-ink/80">
            Decoration type
            <div className="relative mt-1" ref={decorationDropdownRef}>
              <button
                type="button"
                onClick={() => setDecorationDropdownOpen((o) => !o)}
                className="flex items-center justify-between gap-2 w-full text-sm px-2 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5 text-left"
              >
                <span className="truncate">
                  {selectedDecorationId
                    ? (decorations.find((d) => d.id === selectedDecorationId)?.label ?? "—")
                    : "None — garment only"}
                </span>
                <span className="text-admin-ink/62 shrink-0">{decorationDropdownOpen ? "▲" : "▼"}</span>
              </button>

              {decorationDropdownOpen && (
                <div className="absolute z-40 mt-1 w-80 bg-admin-card border border-admin-ink/20 rounded-2xl shadow-xl p-2 max-h-96 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDecorationId("");
                      setSelectedColumnId("");
                      setDecorationDropdownOpen(false);
                    }}
                    className="w-full text-left text-sm text-admin-ink/94 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5"
                  >
                    None — garment only
                  </button>
                  {decorationsLoaded && decorations.length === 0 && !creatingDecoration && (
                    <p className="text-xs text-admin-ink/62 px-2 py-2">No decoration types configured yet.</p>
                  )}
                  {decorations.map((d) => {
                    const isEditing = editingDecorationId === d.id;
                    const busy = decorationBusyId === d.id;
                    if (isEditing) {
                      return (
                        <div key={d.id} className="px-2 py-2 border-b border-admin-ink/5 last:border-b-0">
                          <div className="flex flex-col gap-1.5">
                            <input
                              value={decorationEditLabel}
                              onChange={(e) => setDecorationEditLabel(e.target.value)}
                              className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                              placeholder="Name"
                              autoFocus
                            />
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => saveDecorationEdit(d.id)}
                                disabled={busy}
                                className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                              >
                                {busy ? "Saving…" : "Save"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingDecorationId(null)}
                                className="text-xs text-admin-ink/80 hover:underline"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={d.id}
                        className="flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-admin-ink/5 border-b border-admin-ink/5 last:border-b-0"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedDecorationId(d.id);
                            setSelectedColumnId("");
                            setDecorationDropdownOpen(false);
                          }}
                          className="flex-1 min-w-0 text-left text-sm text-admin-ink/94 truncate"
                        >
                          {d.label}
                        </button>
                        <button
                          type="button"
                          onClick={() => startEditDecoration(d)}
                          className="text-xs text-admin-ink/72 hover:text-admin-ink hover:underline shrink-0"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteDecoration(d)}
                          disabled={busy}
                          className="text-xs text-red-600 hover:underline shrink-0 disabled:text-admin-ink/35"
                        >
                          {busy ? "…" : "Delete"}
                        </button>
                      </div>
                    );
                  })}

                  <div className="mt-1 pt-1 border-t border-admin-ink/10">
                    {!creatingDecoration ? (
                      <button
                        type="button"
                        onClick={() => {
                          setCreatingDecoration(true);
                          setEditingDecorationId(null);
                          setDecorationError(null);
                        }}
                        className="w-full text-left text-sm font-medium text-admin-accent px-2 py-1.5 rounded-xl hover:bg-admin-ink/5"
                      >
                        + Add decoration type
                      </button>
                    ) : (
                      <div className="px-2 py-1.5 flex flex-col gap-1.5">
                        <input
                          value={newDecorationLabel}
                          onChange={(e) => setNewDecorationLabel(e.target.value)}
                          placeholder="e.g. Banner, Vinyl Decal"
                          className="w-full border border-admin-ink/20 rounded-xl px-2 py-1 text-sm"
                          autoFocus
                        />
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={handleCreateDecoration}
                            disabled={decorationBusyId === "__new__"}
                            className="text-xs font-semibold text-admin-accent hover:underline disabled:text-admin-ink/35"
                          >
                            {decorationBusyId === "__new__" ? "Adding…" : "Add & select"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCreatingDecoration(false);
                              setNewDecorationLabel("");
                              setDecorationError(null);
                            }}
                            className="text-xs text-admin-ink/80 hover:underline"
                          >
                            Cancel
                          </button>
                        </div>
                        <p className="text-[11px] text-admin-ink/62">
                          Added with $0 pricing — fine-tune its price, turnaround, and file types on the
                          Pricing tab.
                        </p>
                      </div>
                    )}
                  </div>

                  {decorationError && <p className="px-2 py-1.5 text-xs text-red-500">{decorationError}</p>}
                </div>
              )}
            </div>
          </div>

          <label className="text-xs text-admin-ink/80">
            Catalog
            <select
              value={catalogSource}
              onChange={(e) => onCatalogChange(e.target.value as CatalogSource)}
              className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
            >
              {CATALOG_OPTIONS.map((c) => (
                <option key={c.id} value={c.id} disabled={c.disabled}>
                  {c.label}
                  {c.disabled ? " (not connected)" : ""}
                </option>
              ))}
            </select>
          </label>
        </div>

        {catalogSource === "pitbull" ? (
          <>
            {selectedDecoration?.priceColumns && selectedDecoration.priceColumns.length > 0 && (
              <label className="block text-xs text-admin-ink/80 mt-4 max-w-xs">
                {columnLabel}
                <select
                  value={selectedColumnId}
                  onChange={(e) => setSelectedColumnId(e.target.value)}
                  className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                >
                  <option value="">Select…</option>
                  {selectedDecoration.priceColumns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <PitbullHatPicker
              markupBreakpoints={garmentMarkupBreakpoints}
              decorationId={selectedDecorationId}
              priceColumnId={selectedColumnId}
              taxable={lineTaxable}
              onAdd={(added) => {
                insertNewLines(added);
                setQuote(null);
                // Close the panel so it's clear the hats were added.
                setAddItemMode(null);
              }}
            />
          </>
        ) : catalogSource === "customer-supplied" || catalogSource === "custom" ? (
          <div className="mt-4 border-t border-admin-ink/10 pt-4 max-w-xl">
            {catalogSource === "customer-supplied" && (
              <>
                <span className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide">Garment type</span>
                <div className="mt-1.5 flex flex-wrap gap-4 text-sm text-admin-ink/88">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="csItemType"
                      checked={csItemType === "apparel"}
                      onChange={() => onCustomerSuppliedItemTypeChange("apparel")}
                    />
                    Apparel
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="csItemType"
                      checked={csItemType === "hat"}
                      onChange={() => onCustomerSuppliedItemTypeChange("hat")}
                    />
                    Hat
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name="csItemType"
                      checked={csItemType === "other"}
                      onChange={() => onCustomerSuppliedItemTypeChange("other")}
                    />
                    Other
                  </label>
                </div>

                {csItemType === "hat" && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <label className="block text-xs text-admin-ink/80">
                      Brand
                      <input
                        value={csBrand}
                        onChange={(e) => setCsBrand(e.target.value)}
                        className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                        placeholder="e.g. New Era"
                      />
                    </label>
                    <label className="block text-xs text-admin-ink/80">
                      Style number
                      <input
                        value={csStyleNumber}
                        onChange={(e) => setCsStyleNumber(e.target.value)}
                        className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                      />
                    </label>
                    <label className="block text-xs text-admin-ink/80">
                      Color
                      <input
                        value={csColor}
                        onChange={(e) => setCsColor(e.target.value)}
                        className="mt-1 w-32 border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                      />
                    </label>
                  </div>
                )}

                <label className="block text-xs text-admin-ink/80 mt-3">
                  {csItemType === "other" ? "Item description" : "Description / notes (optional)"}
                  <textarea
                    value={csDescription}
                    onChange={(e) => setCsDescription(e.target.value)}
                    rows={2}
                    className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                    placeholder={
                      csItemType === "apparel"
                        ? "e.g. Customer-supplied hoodie"
                        : csItemType === "hat"
                          ? "Defaults to the brand + style number above if left blank"
                          : "e.g. Hat, Shirt, Bag, Custom item"
                    }
                  />
                </label>
              </>
            )}

            <div className="mt-3">
              {catalogSource === "custom" ? (
                <>
                  <span className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide">
                    Items, cost & pricing
                  </span>
                  <p className="mt-1 text-xs text-admin-ink/62">
                    Each row is its own item — Brand, Style/item name, Color, and Size are all free text
                    (nothing to look up), then Qty and Cost. Rows with the same Brand + Style + Color become
                    one quote line with multiple sizes; use Copy to start the next row from the same
                    Brand/Style/Color/Cost. Markup auto-fills from the Garment Markup table based on cost.
                  </p>
                  <CsCustomItemRows
                    rows={csCustomItemRows}
                    onChange={setCsCustomItemRows}
                    markupBreakpoints={garmentMarkupBreakpoints}
                  />
                </>
              ) : (
                <>
                  <span className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide">
                    Sizes & quantities
                  </span>
                  <p className="mt-1 text-xs text-admin-ink/62">Optional — leave a size&apos;s quantity at 0 to skip it.</p>
                  <CsPricedSizeRows rows={csPricedSizeRows} onChange={setCsPricedSizeRows} showPricing={false} />
                </>
              )}
            </div>

            {selectedDecoration?.priceColumns && selectedDecoration.priceColumns.length > 0 && (
              <label className="block text-xs text-admin-ink/80 mt-4 max-w-xs">
                {columnLabel}
                <select
                  value={selectedColumnId}
                  onChange={(e) => setSelectedColumnId(e.target.value)}
                  className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                >
                  <option value="">Select…</option>
                  {selectedDecoration.priceColumns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {selectedDecoration?.quoteRequired && (
              <p className="mt-2 text-xs text-amber-700">
                This decoration type is marked &quot;quote required&quot; site-wide, so it will price at $0
                here too — set an explicit price on the Pricing tab if you want this quote to reflect a
                real cost.
              </p>
            )}

            {catalogSource === "customer-supplied" && (
              <p className="mt-2 text-xs text-admin-ink/62">
                No garment cost is charged for a customer-supplied item — only decoration pricing (if a
                decoration type is selected above) applies. Use the Custom catalog option instead if you
                need to charge for this item.
              </p>
            )}

            {csError && <p className="mt-2 text-xs text-red-600">{csError}</p>}

            <button
              onClick={addCustomerSuppliedLine}
              className="mt-4 text-sm px-4 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90"
            >
              Add to quote
            </button>
          </div>
        ) : (
          <>
            <div className="relative mt-3 max-w-xl">
              <label className="text-xs text-admin-ink/80">
                Product
                <input
                  value={productQuery}
                  onChange={(e) => onProductQueryChange(e.target.value)}
                  onFocus={() => productSuggestions.length > 0 && setSuggestionsOpen(true)}
                  onBlur={() => setTimeout(() => setSuggestionsOpen(false), 150)}
                  className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm disabled:opacity-40 disabled:bg-admin-ink/5"
                  placeholder={
                    catalogSource === "ss"
                      ? "Start typing a style number or name — e.g. 2000"
                      : "Start typing a style number or name — e.g. st640"
                  }
                />
              </label>
              {searchLoading && (
                <span className="absolute right-2 top-8 text-[11px] text-admin-ink/50">searching…</span>
              )}
              {suggestionsOpen && productSuggestions.length > 0 && (
                <ul className="absolute z-40 mt-1 w-full max-h-64 overflow-y-auto bg-admin-card border border-admin-ink/20 rounded-xl shadow-lg text-sm">
                  {productSuggestions.map((r) => (
                    <li key={r.styleNumber}>
                      <button
                        type="button"
                        // onMouseDown (not onClick) fires before the input's onBlur closes the list.
                        onMouseDown={() => selectProduct(r)}
                        className="flex items-center gap-2 w-full text-left px-3 py-2 hover:bg-admin-ink/5"
                      >
                        {r.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={productPreviewImageUrl(r.imageUrl)}
                            alt=""
                            className="w-8 h-8 shrink-0 rounded-md object-contain bg-admin-ink/5"
                          />
                        ) : (
                          <span className="w-8 h-8 shrink-0 rounded-md bg-admin-ink/5" />
                        )}
                        <span className="min-w-0">
                          <span className="font-medium text-admin-ink">{r.name}</span>{" "}
                          <span className="text-admin-ink/62">
                            {r.brand} · {r.styleNumber}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {suggestionsOpen &&
                !searchLoading &&
                productSuggestions.length === 0 &&
                productQuery.trim().length >= 2 && (
                  <p className="mt-1 text-xs text-admin-ink/62">No matches for &quot;{productQuery}&quot;.</p>
                )}
            </div>
            {lookupLoading && <p className="mt-2 text-xs text-admin-ink/62">Loading product…</p>}
            {lookupError && <p className="mt-2 text-xs text-red-600">{lookupError}</p>}

            {foundProduct && (
              <div className="mt-4 border-t border-admin-ink/10 pt-4">
                <div className="flex items-start gap-3">
                  {selectedColorRow?.imageUrl && (
                    // A picture of the shirt and color being selected — mirrors
                    // the reference quoting tool showing a product photo as
                    // soon as a color is picked, instead of plain text only.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={productPreviewImageUrl(selectedColorRow.imageUrl, selectedColorRow.imageFallbackUrl)}
                      alt={`${foundProduct.productName} — ${selectedColor}`}
                      className="w-20 h-20 shrink-0 rounded-xl object-contain bg-admin-ink/5 border border-admin-ink/10"
                    />
                  )}
                  <p className="text-sm font-medium text-admin-ink">
                    {foundProduct.brandName} {foundProduct.productName}{" "}
                    <span className="text-admin-ink/62 font-normal">({foundProduct.styleNumber})</span>
                    {catalogSource === "sanmar" && (
                      <span className="ml-2 text-[11px] text-admin-ink/62">
                        {foundProductLive ? "live SanMar pricing" : "catalog list price (live pricing unavailable)"}
                      </span>
                    )}
                    {catalogSource === "ss" && (
                      <span className="ml-2 text-[11px] text-admin-ink/62">live S&amp;S Activewear pricing</span>
                    )}
                  </p>
                </div>

                <label className="block text-xs text-admin-ink/80 mt-3 max-w-xs">
                  Color
                  <select
                    value={selectedColor}
                    onChange={(e) => {
                      setSelectedColor(e.target.value);
                      const color = foundProduct.colors.find((c) => c.colorName === e.target.value);
                      const next: Record<string, number> = {};
                      const nextSizes = color?.sizes ?? [];
                      if (nextSizes.length > 0) {
                        for (const sz of nextSizes) next[sz.name] = 0;
                      } else {
                        next[ONE_SIZE_LABEL] = 0;
                      }
                      setSizeQty(next);
                      setGarmentEdits({});
                    }}
                    className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                  >
                    {sortedProductColors.map((c) => (
                      <option key={c.colorName} value={c.colorName}>
                        {c.colorName}
                      </option>
                    ))}
                  </select>
                </label>

                {selectedColorRow && selectedColorRow.sizes.length > 0 ? (
                  <div className="mt-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide">Sizes</span>
                      <div className="flex gap-2">
                        <button
                          onClick={() => setShowMarkup((v) => !v)}
                          title={
                            showMarkup
                              ? "Hide item cost and item markup — show only the item price"
                              : "Show item cost and item markup"
                          }
                          className="text-xs px-2 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
                        >
                          {showMarkup ? "Item Markup" : "IM%"}
                        </button>
                        <button
                          onClick={fillOneEach}
                          className="text-xs px-2 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
                        >
                          Fill 1 of each
                        </button>
                        <button
                          onClick={clearQuantities}
                          className="text-xs px-2 py-1 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                    <SizeGrid
                      sizes={selectedColorRow.sizes}
                      sizeQty={sizeQty}
                      setSizeQty={setSizeQty}
                      showMarkup={showMarkup}
                      edits={garmentEdits}
                      setEdits={setGarmentEdits}
                      markupBreakpoints={garmentMarkupBreakpoints}
                    />
                  </div>
                ) : (
                  <div className="mt-3 max-w-[10rem]">
                    <label className="text-xs text-admin-ink/80">
                      Quantity (one-size item)
                      <input
                        type="number"
                        min={0}
                        value={sizeQty[ONE_SIZE_LABEL] ?? 0}
                        onChange={(e) =>
                          setSizeQty({ [ONE_SIZE_LABEL]: Math.max(0, Number(e.target.value) || 0) })
                        }
                        className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                      />
                    </label>
                  </div>
                )}

                {selectedDecoration?.priceColumns && selectedDecoration.priceColumns.length > 0 && (
                  <label className="block text-xs text-admin-ink/80 mt-4 max-w-xs">
                    {columnLabel}
                    <select
                      value={selectedColumnId}
                      onChange={(e) => setSelectedColumnId(e.target.value)}
                      className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
                    >
                      <option value="">Select…</option>
                      {selectedDecoration.priceColumns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {selectedDecoration?.quoteRequired && (
                  <p className="mt-2 text-xs text-amber-700">
                    This decoration type is marked &quot;quote required&quot; site-wide, so it will price at
                    $0 here too — set an explicit price on the Pricing tab if you want this quote to
                    reflect a real cost.
                  </p>
                )}

                <button
                  onClick={addLine}
                  className="mt-4 text-sm px-4 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90"
                >
                  Add to quote
                </button>
              </div>
            )}
          </>
        )}
      </section>
      )}

        </div>
      </div>
      )}

      {/* Totals — the per-line size/price breakdown now lives inline in each
          Items card above (see computedLine there), so this card is just
          the quote-wide wrap-up: setup charges, other charges, and the
          subtotal/tax/grand total/deposit figures, the same way the
          reference quoting tool puts one totals box under the item list
          instead of a second separate "Preview" section. */}
      {quote && (
        <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
          <h3 className="text-sm font-semibold text-admin-ink mb-3">Totals</h3>
          {quote.setupCharges.length > 0 && (
            <div className="border-t border-admin-ink/10 pt-3 mb-3">
              <div className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide mb-1">
                Setup charges
              </div>
              {quote.setupCharges.map((c) => (
                <div key={c.id} className="text-sm text-admin-ink/88">
                  {c.label} — ${c.price.toFixed(2)}
                </div>
              ))}
            </div>
          )}
          {quote.miscFees.length > 0 && (
            <div className="border-t border-admin-ink/10 pt-3 mb-3">
              <div className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide mb-1">
                Other charges
              </div>
              {quote.miscFees.map((f, i) => (
                <div key={i} className="text-sm text-admin-ink/88">
                  {f.label}
                  {f.quantity > 1 ? ` × ${f.quantity} @ $${f.amount.toFixed(2)}` : ""} — $
                  {f.lineTotal.toFixed(2)}
                </div>
              ))}
            </div>
          )}
          <div className="border-t border-admin-ink/10 pt-3 flex justify-end">
            <div className="text-sm text-admin-ink space-y-1 text-right">
              <div>
                Total units: <span className="font-medium">{quote.totalQuantity}</span>
              </div>
              <div>
                Subtotal: <span className="font-medium">${quote.subtotalBeforeTax.toFixed(2)}</span>
              </div>
              {(quote.discountAmount ?? 0) > 0 && (
                <div>
                  Military discount ({quote.militaryDiscountPercent ?? MILITARY_DISCOUNT_PERCENT}%):{" "}
                  <span className="font-medium">-${quote.discountAmount.toFixed(2)}</span>
                </div>
              )}
              {quote.taxRatePercent > 0 && (
                <div>
                  Tax ({quote.taxRatePercent}% on ${quote.taxableSubtotal.toFixed(2)} taxable):{" "}
                  <span className="font-medium">${quote.taxAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="text-lg font-semibold text-admin-accent">
                Grand total: ${quote.grandTotal.toFixed(2)}
              </div>
              <div className="text-xs text-admin-ink/62">(setup charges included above)</div>
              {depositPercent < 100 && (
                <div className="text-xs text-admin-ink/80 pt-1 border-t border-admin-ink/10 mt-1">
                  <div>
                    Deposit due ({depositPercent}%): $
                    {(quote.grandTotal * (depositPercent / 100)).toFixed(2)}
                  </div>
                  <div>
                    Balance due at pickup ({100 - depositPercent}%): $
                    {(quote.grandTotal * ((100 - depositPercent) / 100)).toFixed(2)}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Persistent bottom bar — mirrors the reference quoting tool's
          always-visible Subtotal/Tax/Total strip, so the running total is
          visible without scrolling down to the Preview section, especially
          on a long quote with many garments. Always rendered once the
          Items section itself is showing — starts zeroed out ($0.00
          everywhere) before anything's been added, same as the reference
          tool, rather than disappearing entirely; the debounced recompute
          effect above (see generateQuote's useEffect) keeps it live as
          items are added, edited, or removed. */}
      {(mode === "quick" || activeRecord) && (
        <div className="sticky bottom-0 max-[599px]:bottom-[calc(58px+env(safe-area-inset-bottom))] left-0 right-0 -mx-4 sm:mx-0 bg-admin-card/95 backdrop-blur border-t border-admin-ink/10 shadow-sm px-4 py-3 flex flex-wrap items-center justify-end gap-4 text-sm text-admin-ink z-30">
          <span className="text-admin-ink/80">
            Subtotal{" "}
            <span className="text-admin-ink font-medium">${(quote?.subtotalBeforeTax ?? 0).toFixed(2)}</span>
          </span>
          {(quote?.discountAmount ?? 0) > 0 && (
            <span className="text-admin-ink/80">
              Military discount{" "}
              <span className="text-admin-ink font-medium">-${(quote?.discountAmount ?? 0).toFixed(2)}</span>
            </span>
          )}
          <span className="text-admin-ink/80">
            Tax{quote && quote.taxRatePercent > 0 ? ` (${quote.taxRatePercent}%)` : ""}{" "}
            <span className="text-admin-ink font-medium">${(quote?.taxAmount ?? 0).toFixed(2)}</span>
          </span>
          <span className="text-base font-semibold text-admin-accent">
            Total ${(quote?.grandTotal ?? 0).toFixed(2)}
          </span>
        </div>
      )}

      {/* Quick Quote's own lightweight action bar — "full" mode's actions now
          live up in the status bar at the top (Save/Send/Convert + the
          "⋯ More" menu for everything else) instead of down here below the
          whole Items/Preview section. Quick Quote has no top status bar (no
          activeRecord — see its condition above), so it keeps its own
          simple Preview/Create quote row. */}
      {mode === "quick" && (
      <section className="bg-admin-card border border-admin-ink/10 shadow-sm rounded-2xl p-4">
        <div className="flex flex-wrap gap-2">
          <button
            onClick={generateQuote}
            disabled={quoteLoading}
            className="text-sm px-4 py-1.5 rounded-xl bg-admin-bg text-admin-ink hover:bg-admin-bg/90 disabled:opacity-40"
          >
            {quoteLoading ? "Calculating…" : "Preview quote"}
          </button>
          <button
            onClick={() => onCreateQuote?.(lines, selectedSetupChargeIds)}
            disabled={lines.length === 0}
            className="text-sm px-4 py-1.5 rounded-xl bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90 disabled:opacity-40"
            title="Carry these items into a full quote where you can add the customer's info and save it"
          >
            Create quote
          </button>
        </div>
        <p className="mt-2 text-xs text-admin-ink/62">
          This is just a quick price check — nothing is saved yet. If the customer wants to
          order, tap &quot;Create quote&quot; to carry these items over to the Quotes tab, where
          you can add their info and save it for real.
        </p>
        {quoteError && <p className="mt-2 text-xs text-red-600">{quoteError}</p>}
      </section>
      )}
    </div>
    {sendModalOpen && activeRecord && (
      <AdminSendDocumentModal
        record={activeRecord}
        onClose={() => setSendModalOpen(false)}
        onSent={() => window.dispatchEvent(new Event("jm-order-changed"))}
      />
    )}
    </>
  );
}

// One size per column, matching the reference quoting tool's layout
// exactly: Quantity (editable), Item Cost, Item Markup (%), Item Price
// (cost with that markup applied — this is what actually feeds
// garmentUnitPrice once "Add to quote" runs it through /api/admin/quote),
// and a running per-size line total. Decoration cost isn't shown here since
// it's priced across the whole quote's combined quantity, not per garment
// line — see the Preview section below once "Preview quote" is run.
function SizeGrid({
  sizes,
  sizeQty,
  setSizeQty,
  showMarkup,
  edits,
  setEdits,
  markupBreakpoints,
}: {
  edits: Record<string, GarmentEdit>;
  setEdits: (updater: (prev: Record<string, GarmentEdit>) => Record<string, GarmentEdit>) => void;
  markupBreakpoints: GarmentMarkupBreakpoint[];
  sizes: ManualQuoteSizeRow[];
  sizeQty: Record<string, number>;
  setSizeQty: (updater: (prev: Record<string, number>) => Record<string, number>) => void;
  // When false, hides the Item Cost and Item Markup (%) rows — just the
  // editable Quantity, the final Item Price, and the Line total stay
  // visible. See AdminQuoteBuilder's showMarkup state/toggle.
  showMarkup: boolean;
}) {
  // Live running count across every size column — updates as the admin
  // types each size's quantity, same idea as ShopVox's inline item count
  // while building a line, so there's no need to add it all up by hand
  // before hitting "Add to quote".
  const totalQty = sizes.reduce((sum, sz) => sum + (sizeQty[sz.name] ?? 0), 0);

  // Effective cost / markup / price for a size after any edits — same
  // precedence as the quote engine: price > cost × markup > catalog.
  function effective(sz: ManualQuoteSizeRow) {
    const e = edits[sz.name] ?? {};
    const cost = e.cost ?? sz.cost;
    const markup =
      e.markup ?? (e.cost !== undefined ? getMarkupPercentForCost(markupBreakpoints, cost) : sz.markupPercent);
    const price =
      e.price ??
      (e.cost === undefined && e.markup === undefined ? sz.price : Math.round(cost * (1 + markup / 100) * 100) / 100);
    return { e, cost, markup, price };
  }
  function setEdit(size: string, field: keyof GarmentEdit, value: number | undefined) {
    setEdits((prev) => {
      const cur: GarmentEdit = { ...(prev[size] ?? {}), [field]: value };
      if (value !== undefined && field !== "price") cur.price = undefined;
      return { ...prev, [size]: cur };
    });
  }

  return (
    <div className="mt-2 overflow-x-auto">
      {totalQty > 0 && (
        <p className="mb-1.5 text-xs font-semibold text-admin-ink">
          Total: <span className="text-admin-accent">{totalQty}</span> {totalQty === 1 ? "unit" : "units"}
        </p>
      )}
      {/* ShopVox-style grid: a label column plus one fixed-width column per
          size, every cell centred, so Size / Quantity / Cost / Markup /
          Price / Line total all line up vertically. */}
      <table className="text-xs border-collapse table-fixed w-auto">
        <colgroup>
          <col className="w-[112px]" />
          {sizes.map((sz) => (
            <col key={sz.name} className="w-[88px]" />
          ))}
        </colgroup>
        <thead>
          <tr className="bg-admin-ink/[0.04]">
            <th className="text-right pr-3 py-1.5 text-admin-ink/72 font-medium border border-admin-ink/10">Size</th>
            {sizes.map((sz) => (
              <th key={sz.name} className="text-center py-1.5 text-admin-ink font-semibold border border-admin-ink/10">
                {sz.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="bg-admin-ink/[0.02]">
            <td className="text-right pr-3 py-1.5 text-admin-ink/72 border border-admin-ink/10">Quantity</td>
            {sizes.map((sz) => (
              <td key={sz.name} className="text-center px-1.5 py-1.5 border border-admin-ink/10">
                <input
                  type="number"
                  min={0}
                  value={sizeQty[sz.name] ?? 0}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => {
                    const v = Math.max(0, Number(e.target.value) || 0);
                    setSizeQty((prev) => ({ ...prev, [sz.name]: v }));
                  }}
                  className={`w-[76px] border rounded-md px-1 py-1 text-center text-sm tabular-nums bg-white ${
                    (sizeQty[sz.name] ?? 0) > 0 ? "border-admin-accent font-semibold" : "border-admin-ink/20"
                  }`}
                />
              </td>
            ))}
          </tr>
          {showMarkup && (
            <>
              <tr>
                <td className="text-right pr-3 py-1.5 text-admin-ink/72 border border-admin-ink/10">Item Cost</td>
                {sizes.map((sz) => {
                  const ef = effective(sz);
                  return (
                    <td key={sz.name} className="text-center px-1.5 py-1.5 border border-admin-ink/10">
                      <GarmentInput
                        prefix="$"
                        step="0.01"
                        value={ef.cost}
                        active={ef.e.cost !== undefined}
                        onChange={(v) => setEdit(sz.name, "cost", v)}
                        resetTitle={`Revert to $${sz.cost.toFixed(2)}`}
                      />
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="text-right pr-3 py-1.5 text-admin-ink/72 border border-admin-ink/10">Item Markup (%)</td>
                {sizes.map((sz) => {
                  const ef = effective(sz);
                  return (
                    <td key={sz.name} className="text-center px-1.5 py-1.5 border border-admin-ink/10">
                      <GarmentInput
                        suffix="%"
                        step="1"
                        value={Math.round(ef.markup * 10) / 10}
                        active={ef.e.markup !== undefined}
                        onChange={(v) => setEdit(sz.name, "markup", v)}
                        resetTitle="Revert to the markup table"
                      />
                    </td>
                  );
                })}
              </tr>
            </>
          )}
          <tr>
            <td className="text-right pr-3 py-1.5 text-admin-ink/72 border border-admin-ink/10">Item Price</td>
            {sizes.map((sz) => {
              const ef = effective(sz);
              return (
                <td key={sz.name} className="text-center px-1.5 py-1.5 border border-admin-ink/10 font-medium">
                  <GarmentInput
                    prefix="$"
                    step="0.01"
                    value={ef.price}
                    active={ef.e.price !== undefined}
                    onChange={(v) => setEdit(sz.name, "price", v)}
                    resetTitle="Revert to cost × markup"
                    title="Item price — overrides cost and markup when set"
                  />
                </td>
              );
            })}
          </tr>
          <tr className="bg-admin-ink/[0.02]">
            <td className="text-right pr-3 py-1.5 text-admin-ink/72 border border-admin-ink/10">Line total</td>
            {sizes.map((sz) => {
              const qty = sizeQty[sz.name] ?? 0;
              return (
                <td key={sz.name} className="text-center py-1.5 border border-admin-ink/10 tabular-nums text-admin-ink/88">
                  {qty > 0 ? `$${(qty * effective(sz).price).toFixed(2)}` : "—"}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// Item Cost / Item Markup (%) / Item Price edits for one catalog size.
// Precedence matches lib/quote.ts: price > cost × markup > catalog default.
type GarmentEdit = { cost?: number; markup?: number; price?: number };

// Small number input used for the editable garment pricing cells. Amber
// when overridden, with a ↺ to revert; clearing the field also reverts.
function GarmentInput({
  value,
  active,
  onChange,
  prefix,
  suffix,
  step,
  title,
  resetTitle,
}: {
  value: number;
  active: boolean;
  onChange: (v: number | undefined) => void;
  prefix?: string;
  suffix?: string;
  step?: string;
  title?: string;
  resetTitle?: string;
}) {
  // Fixed width with the $ / % drawn inside the box and the ↺ pinned to the
  // corner, so an override never shifts the cell and columns stay aligned.
  return (
    <span className="relative inline-block w-[76px] align-middle">
      {prefix && (
        <span className="pointer-events-none absolute left-1.5 top-1/2 -translate-y-1/2 text-admin-ink/45">{prefix}</span>
      )}
      <input
        type="number"
        step={step}
        min="0"
        value={value}
        title={title}
        onChange={(e) =>
          onChange(e.target.value === "" ? undefined : Math.max(0, Number(e.target.value) || 0))
        }
        className={`w-full border rounded-md py-1 text-center tabular-nums ${prefix ? "pl-3.5" : "pl-1"} ${
          suffix ? "pr-4" : "pr-1"
        } ${active ? "border-amber-400 bg-amber-50 text-amber-900" : "border-admin-ink/20 bg-white"}`}
      />
      {suffix && (
        <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-admin-ink/45">{suffix}</span>
      )}
      {active && (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          title={resetTitle}
          aria-label={resetTitle ?? "Revert"}
          className="absolute -top-2 -right-2 h-4 w-4 rounded-full bg-white border border-amber-400 text-[10px] leading-none text-amber-700 hover:bg-amber-100"
        >
          ↺
        </button>
      )}
    </span>
  );
}
