import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { getDecorationTypes } from "@/lib/decoration-types-store";
import { getSetupCharges } from "@/lib/setup-charges-store";
import { getGarmentMarkupSettings } from "@/lib/garment-markup-store";
import { computeQuote, isValidQuoteInput, QuoteInputError } from "@/lib/quote";
import { createQuote, createInvoice, createOrder, getQuotes, QuoteDuplicatePendingError } from "@/lib/quotes-store";
import { loadQuoteProducts } from "@/lib/quote-products";
import { isPersistent } from "@/lib/pricing-store";

// Admin-only: saved quotes live here so they persist on the site instead of
// only existing for as long as the builder tab stays open. GET lists every
// saved quote/invoice (newest first); POST computes pricing from the given
// input (same engine as /api/admin/quote) and persists the result.
export async function GET(req: NextRequest) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Orders have their own section (/admin/orders) and stay out of the
  // classic Quotes/Invoices lists.
  const includeOrders = req.nextUrl.searchParams.get("orders") === "1";
  const quotes = (await getQuotes()).filter((q) => includeOrders || !q.order);
  return NextResponse.json({ quotes, persistent: isPersistent() });
}

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const body = await req.json().catch(() => null);
  if (!isValidQuoteInput(body)) {
    return NextResponse.json({ error: "Invalid quote input" }, { status: 400 });
  }

  try {
    const [productsByStyle, decorations, setupCharges, garmentMarkup] = await Promise.all([
      loadQuoteProducts(body.lines),
      getDecorationTypes(),
      getSetupCharges(),
      getGarmentMarkupSettings(),
    ]);

    const computed = computeQuote(body, productsByStyle, decorations, setupCharges, garmentMarkup.breakpoints);
    // Optional "kind": "invoice" in the request body (not part of QuoteInput
    // itself — isValidQuoteInput ignores unknown fields) lets the admin's
    // "+ New invoice" button create a record that starts life as an invoice
    // directly, instead of always starting as a quote (the default, and the
    // only option before quotes/invoices became separate linkable records).
    const rawKind = (body as { kind?: unknown }).kind;
    const kind = rawKind === "invoice" ? "invoice" : rawKind === "order" ? "order" : "quote";
    // Optional "dedupeKey" (also outside QuoteInput): the inbox watcher sends
    // "email:<inbox>:<messageId>" so a retry returns the first quote instead
    // of saving a second copy.
    const rawKey = (body as { dedupeKey?: unknown }).dedupeKey;
    const dedupeKey = typeof rawKey === "string" && rawKey.trim() ? rawKey.trim().slice(0, 300) : undefined;
    const { record, persisted, duplicateOf } =
      kind === "order"
        ? await createOrder(body, computed)
        : kind === "invoice"
        ? await createInvoice(body, computed, dedupeKey)
        : await createQuote(body, computed, dedupeKey, {
            // Optional "potential": true (outside QuoteInput) — save as a
            // Potential Quote (no QT number, not in the Quotes list) for
            // Jhairson to accept later. The inbox watcher always sends it.
            potential: (body as { potential?: unknown }).potential === true,
          });
    return NextResponse.json({ ok: true, record, persisted, ...(duplicateOf ? { duplicate: true } : {}) });
  } catch (err) {
    if (err instanceof QuoteDuplicatePendingError) {
      return NextResponse.json({ error: err.message, duplicate: true, existingId: err.existingId }, { status: 409 });
    }
    if (err instanceof QuoteInputError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error("POST /api/admin/quotes failed", err);
    return NextResponse.json({ error: "Failed to save quote" }, { status: 500 });
  }
}
