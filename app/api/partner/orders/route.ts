import { NextResponse } from "next/server";
import { isPartnerAuthed } from "@/lib/partner-auth";
import { getQuotes } from "@/lib/quotes-store";
import { PARTNER_CUSTOMER_IDS, PARTNER_ORDER_MAX_AGE_DAYS } from "@/lib/partner-orders";

export const maxDuration = 30;

const money = (n: number) => Math.round(n * 100) / 100;

// GET /api/partner/orders — the partner's own recent quotes/invoices from JM
// Media (customer = the partner, see lib/partner-orders.ts), with the prices
// JM charged the partner on them, so the partner can add their own markup on
// top for their customer. Returns only what is printed on the partner's own
// invoice: items, sizes, per-size unit prices, setup charges and fees. Never
// garment cost, JM's markup, internal notes or other customers' data.
//
// Each line also keeps the older re-price fields (catalogSource, styleNumber,
// colorName, locations) so an older partner build that re-prices live still
// works.
export async function GET() {
  if (!(await isPartnerAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const cutoff = Date.now() - PARTNER_ORDER_MAX_AGE_DAYS * 86_400_000;
    const all = await getQuotes();
    const orders = all
      .filter((r) => !r.potential && !r.archivedAt && r.input.customerId && PARTNER_CUSTOMER_IDS.has(r.input.customerId))
      .filter((r) => new Date(r.createdAt).getTime() >= cutoff)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 30)
      .map((r) => {
        const lines = r.input.lines
          .map((l, i) => {
            const c = r.computed.lines[i];
            if (!c || c.optional) return null;
            const cat = l.catalogSource ?? "sanmar";
            const isCatalog = !l.customerSupplied && (cat === "sanmar" || cat === "ss") && !!l.styleNumber;
            const loc = l.decorationId === "digital-print" ? Number(/^loc(\d)$/.exec(l.priceColumnId ?? "loc1")?.[1] ?? 1) : 0;
            const sizes = c.sizes
              .filter((s) => s.quantity > 0)
              .map((s) => ({ size: s.size, quantity: s.quantity, unitPrice: money(s.unitPrice) }));
            if (!sizes.length) return null;
            const title = c.customerSupplied
              ? c.itemDescription || "Customer-supplied item"
              : `${c.brandName ?? ""} ${c.productName ?? ""}`.trim() || c.itemDescription || l.styleNumber || "Item";
            const decoName = c.decorationDisplayName || c.decorationLabel || "";
            const decorationLabel = decoName
              ? c.decorationDisplayName
                ? decoName
                : [decoName, c.priceColumnLabel].filter(Boolean).join(" · ")
              : "";
            return {
              catalogSource: (isCatalog ? cat : "sanmar") as "sanmar" | "ss",
              catalog: isCatalog,
              styleNumber: isCatalog ? (l.styleNumber ?? "") : "",
              colorName: isCatalog ? (l.colorName ?? "") : "",
              productName: title,
              locations: Math.min(4, Math.max(0, loc)),
              decorationLabel,
              personalization: c.personalization || undefined,
              sizes,
            };
          })
          .filter((l): l is NonNullable<typeof l> => !!l);
        const extras = [
          ...r.computed.setupCharges.map((s) => ({ label: s.label, amount: money(s.price) })),
          ...r.computed.miscFees.map((f) => ({
            label: f.quantity > 1 ? `${f.label} (x${f.quantity})` : f.label,
            amount: money(f.lineTotal),
          })),
        ].filter((x) => x.amount !== 0);
        return {
          id: r.id,
          number: r.status === "invoice" ? (r.invoiceNumber ?? r.quoteNumber ?? "") : (r.quoteNumber ?? ""),
          kind: r.status,
          createdAt: r.createdAt,
          notes: (r.input.customerNotes ?? "").slice(0, 500),
          pieces: lines.reduce((n, l) => n + l.sizes.reduce((m, s) => m + s.quantity, 0), 0),
          lines,
          extras,
          discount: money(r.computed.discountAmount ?? 0),
          // What JM charged the partner before tax (after any discount).
          subtotal: money((r.computed.subtotalBeforeTax ?? 0) - (r.computed.discountAmount ?? 0)),
        };
      })
      .filter((o) => o.lines.length > 0);
    return NextResponse.json({ orders });
  } catch (err) {
    console.error("GET /api/partner/orders failed", err);
    return NextResponse.json({ error: "Couldn't load orders right now" }, { status: 500 });
  }
}
