import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { v4 as uuid } from "uuid";
import { isAdminAuthed } from "@/lib/admin-auth";
import { loadLineMockups } from "@/lib/mockup-links";
import { renderQuotePdf, QuotePdfMode } from "@/lib/quote-pdf";
import { addOrderSentDoc, getQuote } from "@/lib/quotes-store";
import { unconfirmedSanmarCosts, unconfirmedCostMessage } from "@/lib/price-check";
import { sendQuoteDocumentEmail, isReceiptEmailConfigured } from "@/lib/email";

export const runtime = "nodejs";

// Loose email format check — same as every other email entry point in the
// app (app/api/pay/[id]/route.ts, components/InvoicePayClient.tsx).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Admin-only: "Send to customer" — emails the same PDF the admin can
// download (rendered fresh from the record's stored pricing snapshot, same
// as app/api/admin/quotes/[id]/pdf/route.ts) to one or more addresses the
// admin supplies. Quote mode for a "quote" record, invoice mode for a
// converted "invoice" record — mirrors the mode logic in the PDF route so
// a sent email always matches what "Download PDF" would produce. Email only
// for now (see lib/email.ts's SendQuoteDocumentEmail comment) — SMS is a
// planned follow-up, not wired up yet.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isReceiptEmailConfigured()) {
    return NextResponse.json(
      { error: "Email isn't configured yet on this deployment (RESEND_API_KEY is not set)." },
      { status: 503 }
    );
  }

  const { id } = await params;
  const record = await getQuote(id);
  if (!record) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }
  const unconfirmed = unconfirmedSanmarCosts(record.computed);
  if (unconfirmed.length) {
    return NextResponse.json({ error: unconfirmedCostMessage(unconfirmed), unconfirmed }, { status: 409 });
  }

  const body = await req.json().catch(() => null);
  const rawEmails = body?.emails;
  if (!Array.isArray(rawEmails) || rawEmails.length === 0) {
    return NextResponse.json({ error: "Add at least one email address." }, { status: 400 });
  }
  const emails = [...new Set(rawEmails.map((e) => String(e).trim().toLowerCase()))];
  const invalid = emails.find((e) => !EMAIL_RE.test(e));
  if (invalid) {
    return NextResponse.json({ error: `"${invalid}" doesn't look like a valid email address.` }, { status: 400 });
  }

  // Orders print either view: body.doc picks the quote or the invoice
  // (default: the quote while it's still at the Quote stage).
  const asInvoice = record.order
    ? body?.doc === "invoice" || (body?.doc !== "quote" && record.order.stage !== "quote")
    : record.status === "invoice";
  const mode: QuotePdfMode = asInvoice ? "invoice" : "customer";
  const label = asInvoice ? `Invoice ${record.invoiceNumber ?? ""}`.trim() : `Quote ${record.quoteNumber ?? ""}`.trim();

  try {
    const pdfBuffer = await renderQuotePdf(record.computed, mode, {
      lineMockups: await loadLineMockups(record, "customer"),
      invoiceNumber: record.invoiceNumber,
      invoiceStatus: record.invoiceStatus,
      paymentLinkUrl: record.paymentLinkUrl,
      payPageUrl: `${req.nextUrl.origin}/pay/${record.id}`,
      amountPaid: record.amountPaid,
      quoteNumber: record.quoteNumber,
    });

    const fileNameSafe = (record.computed.customerName || "quote").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
    const filePrefix = asInvoice ? (record.invoiceNumber ?? "invoice") : record.order ? (record.quoteNumber ?? "quote") : "quote";

    await sendQuoteDocumentEmail({
      to: emails,
      kind: asInvoice ? "invoice" : "quote",
      label: label || (asInvoice ? "your invoice" : "your quote"),
      customerName: record.computed.customerName,
      customerCompany: record.computed.customerCompany,
      grandTotal: record.computed.grandTotal,
      // Quotes only get the pay link when "Show payment link" is on;
      // invoices get it while unpaid unless it's hidden.
      payPageUrl:
        asInvoice
          ? record.invoiceStatus === "paid" || record.computed.hidePaymentLink
            ? undefined
            : `${req.nextUrl.origin}/pay/${record.id}`
          : record.computed.showPaymentLink
            ? `${req.nextUrl.origin}/pay/${record.id}`
            : undefined,
      pdf: {
        filename: `${filePrefix}-${fileNameSafe}-${record.computed.quoteDate}.pdf`,
        content: pdfBuffer,
      },
    });

    // Orders keep a copy of exactly what was emailed.
    if (record.order) {
      const entryId = uuid();
      let blobUrl: string | undefined;
      if (process.env.BLOB_READ_WRITE_TOKEN) {
        try {
          const saved = await put(`orders/sent/${record.id}/${entryId}.pdf`, pdfBuffer, {
            access: "private",
            addRandomSuffix: false,
            contentType: "application/pdf",
          });
          blobUrl = saved.url;
        } catch (err) {
          console.error("send: couldn't keep a copy of the sent PDF", err);
        }
      }
      await addOrderSentDoc(record.id, {
        id: entryId,
        doc: asInvoice ? "invoice" : "quote",
        to: emails,
        sentAt: new Date().toISOString(),
        ...(blobUrl ? { blobUrl } : {}),
      });
    }

    return NextResponse.json({ ok: true, sentTo: emails });
  } catch (err) {
    console.error("POST /api/admin/quotes/[id]/send failed", err);
    const message = err instanceof Error ? err.message : "Failed to send email";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
