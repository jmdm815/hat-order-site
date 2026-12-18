// ---------------------------------------------------------------------------
// Admin quote builder — pure computation logic (no React, no fetch).
// Turns a list of "garment + sizes/qty + decoration" line inputs into fully
// priced quote lines plus a total, using the exact same live SanMar pricing
// and admin-editable decoration pricing (lib/decorations.ts /
// lib/decoration-types-store.ts) the customer-facing site uses — so a quote
// generated here always matches what the site would actually charge.
// ---------------------------------------------------------------------------

import { getUnitPriceForQuantity } from "./decorations";
import { applyGarmentMarkup } from "./garment-markup";
import { DecorationOption, GarmentMarkupBreakpoint, Product, SetupChargeType } from "./types";

// Rounds to the nearest cent and strips binary-float noise (e.g.
// 19.810000000000002) so every price in the computed quote — and therefore
// every price shown in the UI and printed on the PDF — is a clean 2-decimal
// dollar amount.
function money(n: number): number {
  return Math.round(n * 100) / 100;
}

export type QuoteSizeInput = {
  size: string;
  quantity: number;
  // Manual cost + markup for a customer-supplied line only (see
  // QuoteLineInput.customerSupplied) — there's no catalog/vendor cost to
  // look up for one of these, so the admin types both directly (mirroring
  // the Item Cost / Item Markup (%) / Item Price columns the catalog
  // picker shows) and garmentUnitPrice is derived from them:
  // garmentCost * (1 + garmentMarkupPercent / 100). Both default to 0 when
  // absent, which reproduces the old customer-supplied behavior (no
  // garment charge — only decoration pricing, if any). Ignored for a
  // catalog line, whose garment price always comes from the looked-up
  // product/color + the admin's garment-markup breakpoint table instead.
  garmentCost?: number;
  garmentMarkupPercent?: number;
  // Catalog lines only (SanMar / S&S / curated): per-size overrides of the
  // looked-up garment pricing, mirroring the Item Cost / Item Markup (%) /
  // Item Price columns. Precedence, highest first:
  //   garmentPriceOverride        → the garment price, full stop
  //   garmentMarkupPercentOverride → (cost override or catalog cost) × (1 + %)
  //   neither                      → (cost override or catalog cost) through
  //                                  the garment-markup breakpoint table
  // Decoration is still added on top; priceOverride below still wins over
  // the whole unit price. Ignored for customer-supplied/custom lines, which
  // use garmentCost/garmentMarkupPercent above.
  garmentCostOverride?: number;
  garmentMarkupPercentOverride?: number;
  garmentPriceOverride?: number;
  // Manual price override for this one size row — lets the admin type an
  // exact Unit Price or Total, or apply a Discount %, directly over the
  // computed garment + decoration price (matching a reference quoting
  // tool's editable Qty/Unit Discount/Unit Price/Total Price row, where
  // touching any one of those recalculates the others). Only one kind is
  // ever active per row — setting one clears whichever was set before
  // ("last edit wins"); see AdminQuoteBuilder's updateSizeOverride. Absent
  // (the default/common case) means "use the computed price" exactly as
  // before this field existed.
  priceOverride?:
    | { kind: "unitPrice"; value: number }
    | { kind: "total"; value: number }
    | { kind: "discountPercent"; value: number };
};

// One row the admin builds in the UI: a specific style + color, a set of
// sizes/quantities, and the decoration applied to all of them.
//
// A line can instead be "customer-supplied" (customerSupplied: true) — the
// customer brought the item(s) in themselves, so there's no catalog garment
// to look up, no vendor cost, and no garment markup; only decoration pricing
// (if any) applies, priced off this line's own quantity. itemDescription
// (e.g. "Hat", "Shirt", "Bag", "Custom item") replaces styleNumber/colorName
// as the line's label in that case, and styleNumber/colorName are omitted.
export const SHOP_TIME_ZONE = "America/Chicago";

export type QuoteLineInput = {
  // Stable id for this line across edits — lets other data (e.g. job-folder
  // mock-ups, see lib/quotes-store.ts's JobFolderMockup.lineIds) point at a
  // specific line even after lines are reordered or edited. Assigned by the
  // quote builder; older records get one lazily (ensureLineIds).
  lineId?: string;
  styleNumber?: string;
  // Which supplier catalog styleNumber belongs to ("sanmar" or "ss" for S&S
  // Activewear). Lets the server look the garment up in the right place —
  // see lib/quote-products.ts. Absent on older saved quotes, which fall back
  // to SanMar first, then S&S.
  catalogSource?: "sanmar" | "ss" | "custom" | "customer-supplied" | "pitbull";
  colorName?: string;
  sizes: QuoteSizeInput[]; // quantity 0 entries are dropped before computing
  decorationId?: string; // absent/"" = no decoration, garment only
  priceColumnId?: string; // e.g. a stitch-count band, when the decoration has priceColumns
  customerSupplied?: boolean;
  itemDescription?: string; // required when customerSupplied is true
  // Customer-supplied only: which kind of item this is, so the UI/PDF can
  // show the right fields — "apparel" gets a sizes/cost/markup grid (see
  // QuoteSizeInput), "hat" additionally gets a free-text brand/style/color
  // (styleNumber/colorName above double as that brand's style + color; see
  // brandNameInput below for the brand itself), and "other"/undefined is
  // the original free-form description + flat-or-size-breakdown quantity
  // with no garment cost — unchanged default behavior for backward
  // compatibility with lines saved before this field existed.
  itemType?: "apparel" | "hat" | "other";
  // Customer-supplied "hat" line only: the brand typed by the admin (no
  // catalog brand lookup for one of these) — styleNumber/colorName above
  // hold the rest of a hat's identity (style + color) as plain text.
  brandNameInput?: string;
  // Which ad-hoc entry flow created this manual (customerSupplied) line:
  // "customer-supplied" — the customer brought the item in themselves, so
  // the garment is never charged for (garmentCost/garmentMarkupPercent are
  // ignored/forced to 0 regardless of what's on the size rows) and it shows
  // with the generic "Customer-supplied item" label (unless itemType is
  // "hat", which always gets the catalog-style brand/style/color label).
  // "custom" — a shop-priced ad-hoc item (the admin's own one-off garment,
  // not something the customer brought in) — full garmentCost/markup
  // pricing applies and it's labeled just like a real catalog garment
  // everywhere (Items list, Preview, PDF), with no "customer-supplied"
  // wording. Undefined behaves like "customer-supplied" (old saved quotes).
  manualSource?: "customer-supplied" | "custom";
  // Whether this line counts toward the quote's taxable subtotal — defaults
  // to true (taxable) when absent. See QuoteInput.taxRatePercent.
  taxable?: boolean;
  // Manual override for this line's decoration per-unit price — lets the
  // admin correct just the decoration charge (a price-chart typo, a
  // one-off special rate) without touching the garment price or any
  // per-size override above. Applies uniformly to every size row in this
  // line, same as the computed decoration price it replaces. Absent means
  // "use the computed decoration price" exactly as before this field
  // existed.
  decorationUnitPriceOverride?: number;
  // What the customer sees as this line's decoration name (quote/invoice
  // PDF, pay page, payment link), e.g. "Print" for a Digital Print line.
  // Display only: the decoration type, its pricing and everything internal
  // (jobs board, work order, production sheet) keep using decorationId.
  // Absent = show the decoration type's own label.
  decorationName?: string;
  // Free text printed under this item on the quote/invoice, e.g.
  // "Names on side: Tex-Mex Jefe, Blew, Aidan". Any extra charge for it is
  // folded into the decoration price (decorationUnitPriceOverride), not
  // shown separately.
  personalization?: string;
  // Splits lines that share a decoration + price column into their own
  // numbered line item (own box, own combined-quantity pricing tier) —
  // e.g. customer jackets embroidered alongside a big hat order. 0/absent =
  // the normal decoration grouping; 1, 2, ... = separate groups.
  lineItem?: number;
  // An alternate shown for comparison ("Option") — priced and printed like
  // any other line, but left out of the quantity, subtotal, tax and total.
  optional?: boolean;
};

export type QuoteInput = {
  // Saved customer (lib/customers-store.ts) this quote/invoice belongs to —
  // set when a customer is picked in the Quote Builder or linked from the
  // customer page. Older records without it are matched by email/name
  // (lib/customer-match.ts).
  customerId?: string;
  customerName?: string;
  customerCompany?: string;
  customerEmail?: string;
  quoteDate?: string; // ISO date; defaults to today if absent
  // Optional on quotes and invoices — set via components/AdminQuoteBuilder.tsx's
  // "Due date" field. Printed on the quote/invoice PDF under the date, and
  // as the "Due Date" column on the work order / job folder (production
  // copy). The customer pay page (components/InvoicePayClient.tsx) still
  // only shows it for invoices. Undefined means "no due
  // date set" (not "due today") — the pay page never infers or defaults
  // one, so older invoices created before this field existed just don't
  // show a due date until an admin adds one.
  dueDate?: string; // ISO date
  // Net payment terms (e.g. 60 → "Net 60") for accounts billed on credit.
  // When set, the PDF prints "Net 60" as the terms, drops all deposit
  // wording/rows, and says payment is due within that many days.
  netTermsDays?: number;
  // Leave the Terms box blank ("—") on the PDF — for a pricing-only quote
  // where no payment terms have been agreed yet.
  termsBlank?: boolean;
  // Hide the "Pay online" button + QR code on this record's PDFs (e.g. a
  // corporate customer that pays by PO/check on net terms). The pay page
  // itself still exists; it just isn't advertised.
  hidePaymentLink?: boolean;
  // Plain quotes (not yet invoices) leave out the "Pay online" button + QR
  // by default; set this to show it. Invoices ignore it (they show the
  // link while unpaid unless hidePaymentLink is set).
  showPaymentLink?: boolean;
  // Made for a white-label partner's own customer (lib/partner-orders.ts),
  // priced at JM's normal retail. Only these are sent to the partner site,
  // where the partner can add their markup; invoices that bill the partner
  // directly leave this unset and stay off the partner site.
  partnerCustomer?: boolean;
  // Internal notes: internal PDF + work order only, never on customer
  // quotes/invoices (email drafts put their review notes here).
  notes?: string;
  // Printed on customer-facing quotes and invoices (also internal copies).
  customerNotes?: string;
  lines: QuoteLineInput[];
  // Ids of named, flat setup/digitization charges (see
  // lib/setup-charges-store.ts) to attach to this quote as a whole. These
  // are independent of any line's decoration — a quote can combine any of
  // them (e.g. "Digitizing for embroidery" + "Logo vectorization").
  setupChargeIds?: string[];
  // Ad-hoc, one-off charges entered directly on this quote — a rush fee, a
  // shipping surcharge, anything that isn't a garment/decoration line and
  // isn't a reusable, admin-managed Setup Charge (lib/setup-charges-store.ts).
  // Unlike setupChargeIds, these aren't looked up against any catalog — the
  // label and amount are whatever the admin typed for this quote only.
  // `amount` is the per-unit price; `quantity` (default 1) multiplies it —
  // e.g. a $0.35 polymailer x 50 units.
  // `description` = optional multi-line breakdown printed under the label
  // (e.g. DTF Transfers itemized by job/date, like ShopVox line descriptions).
  miscFees?: { label: string; amount: number; quantity?: number; taxable?: boolean; description?: string }[];
  // Percent (1-100) of the grand total due as a deposit when the order is
  // placed; the remainder is due later (e.g. at pickup). Undefined/100 means
  // "pay in full" — the common case — so this is optional and most quotes
  // never set it. See lib/types.ts's Customer.defaultDepositPercent for the
  // per-customer default this is usually copied from.
  depositPercent?: number;
  // Sales-tax rate (0-100) applied to the taxable portion of this quote —
  // see lib/tax-rates-store.ts for the admin-editable preset list this is
  // usually picked from, and each line/setupChargeIds entry/miscFee's own
  // `taxable` flag for what counts toward the taxable subtotal. Undefined or
  // 0 means no tax.
  taxRatePercent?: number;
  // Military discount — a flat MILITARY_DISCOUNT_PERCENT off the whole
  // order, taken before tax (it lowers the taxable amount too). Shown as its
  // own line on the PDF and in the builder totals.
  militaryDiscount?: boolean;
};

export const MILITARY_DISCOUNT_PERCENT = 10;

export type QuoteSizeResult = {
  size: string;
  quantity: number;
  garmentCost: number; // raw vendor cost before the configured garment markup
  garmentMarkupAmount: number;
  garmentUnitPrice: number; // garment selling price after markup
  // Effective markup % (garmentUnitPrice vs garmentCost) — for display.
  garmentMarkupPercent?: number;
  // Catalog lines: the looked-up vendor cost and the price the breakpoint
  // table would give it, kept for "revert" hints when overrides are set.
  catalogGarmentCost?: number;
  catalogGarmentUnitPrice?: number;
  // Where catalogGarmentCost came from (SanMar lines): "live" account
  // pricing, or "catalog" list price because the live lookup failed — the
  // quote builder warns on "catalog". Absent for S&S/custom lines and for
  // quotes saved before this was tracked.
  // "manual" = the admin typed a cost/garment price/unit price, so the
  // looked-up cost no longer drives the price.
  // "saved" = SanMar didn't answer, so the account price saved at
  // costSavedAt was used (still the shop's real price, never list).
  costSource?: "live" | "saved" | "catalog" | "manual";
  costSavedAt?: string;
  decorationUnitPrice: number;
  unitPrice: number; // garment + decoration, after any priceOverride below
  lineTotal: number; // unitPrice * quantity
  // True when unitPrice/lineTotal above came from QuoteSizeInput.priceOverride
  // rather than being computed from garmentUnitPrice + decorationUnitPrice —
  // the UI uses this to flag the row and offer a reset back to computed.
  isOverridden: boolean;
  // What unitPrice would be with no override (garmentUnitPrice +
  // decorationUnitPrice) — kept for reference/reset even when overridden.
  computedUnitPrice: number;
  // Set only when the active override is a discountPercent — the admin's
  // typed % handed back as-is so the UI can show it rather than trying to
  // back-compute a percentage from the resulting price.
  effectiveDiscountPercent?: number;
};

export type QuoteLineResult = {
  lineId?: string; // copied from QuoteLineInput.lineId
  styleNumber: string;
  brandName: string;
  productName: string;
  colorName: string;
  decorationId?: string;
  decorationLabel?: string;
  // Set only when the line has a custom customer-facing name (see
  // QuoteLineInput.decorationName). Customer-facing output shows this in
  // place of decorationLabel; internal views keep decorationLabel.
  decorationDisplayName?: string;
  priceColumnId?: string;
  priceColumnLabel?: string;
  personalization?: string; // see QuoteLineInput.personalization
  lineItem?: number; // see QuoteLineInput.lineItem
  sizes: QuoteSizeResult[];
  quantity: number; // sum of this line's size quantities
  subtotal: number; // sum of sizes[].lineTotal
  // See QuoteLineInput.optional — excluded from every quote total.
  optional?: boolean;
  // See QuoteLineInput — when true, this line has no real catalog garment;
  // styleNumber/colorName above are empty placeholders and itemDescription
  // is what should actually be shown for this line.
  customerSupplied?: boolean;
  itemDescription?: string;
  // See QuoteLineInput.itemType.
  itemType?: "apparel" | "hat" | "other";
  // See QuoteLineInput.manualSource.
  manualSource?: "customer-supplied" | "custom";
  // See QuoteLineInput.taxable — resolved to a concrete true/false here
  // (defaults true when the input left it unset).
  taxable: boolean;
  // True when the decoration per-unit price applied to every size row above
  // came from QuoteLineInput.decorationUnitPriceOverride rather than being
  // computed from the decoration's own pricing chart.
  decorationUnitPriceOverridden: boolean;
  // What the decoration per-unit price would be with no override — kept
  // for reference/reset even when decorationUnitPriceOverridden is true.
  computedDecorationUnitPrice: number;
};

// A quote-level setup/digitization charge resolved from lib/setup-charges-store.ts.
export type QuoteSetupCharge = { id: string; label: string; price: number; taxable: boolean };

// A quote-level miscellaneous fee — see QuoteInput.miscFees. `amount` is
// the per-unit price; `lineTotal` is amount * quantity, already computed
// for display/PDF/totals so nothing downstream has to redo that math.
export type QuoteMiscFee = {
  label: string;
  amount: number;
  quantity: number;
  lineTotal: number;
  taxable: boolean;
  description?: string;
};

export type ComputedQuote = {
  customerName?: string;
  customerCompany?: string;
  customerEmail?: string;
  quoteDate: string;
  dueDate?: string; // see QuoteInput.dueDate
  netTermsDays?: number; // see QuoteInput.netTermsDays
  termsBlank?: boolean; // see QuoteInput.termsBlank
  hidePaymentLink?: boolean; // see QuoteInput.hidePaymentLink
  showPaymentLink?: boolean; // see QuoteInput.showPaymentLink
  notes?: string; // internal only — see QuoteInput.notes
  customerNotes?: string; // see QuoteInput.customerNotes
  lines: QuoteLineResult[];
  setupCharges: QuoteSetupCharge[]; // itemized, quote-wide (not tied to any decoration)
  miscFees: QuoteMiscFee[]; // itemized, ad-hoc, quote-wide — see QuoteInput.miscFees
  totalQuantity: number;
  totalSetupFees: number; // sum of setupCharges[].price
  totalMiscFees: number; // sum of miscFees[].lineTotal
  totalGarmentAndDecoration: number; // sum of all lines' garment + decoration cost, no setup
  // Sum of this quote's garment, setup-charge, and misc-fee totals — the
  // amount due before tax. "Grand total" used to mean this; now that meaning
  // has moved to subtotalBeforeTax and grandTotal includes taxAmount.
  subtotalBeforeTax: number;
  // Military discount (see QuoteInput.militaryDiscount) — set only when on.
  // subtotalBeforeTax stays the undiscounted item total; the discount comes
  // off before tax.
  militaryDiscountPercent?: number;
  discountAmount: number; // 0 when no discount
  taxRatePercent: number; // see QuoteInput.taxRatePercent; 0 when untaxed
  taxableSubtotal: number; // taxable items, after the discount
  taxAmount: number; // money(taxableSubtotal * taxRatePercent / 100)
  grandTotal: number; // subtotalBeforeTax - discountAmount + taxAmount
  depositPercent?: number; // see QuoteInput.depositPercent
};

// Error thrown for a line whose styleNumber/colorName/size doesn't resolve
// against the live catalog, so the API route can return a clear 400 instead
// of a generic 500.
export class QuoteInputError extends Error {}

// Shared request-shape validator used by every route that accepts a
// QuoteInput body (/api/admin/quote, /api/admin/quote/pdf,
// /api/admin/quotes, /api/admin/quotes/[id]) — kept in one place so they
// can't drift out of sync with each other or with the QuoteInput type.
export function isValidQuoteInput(body: unknown): body is QuoteInput {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  // Empty lines are allowed — a brand-new quote is saved right after the
  // "Quote details" step (customer info, payment terms, tax) so it gets a
  // real id/quote number before any items are added, mirroring the
  // reference quoting tool's "Save & add line item" flow. See
  // components/AdminQuoteBuilder.tsx and computeQuote's handling of an
  // empty cleanedLines below.
  if (!Array.isArray(b.lines)) return false;
  if (b.setupChargeIds !== undefined) {
    if (!Array.isArray(b.setupChargeIds) || !b.setupChargeIds.every((id) => typeof id === "string")) {
      return false;
    }
  }
  if (b.depositPercent !== undefined) {
    if (typeof b.depositPercent !== "number" || b.depositPercent <= 0 || b.depositPercent > 100) {
      return false;
    }
  }
  if (b.militaryDiscount !== undefined && typeof b.militaryDiscount !== "boolean") return false;
  if (b.partnerCustomer !== undefined && typeof b.partnerCustomer !== "boolean") return false;
  if (b.taxRatePercent !== undefined) {
    if (typeof b.taxRatePercent !== "number" || b.taxRatePercent < 0 || b.taxRatePercent > 100) {
      return false;
    }
  }
  if (b.miscFees !== undefined) {
    if (
      !Array.isArray(b.miscFees) ||
      !b.miscFees.every((f) => {
        if (typeof f !== "object" || f === null) return false;
        const m = f as Record<string, unknown>;
        if (m.taxable !== undefined && typeof m.taxable !== "boolean") return false;
        if (m.quantity !== undefined && (typeof m.quantity !== "number" || m.quantity <= 0)) return false;
        if (m.description !== undefined && (typeof m.description !== "string" || m.description.length > 4000)) return false;
        return typeof m.label === "string" && m.label !== "" && typeof m.amount === "number" && m.amount > 0;
      })
    ) {
      return false;
    }
  }
  return b.lines.every((line) => {
    if (typeof line !== "object" || line === null) return false;
    const l = line as Record<string, unknown>;
    if (l.customerSupplied === true) {
      if (typeof l.itemDescription !== "string" || !l.itemDescription.trim()) return false;
      if (l.itemType !== undefined && !["apparel", "hat", "other"].includes(l.itemType as string)) return false;
      if (
        l.manualSource !== undefined &&
        !["customer-supplied", "custom"].includes(l.manualSource as string)
      ) {
        return false;
      }
      if (l.brandNameInput !== undefined && typeof l.brandNameInput !== "string") return false;
      if (l.styleNumber !== undefined && typeof l.styleNumber !== "string") return false;
      if (l.colorName !== undefined && typeof l.colorName !== "string") return false;
    } else if (typeof l.styleNumber !== "string" || typeof l.colorName !== "string") {
      return false;
    }
    if (l.taxable !== undefined && typeof l.taxable !== "boolean") return false;
    if (
      l.decorationUnitPriceOverride !== undefined &&
      (typeof l.decorationUnitPriceOverride !== "number" || l.decorationUnitPriceOverride < 0)
    ) {
      return false;
    }
    if (l.personalization !== undefined && (typeof l.personalization !== "string" || l.personalization.length > 500)) {
      return false;
    }
    if (l.decorationName !== undefined && (typeof l.decorationName !== "string" || l.decorationName.length > 60)) {
      return false;
    }
    if (l.lineItem !== undefined && (!Number.isInteger(l.lineItem) || (l.lineItem as number) < 0 || (l.lineItem as number) > 99)) {
      return false;
    }
    if (!Array.isArray(l.sizes)) return false;
    return l.sizes.every((s) => {
      if (typeof s !== "object" || s === null) return false;
      const sz = s as Record<string, unknown>;
      if (typeof sz.size !== "string" || typeof sz.quantity !== "number") return false;
      if (sz.garmentCost !== undefined && typeof sz.garmentCost !== "number") return false;
      if (sz.garmentMarkupPercent !== undefined && typeof sz.garmentMarkupPercent !== "number") return false;
      for (const k of ["garmentCostOverride", "garmentMarkupPercentOverride", "garmentPriceOverride"]) {
        const v = sz[k];
        if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return false;
      }
      if (sz.priceOverride !== undefined) {
        if (typeof sz.priceOverride !== "object" || sz.priceOverride === null) return false;
        const ov = sz.priceOverride as Record<string, unknown>;
        if (!["unitPrice", "total", "discountPercent"].includes(ov.kind as string)) return false;
        if (typeof ov.value !== "number" || ov.value < 0) return false;
      }
      return true;
    });
  });
}

// Applies a size row's manual priceOverride (if any) on top of its
// computed baseUnitPrice (garmentUnitPrice + the line's effective
// decoration unit price) — shared by both the catalog and
// customer-supplied line branches below so the three override kinds
// ("last edit wins" — only one is ever active) behave identically
// everywhere. See QuoteSizeInput.priceOverride.
function applySizeOverride(
  baseUnitPrice: number,
  quantity: number,
  override: QuoteSizeInput["priceOverride"]
): { unitPrice: number; lineTotal: number; isOverridden: boolean; effectiveDiscountPercent?: number } {
  if (!override) {
    const unitPrice = money(baseUnitPrice);
    return { unitPrice, lineTotal: money(unitPrice * quantity), isOverridden: false };
  }
  if (override.kind === "unitPrice") {
    const unitPrice = money(Math.max(0, override.value));
    return { unitPrice, lineTotal: money(unitPrice * quantity), isOverridden: true };
  }
  if (override.kind === "total") {
    const lineTotal = money(Math.max(0, override.value));
    const unitPrice = quantity > 0 ? money(lineTotal / quantity) : 0;
    return { unitPrice, lineTotal, isOverridden: true };
  }
  // discountPercent
  const pct = Math.min(100, Math.max(0, override.value));
  const unitPrice = money(baseUnitPrice * (1 - pct / 100));
  return { unitPrice, lineTotal: money(unitPrice * quantity), isOverridden: true, effectiveDiscountPercent: pct };
}

export function findProductColor(product: Product, colorName: string) {
  const color = product.colors.find((c) => c.colorName === colorName);
  if (!color) {
    throw new QuoteInputError(
      `Style ${product.styleNumber} has no color "${colorName}"`
    );
  }
  return color;
}

export function computeQuote(
  input: QuoteInput,
  productsByStyle: Map<string, Product>,
  decorations: DecorationOption[],
  setupChargeCatalog: SetupChargeType[] = [],
  garmentMarkupBreakpoints: GarmentMarkupBreakpoint[] = []
): ComputedQuote {
  const cleanedLines = input.lines
    .map((line) => ({ ...line, sizes: line.sizes.filter((s) => s.quantity > 0) }))
    .filter((line) => line.sizes.length > 0);

  // An empty quote (no lines yet) is valid — see isValidQuoteInput's comment.
  // It just prices to $0 of garments/decoration; setup charges and misc fees
  // (and tax on whichever of those are taxable) still apply normally.

  // Setup/digitization charges are picked directly for the quote as a whole
  // (e.g. "Digitizing for embroidery", "Logo vectorization") — they are NOT
  // derived from any line's decoration type, so resolve them once against
  // the admin-editable catalog (lib/setup-charges-store.ts).
  const setupCharges: QuoteSetupCharge[] = (input.setupChargeIds ?? []).map((id) => {
    const match = setupChargeCatalog.find((c) => c.id === id);
    if (!match) {
      throw new QuoteInputError(`Unknown setup charge "${id}"`);
    }
    return { id: match.id, label: match.label, price: money(match.price), taxable: match.taxable ?? true };
  });

  const lines: QuoteLineResult[] = cleanedLines.map((line) => {
    const decoration = line.decorationId
      ? decorations.find((d) => d.id === line.decorationId)
      : undefined;
    if (line.decorationId && !decoration) {
      throw new QuoteInputError(`Unknown decoration type "${line.decorationId}"`);
    }

    // The decoration price-break tier uses the COMBINED quantity of every
    // line sharing this decorationId + priceColumnId — the same grouping
    // the builder and PDF show as one numbered line item — so all garments
    // in one group get the same decoration price (5 tees + 15 long sleeves
    // price at the 20-piece tier).
    const groupKey = (l: typeof line) => `${l.decorationId ?? ""}::${l.priceColumnId ?? ""}::${l.lineItem ?? 0}`;
    const lineQty = cleanedLines
      .filter((l) => groupKey(l) === groupKey(line))
      .reduce((sum, l) => sum + l.sizes.reduce((s, z) => s + z.quantity, 0), 0);
    const computedDecorationUnitPrice = money(
      decoration
        ? decoration.quoteRequired
          ? 0
          : getUnitPriceForQuantity(decoration, lineQty, line.priceColumnId)
        : 0
    );
    // See QuoteLineInput.decorationUnitPriceOverride — applies uniformly to
    // every size row below in place of the computed per-unit decoration
    // price, same as computedDecorationUnitPrice would have.
    const decorationUnitPriceOverridden = line.decorationUnitPriceOverride !== undefined;
    const decorationUnitPrice = decorationUnitPriceOverridden
      ? money(Math.max(0, line.decorationUnitPriceOverride!))
      : computedDecorationUnitPrice;

    const priceColumnLabel = line.priceColumnId
      ? decoration?.priceColumns?.find((c) => c.id === line.priceColumnId)?.label
      : undefined;

    // Customer-supplied item: no catalog garment to look up, so the garment
    // price comes from whatever manual cost/markup the admin typed on each
    // size (QuoteSizeInput.garmentCost/garmentMarkupPercent — both default
    // to 0, reproducing the original "no garment charge, decoration only"
    // behavior for a plain "other" item with no price entered) plus the
    // decoration's per-unit price (if any, priced off the combined
    // group quantity — see decorationUnitPrice/lineQty above).
    if (line.customerSupplied) {
      // "customer-supplied" (free) items never carry a garment charge — the
      // customer brought the item in, so no garmentCost/markup ever applies
      // even if a size row has one set from an older save. Only the "custom"
      // flow (the shop's own priced ad-hoc item) uses the typed cost/markup.
      const isCustomPriced = line.manualSource === "custom";

      const sizes: QuoteSizeResult[] = line.sizes.map((s) => {
        const garmentCost = isCustomPriced ? money(s.garmentCost ?? 0) : 0;
        const markupPercent = isCustomPriced ? s.garmentMarkupPercent ?? 0 : 0;
        const garmentUnitPrice = money(garmentCost * (1 + markupPercent / 100));
        const garmentMarkupAmount = money(garmentUnitPrice - garmentCost);
        const computedUnitPrice = money(garmentUnitPrice + decorationUnitPrice);
        const priced = applySizeOverride(computedUnitPrice, s.quantity, s.priceOverride);
        return {
          size: s.size,
          quantity: s.quantity,
          garmentCost,
          garmentMarkupAmount,
          garmentUnitPrice,
          decorationUnitPrice,
          unitPrice: priced.unitPrice,
          lineTotal: priced.lineTotal,
          isOverridden: priced.isOverridden,
          computedUnitPrice,
          effectiveDiscountPercent: priced.effectiveDiscountPercent,
        };
      });

      const quantity = sizes.reduce((sum, s) => sum + s.quantity, 0);
      const subtotal = money(sizes.reduce((sum, s) => sum + s.lineTotal, 0));

      // A "hat" line carries its own free-text brand/style/color (typed by
      // the admin, no catalog lookup) — show those instead of the generic
      // "Customer-supplied item" label so it renders just like a catalog
      // garment card everywhere (Items list, Preview, PDFs). Every "custom"
      // (shop-priced) item shows its own brand/style/color the same way,
      // whatever its itemType — each custom item is its own fully-described
      // product (e.g. a tumbler or koozie), not just a size of one shared
      // description — no "customer-supplied" wording anywhere for these.
      // Only a free, non-hat customer-supplied item keeps the original
      // generic label.
      const isHat = line.itemType === "hat";
      const showIdentity = isHat || isCustomPriced;

      return {
        styleNumber: showIdentity ? (line.styleNumber ?? "") : "",
        brandName: showIdentity
          ? line.brandNameInput?.trim() || (isHat ? "Hat" : "")
          : "Customer-supplied item",
        productName: line.itemDescription ?? "Item",
        colorName: showIdentity ? (line.colorName ?? "") : "",
        customerSupplied: true,
        itemDescription: line.itemDescription,
        itemType: line.itemType,
        manualSource: line.manualSource,
        decorationId: line.decorationId,
        decorationLabel: decoration?.label,
        ...(decoration && line.decorationName?.trim() ? { decorationDisplayName: line.decorationName.trim() } : {}),
        priceColumnId: line.priceColumnId,
        priceColumnLabel,
        personalization: line.personalization?.trim() || undefined,
        ...(line.lineItem ? { lineItem: line.lineItem } : {}),
        sizes,
        quantity,
        subtotal,
        taxable: line.taxable ?? true,
      ...(line.optional ? { optional: true } : {}),
        decorationUnitPriceOverridden,
        computedDecorationUnitPrice,
      };
    }

    const product = productsByStyle.get(line.styleNumber!);
    if (!product) {
      throw new QuoteInputError(`Unknown style number "${line.styleNumber}"`);
    }
    const color = findProductColor(product, line.colorName!);

    const sizes: QuoteSizeResult[] = line.sizes.map((s) => {
      const sizeInfo = color.sizes?.find((sz) => sz.name === s.size);
      const catalogCost = sizeInfo?.price ?? product.basePrice;
      const catalogGarmentUnitPrice = money(applyGarmentMarkup(catalogCost, garmentMarkupBreakpoints));
      const garmentCost = s.garmentCostOverride ?? catalogCost;
      const garmentUnitPrice =
        s.garmentPriceOverride !== undefined
          ? money(s.garmentPriceOverride)
          : s.garmentMarkupPercentOverride !== undefined
            ? money(garmentCost * (1 + s.garmentMarkupPercentOverride / 100))
            : money(applyGarmentMarkup(garmentCost, garmentMarkupBreakpoints));
      const garmentMarkupAmount = money(garmentUnitPrice - garmentCost);
      const garmentMarkupPercent =
        garmentCost > 0 ? Math.round((garmentUnitPrice / garmentCost - 1) * 10000) / 100 : 0;
      const computedUnitPrice = money(garmentUnitPrice + decorationUnitPrice);
      const priced = applySizeOverride(computedUnitPrice, s.quantity, s.priceOverride);
      return {
        size: s.size,
        quantity: s.quantity,
        garmentCost: money(garmentCost),
        garmentMarkupAmount,
        garmentUnitPrice,
        garmentMarkupPercent,
        catalogGarmentCost: money(catalogCost),
        catalogGarmentUnitPrice,
        ...(sizeInfo?.priceSource
          ? {
              costSource:
                s.garmentCostOverride !== undefined || s.garmentPriceOverride !== undefined || s.priceOverride
                  ? ("manual" as const)
                  : sizeInfo.priceSource,
              ...(sizeInfo.priceSavedAt ? { costSavedAt: sizeInfo.priceSavedAt } : {}),
            }
          : {}),
        decorationUnitPrice,
        unitPrice: priced.unitPrice,
        lineTotal: priced.lineTotal,
        isOverridden: priced.isOverridden,
        computedUnitPrice,
        effectiveDiscountPercent: priced.effectiveDiscountPercent,
      };
    });

    const quantity = sizes.reduce((sum, s) => sum + s.quantity, 0);
    const subtotal = money(sizes.reduce((sum, s) => sum + s.lineTotal, 0));

    return {
      styleNumber: product.styleNumber,
      brandName: product.brandName,
      productName: product.productName,
      colorName: color.colorName,
      decorationId: line.decorationId,
      decorationLabel: decoration?.label,
      ...(decoration && line.decorationName?.trim() ? { decorationDisplayName: line.decorationName.trim() } : {}),
      priceColumnId: line.priceColumnId,
      priceColumnLabel,
      personalization: line.personalization?.trim() || undefined,
        ...(line.lineItem ? { lineItem: line.lineItem } : {}),
      sizes,
      quantity,
      subtotal,
      taxable: line.taxable ?? true,
      ...(line.optional ? { optional: true } : {}),
      decorationUnitPriceOverridden,
      computedDecorationUnitPrice,
    };
  });

  // Carry each line's stable id through to the computed result.
  lines.forEach((l, i) => {
    const lineId = cleanedLines[i]?.lineId;
    if (typeof lineId === "string" && lineId) l.lineId = lineId;
  });

  // Ad-hoc miscellaneous fees — see QuoteInput.miscFees. Unlike setup
  // charges, there's no catalog to resolve against; the label/amount typed
  // by the admin is taken as-is (money() just cleans up float noise).
  const miscFees: QuoteMiscFee[] = (input.miscFees ?? []).map((f) => {
    const quantity = f.quantity && f.quantity > 0 ? Math.round(f.quantity) : 1;
    const amount = money(f.amount);
    return {
      label: f.label,
      amount,
      quantity,
      lineTotal: money(amount * quantity),
      taxable: f.taxable ?? true,
      ...(f.description?.trim() ? { description: f.description.trim() } : {}),
    };
  });

  // Optional (alternate) lines are shown but never counted.
  const countedLines = lines.filter((l) => !l.optional);
  const totalQuantity = countedLines.reduce((sum, l) => sum + l.quantity, 0);
  const totalSetupFees = money(setupCharges.reduce((sum, c) => sum + c.price, 0));
  const totalMiscFees = money(miscFees.reduce((sum, f) => sum + f.lineTotal, 0));
  const totalGarmentAndDecoration = money(
    countedLines.reduce((sum, l) => sum + l.sizes.reduce((s, sz) => s + sz.lineTotal, 0), 0)
  );
  const subtotalBeforeTax = money(totalGarmentAndDecoration + totalSetupFees + totalMiscFees);

  // Tax applies only to the portion of the subtotal from items marked
  // taxable (defaults true) — see QuoteInput.taxRatePercent and each
  // line/setupCharge/miscFee's own `taxable` flag above.
  const taxRatePercent = input.taxRatePercent ?? 0;
  const taxableLinesTotal = countedLines.reduce(
    (sum, l) => sum + (l.taxable ? l.sizes.reduce((s, sz) => s + sz.lineTotal, 0) : 0),
    0
  );
  const taxableSetupFees = setupCharges.reduce((sum, c) => sum + (c.taxable ? c.price : 0), 0);
  const taxableMiscFees = miscFees.reduce((sum, f) => sum + (f.taxable ? f.lineTotal : 0), 0);
  const discountFactor = input.militaryDiscount ? MILITARY_DISCOUNT_PERCENT / 100 : 0;
  const discountAmount = money(subtotalBeforeTax * discountFactor);
  const taxableSubtotal = money((taxableLinesTotal + taxableSetupFees + taxableMiscFees) * (1 - discountFactor));
  const taxAmount = money(taxableSubtotal * (taxRatePercent / 100));
  const grandTotal = money(subtotalBeforeTax - discountAmount + taxAmount);

  return {
    customerName: input.customerName,
    customerCompany: input.customerCompany,
    customerEmail: input.customerEmail,
    // Default to today's date in the shop's time zone — toISOString() is UTC,
    // which rolled evening quotes over to tomorrow's date.
    quoteDate: input.quoteDate ?? new Date().toLocaleDateString("en-CA", { timeZone: SHOP_TIME_ZONE }),
    dueDate: input.dueDate,
    ...(input.netTermsDays && input.netTermsDays > 0 ? { netTermsDays: Math.round(input.netTermsDays) } : {}),
    ...(input.hidePaymentLink ? { hidePaymentLink: true } : {}),
    ...(input.showPaymentLink ? { showPaymentLink: true } : {}),
    ...(input.termsBlank && !(input.netTermsDays && input.netTermsDays > 0) ? { termsBlank: true } : {}),
    notes: input.notes,
    ...(input.customerNotes?.trim() ? { customerNotes: input.customerNotes.trim().slice(0, 4000) } : {}),
    lines,
    setupCharges,
    miscFees,
    totalQuantity,
    totalSetupFees,
    totalMiscFees,
    totalGarmentAndDecoration,
    subtotalBeforeTax,
    ...(input.militaryDiscount ? { militaryDiscountPercent: MILITARY_DISCOUNT_PERCENT } : {}),
    discountAmount,
    taxRatePercent,
    taxableSubtotal,
    taxAmount,
    grandTotal,
    depositPercent: input.depositPercent,
  };
}
