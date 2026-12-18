import { NextResponse } from "next/server";
import { isPartnerAuthed } from "@/lib/partner-auth";
import { getQuotes } from "@/lib/quotes-store";
import { PARTNER_CUSTOMER_IDS, PARTNER_ORDER_MAX_AGE_DAYS } from "@/lib/partner-orders";

export const maxDuration = 30;

// GET /api/partner/orders — the partner's own recent orders from JM Media
// (customer = the partner, see lib/partner-orders.ts). Returns only what the
// partner needs to rebuild the order in their own quote builder: garment
// style/color/sizes and digital-print location count. No prices, costs,
// markup, internal notes or other customers' data.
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
            const cat = l.catalogSource ?? "sanmar";
            if (l.customerSupplied || (cat !== "sanmar" && cat !== "ss") || !l.styleNumber) return null;
            const loc = l.decorationId === "digital-print" ? Number(/^loc(\d)$/.exec(l.priceColumnId ?? "loc1")?.[1] ?? 1) : 0;
            return {
              catalogSource: cat as "sanmar" | "ss",
              styleNumber: l.styleNumber,
              colorName: l.colorName ?? "",
              productName: c ? `${c.brandName ?? ""} ${c.productName ?? ""}`.trim() : l.styleNumber,
              locations: Math.min(4, Math.max(0, loc)),
              sizes: l.sizes.filter((s) => s.quantity > 0).map((s) => ({ size: s.size, quantity: s.quantity })),
            };
          })
          .filter((l): l is NonNullable<typeof l> => !!l && l.sizes.length > 0);
        return {
          id: r.id,
          number: r.status === "invoice" ? (r.invoiceNumber ?? r.quoteNumber ?? "") : (r.quoteNumber ?? ""),
          kind: r.status,
          createdAt: r.createdAt,
          notes: (r.input.customerNotes ?? "").slice(0, 500),
          pieces: lines.reduce((n, l) => n + l.sizes.reduce((m, s) => m + s.quantity, 0), 0),
          lines,
        };
      })
      .filter((o) => o.lines.length > 0);
    return NextResponse.json({ orders });
  } catch (err) {
    console.error("GET /api/partner/orders failed", err);
    return NextResponse.json({ error: "Couldn't load orders right now" }, { status: 500 });
  }
}
