// ---------------------------------------------------------------------------
// Renders a ComputedQuote (see lib/quote.ts) as a PDF using pdfkit — a pure
// JS PDF library with no headless-browser dependency, so it runs fine in a
// Vercel serverless function.
//
// Four render modes:
//   - "customer": the document meant to go out to the customer. Shows only
//     the final per-unit sell price and line totals — never the underlying
//     garment cost, so margin isn't exposed.
//   - "internal": the company-side copy. Same numbers, plus raw garment
//     COST, garment MARKUP, and DECORATION columns so staff can see the
//     complete breakdown behind the sell price. Clearly labeled so it's
//     never mistaken for the customer copy.
//   - "work-order": for production staff. No pricing anywhere — just which
//     garments, sizes, quantities, and decoration methods are needed, so it
//     can be handed to the floor without exposing any dollar figures.
//   - "invoice": a saved quote (see lib/quotes-store.ts) that's been
//     converted to a bill. Same pricing as "customer", but framed as a bill
//     — "BILL TO", an invoice number, a payment-status banner, and "Amount
//     Due" instead of "Grand Total".
// ---------------------------------------------------------------------------

import PDFDocument from "pdfkit";
import QRCode from "qrcode";
import { PDFDocument as PdfLibDocument } from "pdf-lib";
import sharp from "sharp";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ComputedQuote, SHOP_TIME_ZONE } from "./quote";
import { InvoicePaymentStatus } from "./quotes-store";
import { getBrandSettings } from "./pricing-store";

const NAVY = "#292e45";
const ACCENT_FOR_OPTION = "#b45309"; // amber — "Option" line totals
const RED = "#cd2229";
const GREEN = "#1a7f37";
const CREAM = "#f7f5f1";
const GRAY = "#666666";
const BORDER = "#c7c2b8";
// Light gray-cream bar/box background used by the letterhead's info bar,
// the ordered-by/contact box, and the totals box — matches the shaded
// boxes in the "ShopBox"-style reference invoice layout this file's
// renderQuotePdf header/footer/totals are modeled on.
const BAR_BG = "#eeece5";

// ---------------------------------------------------------------------------
// Letterhead — company info (left) + logo (right), shared by every PDF this
// module renders (quote/invoice, payment receipt, job-folder extras) so they
// all read as one consistent branded document set.
// ---------------------------------------------------------------------------
const COMPANY_NAME = "JM Digital Media LLC";
const COMPANY_ADDRESS = "815 2nd St Rosenberg, TX 77471-2505";
export const CHECK_PAYABLE_TO = "JM Digital Media LLC";
export const CHECK_MAIL_TO = "815 2nd St, Rosenberg, TX 77471-2505";
// Zelle — payments go to this email. ZELLE_PAY_URL is the same link Zelle's
// own QR codes use (enroll.zellepay.com/qr-codes?data=<base64 JSON>): a bank
// app scanning it opens a payment to this recipient; tapped on a computer
// it opens Zelle's page showing who to pay.
export const ZELLE_EMAIL = "inbox@buyjmmedia.com";
export const ZELLE_NAME = "JM DIGITAL MEDIA LLC";
// Exact link from JM Media's own Zelle QR code (decoded from the bank app).
export const ZELLE_PAY_URL =
  "https://enroll.zellepay.com/qr-codes?data=ewogICJuYW1lIiA6ICJKTSBESUdJVEFMIE1FRElBIExMQyIsCiAgImFjdGlvbiIgOiAicGF5bWVudCIsCiAgInRva2VuIiA6ICJpbmJveEBidXlqbW1lZGlhLmNvbSIKfQ==";
const COMPANY_EMAIL = "purchasing@buyjmmedia.com";
const COMPANY_PHONE = "(281) 344-1772";
const COMPANY_WEBSITE = "www.buyjmmedia.com";

// Fetches the admin-uploaded logo (same private Vercel Blob /api/logo
// streams from — see lib/pricing-store.ts's BrandSettings/publicLogoUrl),
// falling back to the bundled placeholder file when nothing's uploaded yet
// or the fetch fails. Downsized with sharp since the uploaded original can
// be several thousand pixels wide (fine for a web <img>, wasteful to embed
// at full resolution in a PDF). SVG uploads are skipped — pdfkit's
// doc.image() can't embed them — rather than rendering with no logo at all
// callers still fall back to the static file in that case... actually a
// skipped SVG just means no logo image this render; that's acceptable
// since SVG uploads aren't common via the admin's PNG/JPG/WebP/SVG picker.
// Cached at module scope for the lifetime of a warm serverless instance —
// the logo changes rarely, so re-fetching/re-resizing on every PDF is
// wasted work.
let cachedLogoBuffer: Promise<Buffer | null> | null = null;

export async function loadLogoBuffer(): Promise<Buffer | null> {
  if (cachedLogoBuffer) return cachedLogoBuffer;
  cachedLogoBuffer = (async () => {
    let raw: Buffer | null = null;
    try {
      const brand = await getBrandSettings();
      if (brand.logoUrl) {
        const res = await fetch(brand.logoUrl, {
          cache: "no-store",
          headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
        });
        if (res.ok) raw = Buffer.from(await res.arrayBuffer());
        else console.error(`quote-pdf: uploaded logo fetch returned ${res.status}`);
      }
    } catch (err) {
      console.error("quote-pdf: failed to fetch uploaded logo", err);
    }
    if (!raw) {
      try {
        raw = await fs.readFile(path.join(process.cwd(), "public", "brand", "jm-logo.png"));
      } catch (err) {
        console.error("quote-pdf: failed to read fallback logo file", err);
        return null;
      }
    }
    const looksLikeSvg =
      raw.slice(0, 5).toString("utf8").trim().startsWith("<?xml") ||
      raw.slice(0, 4).toString("utf8").trim().startsWith("<svg");
    if (looksLikeSvg) return null;
    try {
      return await sharp(raw).resize({ width: 300, height: 300, fit: "inside" }).png().toBuffer();
    } catch (err) {
      console.error("quote-pdf: failed to resize logo, embedding original bytes", err);
      return raw;
    }
  })();
  return cachedLogoBuffer;
}

// Company block on the left, logo flush right — returns the y position
// where it's safe to continue drawing (the lower of the two columns'
// bottoms).
function drawCompanyBlock(
  doc: PDFKit.PDFDocument,
  left: number,
  pageWidth: number,
  logoBuffer: Buffer | null
): number {
  const topY = doc.y;
  const textWidth = pageWidth - 100;
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(14).text(COMPANY_NAME, left, topY, { width: textWidth });
  doc.fillColor(GRAY).font("Helvetica").fontSize(8.5);
  doc.text(COMPANY_ADDRESS, left, doc.y + 2, { width: textWidth });
  doc.text(COMPANY_EMAIL, left, doc.y, { width: textWidth });
  doc.text(COMPANY_PHONE, left, doc.y, { width: textWidth });
  doc.moveDown(0.5);
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(8.5).text(COMPANY_WEBSITE, left, doc.y, { width: textWidth });
  const leftBottom = doc.y;

  const logoSize = 72;
  if (logoBuffer) {
    try {
      doc.image(logoBuffer, left + pageWidth - logoSize, topY, { fit: [logoSize, logoSize], align: "center", valign: "center" });
    } catch (err) {
      console.error("quote-pdf: failed to embed logo image", err);
    }
  }
  return Math.max(leftBottom, topY + logoSize);
}

// Big document-type heading + a light-gray 3-column info bar underneath
// (date / terms / document number, mode-dependent) — the "Invoice 1655"
// heading-plus-metadata-bar pattern from the reference layout.
function drawTitleBar(
  doc: PDFKit.PDFDocument,
  left: number,
  pageWidth: number,
  title: string,
  // subLabel/subValue stack a second label+value underneath a column's
  // main one, in the same column slot — used for "Due Date" underneath
  // "Invoice Date" (see the invoice barColumns below) rather than as its
  // own separate column.
  columns: { label: string; value: string; subLabel?: string; subValue?: string }[]
): void {
  doc.moveDown(0.9);
  doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(22).text(title, left, doc.y, { width: pageWidth });
  doc.moveDown(0.5);

  const hasSubRow = columns.some((col) => col.subLabel);
  const barY = doc.y;
  const barH = hasSubRow ? 58 : 34;
  doc.rect(left, barY, pageWidth, barH).fill(BAR_BG);
  const colW = pageWidth / columns.length;
  columns.forEach((col, i) => {
    const cx = left + i * colW;
    if (i > 0) {
      doc.strokeColor(BORDER).lineWidth(0.5).moveTo(cx, barY + 6).lineTo(cx, barY + barH - 6).stroke();
    }
    doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7).text(col.label.toUpperCase(), cx + 10, barY + 6, { width: colW - 20 });
    doc.fillColor(NAVY).font("Helvetica").fontSize(9.5).text(col.value, cx + 10, barY + 17, { width: colW - 20 });
    if (col.subLabel) {
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7).text(col.subLabel.toUpperCase(), cx + 10, barY + 32, { width: colW - 20 });
      doc.fillColor(NAVY).font("Helvetica").fontSize(9.5).text(col.subValue ?? "", cx + 10, barY + 43, { width: colW - 20 });
    }
  });
  doc.y = barY + barH;
  doc.moveDown(0.7);
}

// A filled, rounded button whose entire rectangle is one link annotation —
// used for the "Pay online" / "Pay deposit online" call to action instead
// of an inline underlined text link. A text link's clickable area is only
// as big as the rendered glyphs themselves (worse once a long URL wraps
// across lines, or inside a continued:true chain, where some PDF
// viewers mis-place the annotation box relative to the visible text) —
// easy to miss on a phone screen, which is exactly the "QR code works,
// the link doesn't" complaint this replaces. A single explicit
// doc.link(x, y, w, h, url) over a generously sized button is the same
// trick already used for the QR code image below, just applied to the
// text call to action too.
function drawPayButton(doc: PDFKit.PDFDocument, x: number, y: number, label: string, url: string): number {
  const buttonW = 230;
  const buttonH = 34;
  doc.roundedRect(x, y, buttonW, buttonH, 5).fill(NAVY);
  doc
    .fillColor("#ffffff")
    .font("Helvetica-Bold")
    .fontSize(11)
    .text(label, x, y + 11, { width: buttonW, align: "center" });
  doc.link(x, y, buttonW, buttonH, url);
  return y + buttonH;
}

// Boxed, bordered two-column block (ordered-by / contact info) that
// replaces the old plain-text "PREPARED FOR"/"BILL TO"/"ORDER FOR" line.
// Returns without drawing anything if both columns are empty.
function drawOrderedByBox(
  doc: PDFKit.PDFDocument,
  left: number,
  pageWidth: number,
  labelLeft: string,
  labelRight: string,
  leftLines: string[],
  rightLines: string[]
): void {
  if (leftLines.length === 0 && rightLines.length === 0) return;
  const boxTop = doc.y;
  const colW = pageWidth / 2;

  doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(8).text(labelLeft.toUpperCase(), left + 10, boxTop + 8, { width: colW - 30 });
  doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(8).text(labelRight.toUpperCase(), left + colW + 10, boxTop + 8, { width: colW - 30 });

  doc.fillColor(NAVY).font("Helvetica").fontSize(9.5);
  let ly = boxTop + 20;
  for (const line of leftLines) {
    doc.text(line, left + 10, ly, { width: colW - 30 });
    ly = doc.y;
  }
  let ry = boxTop + 20;
  for (const line of rightLines) {
    doc.text(line, left + colW + 10, ry, { width: colW - 30 });
    ry = doc.y;
  }

  const boxBottom = Math.max(ly, ry) + 10;
  doc.strokeColor(BORDER).lineWidth(0.75);
  doc.rect(left, boxTop, pageWidth, boxBottom - boxTop).stroke();
  doc.moveTo(left + colW, boxTop).lineTo(left + colW, boxBottom).stroke();
  doc.y = boxBottom;
  doc.moveDown(0.7);
}

export type QuotePdfMode = "customer" | "internal" | "work-order" | "invoice";

export type InvoiceMeta = {
  invoiceNumber?: string;
  invoiceStatus?: InvoicePaymentStatus;
  // Legacy Square-hosted "Pay online" checkout link
  // (lib/square-payment-links.ts) — no longer created by the admin UI and no
  // longer rendered on the PDF (see payPageUrl below, and
  // lib/quotes-store.ts's comment on QuoteRecord.paymentLinkUrl). Kept in
  // this type only so old callers/snapshots that still pass it don't error.
  paymentLinkUrl?: string;
  // The site's own permanent, branded pay page (/pay/[id]) — always
  // computable for ANY record, quote or invoice, regardless of whether a
  // deposit amount has ever been set, and always reflects the record's
  // current total/line items/balance since the page reads it fresh on
  // every load. This is what's rendered as the clickable "Pay online" (or
  // "Pay deposit online" for a plain quote) line + QR code on the PDF, once
  // the record isn't already paid off in full.
  payPageUrl?: string;
  // Running total already collected (dollars) — see lib/quotes-store.ts's
  // QuoteRecord.amountPaid. Used to show "Paid to date" / "Balance
  // remaining" instead of (or alongside) the flat deposit/balance split
  // from quote.depositPercent, once a payment has actually come in.
  amountPaid?: number;
  // The record's human-readable quote number (see lib/quotes-store.ts's
  // QuoteRecord.quoteNumber) — shown as "Quote #: ..." on a non-invoice PDF,
  // the same way invoiceNumber shows as "Invoice #: ..." on an invoice one.
  quoteNumber?: string;
  // Job-folder mock-ups linked to lines (lineId -> images), drawn under the
  // first line each one is linked to. See lib/mockup-links.ts.
  lineMockups?: Record<string, { id: string; buffer: Buffer; location?: string }[]>;
  // Work order only: job-folder mock-ups not linked to any line, drawn in
  // their own "MOCK-UPS" section after the line items.
  unlinkedMockups?: { id: string; buffer: Buffer; location?: string }[];
  // Work order split by decoration type: which section this copy covers,
  // e.g. "Embroidery". Shown in the title bar.
  workOrderSection?: string;
};

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

// An item's description can span several lines: the first line is its name,
// the rest are extra details shown underneath (e.g. "466 Poncho shirts").
function descriptionDetails(productName: string | undefined): string[] {
  return (productName ?? "")
    .split("\n")
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean);
}

// Item heading: brand + the first line of the name. Skips the generic
// "Customer-supplied item" brand when the name already says so.
function lineTitle(line: { brandName?: string; productName?: string }): string {
  const name = (line.productName ?? "").split("\n")[0].trim();
  const brand = (line.brandName ?? "").trim();
  if (brand && name.toLowerCase().includes(brand.toLowerCase())) return name;
  if (brand.toLowerCase() === "customer-supplied item" && /customer[- ]supplied/i.test(name)) return name;
  return [brand, name].filter(Boolean).join(" ") || name;
}

export async function renderQuotePdf(
  quote: ComputedQuote,
  mode: QuotePdfMode = "customer",
  invoiceMeta?: InvoiceMeta
): Promise<Buffer> {
  // Which link (if any) this PDF should show as a clickable "Pay online"
  // line plus a scannable QR code: this site's own permanent, branded pay
  // page (payPageUrl) — same URL for a plain quote's pre-invoice deposit as
  // for a converted invoice's balance, which supports both (see
  // app/api/pay/[id]/route.ts). Hidden once the record is fully paid off
  // (an "invoice" PDF already has invoiceStatus to check; any other mode
  // falls back to comparing amountPaid against the quote's own grandTotal).
  const paidInFull =
    mode === "invoice"
      ? invoiceMeta?.invoiceStatus === "paid"
      : (invoiceMeta?.amountPaid ?? 0) >= quote.grandTotal - 0.005;
  // A plain quote only advertises the pay page when showPaymentLink is on
  // (off by default); invoices show it while unpaid unless hidePaymentLink.
  const quoteLinkOff = mode !== "invoice" && !quote.showPaymentLink;
  const linkForPdf = paidInFull || quote.hidePaymentLink || quoteLinkOff ? undefined : invoiceMeta?.payPageUrl;
  const netTerms = quote.netTermsDays ? `Net ${quote.netTermsDays}` : undefined;

  // Generated up front (QRCode.toBuffer is async; pdfkit's drawing calls
  // below are not) so the PNG bytes are ready by the time doc.image() needs
  // them. Scannable on a phone — points straight at the same "Pay online"
  // link already rendered as text. Failing to generate it (should be rare)
  // just means the PDF ships without the QR code, not without the link.
  const paymentQrPng = linkForPdf
    ? await QRCode.toBuffer(linkForPdf, {
        type: "png",
        margin: 1,
        width: 240,
        color: { dark: NAVY, light: "#ffffff" },
      }).catch((err) => {
        console.error("renderQuotePdf: failed to generate payment QR code", err);
        return null;
      })
    : null;
  const zelleQrPng =
    mode === "invoice" && invoiceMeta?.invoiceStatus !== "paid"
      ? await QRCode.toBuffer(ZELLE_PAY_URL, {
          type: "png",
          margin: 1,
          scale: 8, // whole pixels per module keeps it crisp when scaled down
          errorCorrectionLevel: "L",
          color: { dark: "#2b0f66", light: "#ffffff" },
        }).catch(() => null)
      : null;

  const logoBuffer = await loadLogoBuffer();

  return new Promise((resolve, reject) => {
    const internal = mode === "internal";
    const workOrder = mode === "work-order";
    const invoice = mode === "invoice";
    const showPricing = !workOrder;
    const showCostColumns = internal;

    const doc = new PDFDocument({ size: "LETTER", margin: 50, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;

    // --- Header / letterhead ---------------------------------------------
    doc.y = 50;
    drawCompanyBlock(doc, left, pageWidth, logoBuffer);

    const isPartialDeposit = !netTerms && Boolean(quote.depositPercent && quote.depositPercent < 100);
    const titleText = internal
      ? `Internal Quote${invoiceMeta?.quoteNumber ? ` ${invoiceMeta.quoteNumber}` : ""}`
      : workOrder
        ? `Work Order${invoiceMeta?.quoteNumber ? ` ${invoiceMeta.quoteNumber}` : ""}${invoiceMeta?.workOrderSection ? ` — ${invoiceMeta.workOrderSection}` : ""}`
        : invoice
          ? `Invoice${invoiceMeta?.invoiceNumber ? ` ${invoiceMeta.invoiceNumber}` : ""}`
          : `Quote${invoiceMeta?.quoteNumber ? ` ${invoiceMeta.quoteNumber}` : ""}`;

    const barColumns = workOrder
      ? [
          { label: "Order Date", value: formatDate(quote.quoteDate) },
          // Production needs the due date front and center; fall back to the
          // old "Status: Production" slot when none has been set.
          quote.dueDate
            ? { label: "Due Date", value: formatDate(quote.dueDate) }
            : { label: "Status", value: "Production" },
          { label: "Order #", value: invoiceMeta?.quoteNumber || invoiceMeta?.invoiceNumber || "—" },
        ]
      : invoice
        ? [
            {
              label: "Invoice Date",
              value: formatDate(quote.quoteDate),
              // Due date (lib/quote.ts's QuoteInput.dueDate, admin-set on
              // invoices only) stacks right under the invoice date in this
              // same column instead of overriding the generic "Terms" text
              // below — only shown once the admin has actually set one.
              ...(quote.dueDate ? { subLabel: "Due Date", subValue: formatDate(quote.dueDate) } : {}),
            },
            {
              label: "Terms",
              value:
                invoiceMeta?.invoiceStatus === "paid"
                  ? "Paid"
                  : invoiceMeta?.invoiceStatus === "partially_paid"
                    ? "Balance due"
                    : netTerms
                      ? netTerms
                      : isPartialDeposit
                        ? `${quote.depositPercent}% deposit`
                        : "Due on receipt",
            },
            { label: "Invoice #", value: invoiceMeta?.invoiceNumber || "—" },
          ]
        : [
            {
              label: "Quote Date",
              value: formatDate(quote.quoteDate),
              ...(quote.dueDate ? { subLabel: "Due Date", subValue: formatDate(quote.dueDate) } : {}),
            },
            {
              label: "Terms",
              value: quote.termsBlank
                ? "—"
                : (netTerms ?? (isPartialDeposit ? `${quote.depositPercent}% deposit` : "Due in full")),
            },
            { label: "Quote #", value: invoiceMeta?.quoteNumber || "—" },
          ];

    drawTitleBar(doc, left, pageWidth, titleText, barColumns);

    // --- Ordered by / contact info ----------------------------------------
    const identityLine =
      quote.customerName && quote.customerCompany
        ? `${quote.customerName}(${quote.customerCompany})`
        : quote.customerName || quote.customerCompany || "";
    const orderedByLines = identityLine ? [identityLine] : [];
    const contactLines = identityLine ? [identityLine] : [];
    if (!workOrder && quote.customerEmail) contactLines.push(quote.customerEmail);

    drawOrderedByBox(
      doc,
      left,
      pageWidth,
      workOrder ? "ORDER FOR" : invoice ? "BILL TO" : "ORDERED BY",
      "CONTACT INFO",
      orderedByLines,
      contactLines
    );

    if (internal || workOrder) {
      const bannerText = internal
        ? "INTERNAL USE ONLY — includes garment cost. Do not send to customer."
        : "PRODUCTION COPY";
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);
      const bannerY = doc.y;
      doc.rect(left, bannerY, pageWidth, 20).fill(internal ? RED : NAVY);
      doc.fillColor("#ffffff").text(bannerText, left, bannerY + 5, {
        width: pageWidth,
        align: "center",
      });
      doc.y = bannerY + 20;
      doc.moveDown(0.6);
    } else if (invoice && invoiceMeta?.invoiceStatus) {
      // No full-width colored "UNPAID"/"PAID" banner here anymore — see the
      // quiet "Status: ... · Paid: ..." line printed just under the totals
      // box below instead. `paid` still gates whether the Pay Online
      // button + QR code show (no point pushing a customer to pay what's
      // already settled).
      const paid = invoiceMeta.invoiceStatus === "paid";

      if (invoiceMeta?.payPageUrl && !paid && !quote.hidePaymentLink) {
        const buttonBottom = drawPayButton(doc, left, doc.y, "PAY ONLINE", invoiceMeta.payPageUrl);
        // The raw URL isn't printed — the button and the QR code both link
        // to the same pay page.
        doc.y = buttonBottom + 10;

        if (paymentQrPng) {
          const qrSize = 72;
          const qrY = doc.y;
          doc.image(paymentQrPng, left, qrY, { width: qrSize, height: qrSize });
          // Make the whole QR image clickable too, not just scannable.
          doc.link(left, qrY, qrSize, qrSize, invoiceMeta.payPageUrl);
          doc
            .fillColor(GRAY)
            .font("Helvetica")
            .fontSize(7.5)
            .text("Scan to pay", left, qrY + qrSize + 3, { width: qrSize, align: "center" });
          doc.y = qrY + qrSize + 14;
        }
        doc.moveDown(0.3);
      }
    } else if (!workOrder && !internal && linkForPdf) {
      // A plain quote (not yet converted to an invoice) — the same branded
      // pay page an invoice uses, just reached before conversion so an order
      // can be gotten started. No paid/unpaid banner here (a quote has no
      // invoiceStatus), just the link + QR. Only call it a "deposit" when
      // the quote actually has a partial depositPercent set — a quote on
      // "pay in full" terms (depositPercent undefined/100) is paid in full
      // through this same link, so it says just "Pay online" instead.
      const isPartialDeposit = !netTerms && Boolean(quote.depositPercent && quote.depositPercent < 100);
      const buttonBottom = drawPayButton(
        doc,
        left,
        doc.y,
        isPartialDeposit ? "PAY DEPOSIT ONLINE" : "PAY ONLINE",
        linkForPdf
      );
      // The raw URL isn't printed — the button and the QR code both link
      // to the same pay page.
      doc.y = buttonBottom + 10;

      if (paymentQrPng) {
        const qrSize = 72;
        const qrY = doc.y;
        doc.image(paymentQrPng, left, qrY, { width: qrSize, height: qrSize });
        doc.link(left, qrY, qrSize, qrSize, linkForPdf);
        doc
          .fillColor(GRAY)
          .font("Helvetica")
          .fontSize(7.5)
          .text("Scan to pay", left, qrY + qrSize + 3, { width: qrSize, align: "center" });
        doc.y = qrY + qrSize + 14;
      }
      doc.moveDown(0.3);
    }

    doc
      .strokeColor(NAVY)
      .lineWidth(1.5)
      .moveTo(left, doc.y)
      .lineTo(left + pageWidth, doc.y)
      .stroke();
    doc.moveDown(0.8);

    // --- Line items ---------------------------------------------------------
    // Compact "card" per garment/color — a small brand/style/color label on
    // the left, and a horizontal grid on the right (Size / Quantity / price
    // rows as columns, one per size) instead of one full-width row per size.
    // Much shorter vertically than the old per-size table, and matches the
    // live site's cart-line layout. No product photo (admin-only PDF).
    const CARD_TEXT_WIDTH = 150;
    const CARD_GRID_GAP = 12;
    const GRID_LABEL_WIDTH = 58;
    const GRID_ROW_H = 15;

    function estimateCardHeight(line?: (typeof quote.lines)[number]): number {
      const rows = 2 + (showCostColumns ? 3 : 0) + 1; // size + qty [+ cost + markup + decoration] + price/pulled
      let textH = 40;
      if (line) {
        // Left text block: title (up to 2 lines), style + color, personalization.
        textH = 50;
        if (line.personalization) {
          doc.font("Helvetica").fontSize(8.5);
          textH += 14 + doc.heightOfString(line.personalization, { width: CARD_TEXT_WIDTH });
        }
      }
      return Math.max(rows * GRID_ROW_H, textH) + 14;
    }

    // Every line item on the document (garment cards, setup charges, misc
    // fees) gets a running number — 1, 2, 3… — like the old ShopVox invoices.
    let itemNo = 0;

    // Each linked mock-up is drawn once, under the first line it belongs to.
    const drawnMockups = new Set<string>();
    // Production copies get bigger images so the shop can read the art.
    const MOCKUP_H = workOrder ? 150 : 78;
    const MOCKUP_W = workOrder ? 160 : 104;
    function drawMockupRow(imgs: { id: string; buffer: Buffer; location?: string }[], heading: string) {
      let pending = imgs.filter((m) => !drawnMockups.has(m.id));
      while (pending.length) {
        if (doc.y + MOCKUP_H + 24 > doc.page.height - doc.page.margins.bottom) doc.addPage();
        const top = doc.y;
        doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7).text(heading, left, top);
        let x = left;
        const imgTop = top + 10;
        let rowBottom = imgTop;
        const rest: typeof pending = [];
        for (const m of pending) {
          if (x + MOCKUP_W > left + pageWidth) {
            rest.push(m);
            continue;
          }
          drawnMockups.add(m.id);
          try {
            doc.rect(x, imgTop, MOCKUP_W, MOCKUP_H).fill("#ffffff");
            doc.strokeColor(BORDER).lineWidth(0.5).rect(x, imgTop, MOCKUP_W, MOCKUP_H).stroke();
            doc.image(m.buffer, x + 3, imgTop + 3, { fit: [MOCKUP_W - 6, MOCKUP_H - 6], align: "center", valign: "center" });
            if (m.location) {
              doc
                .fillColor(workOrder ? NAVY : GRAY)
                .font(workOrder ? "Helvetica-Bold" : "Helvetica")
                .fontSize(workOrder ? 8 : 6.5)
                .text(m.location, x, imgTop + MOCKUP_H + 2, { width: MOCKUP_W, align: "center" });
            }
            rowBottom = Math.max(rowBottom, imgTop + MOCKUP_H + (m.location ? (workOrder ? 13 : 11) : 2));
            x += MOCKUP_W + 8;
          } catch (err) {
            console.error("quote-pdf: couldn't draw mock-up", err);
          }
        }
        doc.y = rowBottom + 8;
        // Only production copies wrap extra images onto more rows.
        pending = workOrder ? rest : [];
      }
    }
    function drawLineMockups(line: (typeof quote.lines)[number]) {
      const all = line.lineId ? invoiceMeta?.lineMockups?.[line.lineId] ?? [] : [];
      drawMockupRow(all, "MOCK-UP");
    }

    // Garment cards sit inside their numbered line item (ShopVox style):
    // indented, each in its own light box, no number of their own.
    const CARD_INDENT = 14;
    const CARD_PAD = 8;
    function drawGarmentCard(line: (typeof quote.lines)[number]) {
      const boxLeft = left + CARD_INDENT;
      const boxTop = doc.y;
      const cardTop = boxTop + CARD_PAD;
      const tl = boxLeft + CARD_PAD; // text left
      const innerW = pageWidth - CARD_INDENT - CARD_PAD * 2;
      const gridX = tl + CARD_TEXT_WIDTH + CARD_GRID_GAP;
      const gridWidth = innerW - CARD_TEXT_WIDTH - CARD_GRID_GAP;
      const n = line.sizes.length;
      const valuesWidth = gridWidth - GRID_LABEL_WIDTH;
      // Cap each size column's width so a line with only a size or two
      // doesn't stretch its cells across the full remaining page width.
      const colW = n > 0 ? Math.min(valuesWidth / n, 65) : valuesWidth;

      // Left text block: full product name, style and color.
      doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(9.5).text(lineTitle(line), tl, cardTop, { width: CARD_TEXT_WIDTH });
      const cardDetails = descriptionDetails(line.productName);
      if (cardDetails.length) {
        doc.fillColor(NAVY).font("Helvetica").fontSize(8).text(cardDetails.join("\n"), tl, doc.y, { width: CARD_TEXT_WIDTH });
      }
      if (line.styleNumber) {
        doc.fillColor(GRAY).font("Helvetica").fontSize(8).text(`Style ${line.styleNumber}`, tl, doc.y, { width: CARD_TEXT_WIDTH });
      }
      if (line.colorName) {
        doc.fillColor(GRAY).font("Helvetica").fontSize(8).text(`Color: ${line.colorName}`, tl, doc.y, { width: CARD_TEXT_WIDTH });
      }
      // Personalization (names etc.) under the item — its cost is already in
      // the item price, so no amount is shown.
      if (line.personalization) {
        doc.moveDown(0.15);
        doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7.5).text("PERSONALIZATION", tl, doc.y, { width: CARD_TEXT_WIDTH });
        doc.fillColor(NAVY).font("Helvetica").fontSize(8.5).text(line.personalization, tl, doc.y, { width: CARD_TEXT_WIDTH });
      }
      const textBottom = doc.y;

      function gridRow(
        y: number,
        label: string,
        renderCell: (index: number, cx: number, cy: number, w: number) => void,
        shade = false
      ) {
        const labelCellW = GRID_LABEL_WIDTH - 4;
        doc
          .strokeColor(BORDER)
          .lineWidth(0.5)
          .rect(gridX, y, labelCellW, GRID_ROW_H)
          .stroke();
        doc
          .font("Helvetica")
          .fontSize(6.5)
          .fillColor(GRAY)
          .text(label.toUpperCase(), gridX + 3, y + 5, { width: labelCellW - 6 });
        for (let i = 0; i < n; i++) {
          const cx = gridX + GRID_LABEL_WIDTH + i * colW;
          if (shade) {
            doc.rect(cx, y, colW - 2, GRID_ROW_H).fill(CREAM);
          }
          doc.strokeColor(BORDER).lineWidth(0.5).rect(cx, y, colW - 2, GRID_ROW_H).stroke();
          renderCell(i, cx, y, colW - 2);
        }
      }

      let y = cardTop;
      // A single "One Size" column (yard signs, tumblers, other non-sized
      // items) says nothing useful — show just Qty / Price for those.
      const sizeless = n === 1 && line.sizes[0].size.trim().toLowerCase() === "one size";
      if (!sizeless) {
        gridRow(
          y,
          "Size",
          (i, cx, cy, w) =>
            doc
              .fillColor(NAVY)
              .font("Helvetica-Bold")
              .fontSize(8)
              .text(line.sizes[i].size, cx, cy + 4, { width: w, align: "center" }),
          true
        );
        y += GRID_ROW_H;
      }

      gridRow(
        y,
        "Qty",
        (i, cx, cy, w) =>
          doc
            .fillColor(NAVY)
            .font("Helvetica")
            .fontSize(8)
            .text(String(line.sizes[i].quantity), cx, cy + 4, { width: w, align: "center" }),
        true
      );
      y += GRID_ROW_H;

      if (showCostColumns) {
        gridRow(y, "Cost", (i, cx, cy, w) => {
          // Backward-compatible fallback for saved quotes created before
          // raw cost and markup were stored separately.
          const cost = line.sizes[i].garmentCost ?? line.sizes[i].garmentUnitPrice;
          doc
            .fillColor(NAVY)
            .font("Helvetica")
            .fontSize(8)
            .text(money(cost), cx, cy + 4, { width: w, align: "center" });
        });
        y += GRID_ROW_H;

        gridRow(y, "Markup", (i, cx, cy, w) => {
          const markup = line.sizes[i].garmentMarkupAmount ?? 0;
          doc
            .fillColor(NAVY)
            .font("Helvetica")
            .fontSize(8)
            .text(markup > 0 ? `+${money(markup)}` : "—", cx, cy + 4, { width: w, align: "center" });
        });
        y += GRID_ROW_H;

        gridRow(y, "Decoration", (i, cx, cy, w) => {
          const dec = line.sizes[i].decorationUnitPrice;
          doc
            .fillColor(NAVY)
            .font("Helvetica")
            .fontSize(8)
            .text(dec > 0 ? `+${money(dec)}` : "—", cx, cy + 4, { width: w, align: "center" });
        });
        y += GRID_ROW_H;
      }

      if (showPricing) {
        gridRow(y, "Item Price", (i, cx, cy, w) =>
          doc
            .fillColor(NAVY)
            .font("Helvetica-Bold")
            .fontSize(8)
            .text(money(line.sizes[i].unitPrice), cx, cy + 4, { width: w, align: "center" })
        );
      } else {
        gridRow(y, "Pulled", (i, cx, cy, w) => {
          const box = 9;
          doc.rect(cx + w / 2 - box / 2, cy + (GRID_ROW_H - box) / 2, box, box).stroke(NAVY);
        });
      }
      y += GRID_ROW_H;

      let bottom = Math.max(y, textBottom);
      // Alternates priced for comparison keep their own note; regular
      // garments roll up into the line item's total in the header.
      if (showPricing && line.optional) {
        doc
          .font("Helvetica-Bold")
          .fontSize(8.5)
          .fillColor(ACCENT_FOR_OPTION)
          .text(`OPTION (not included in total): ${money(line.subtotal)}`, gridX, bottom + 2, { width: gridWidth, align: "right" });
        bottom = doc.y;
      }
      bottom += CARD_PAD;
      doc.strokeColor(BORDER).lineWidth(0.75).roundedRect(boxLeft, boxTop, pageWidth - CARD_INDENT, bottom - boxTop, 3).stroke();
      doc.y = bottom + 6;
      drawLineMockups(line);
    }

    // Group lines that share the same decoration + pricing column (i.e. the
    // same logo/stitch band) under a single banner + table header, rather
    // than repeating that heavy navy block once per color. Preserves the
    // original relative order of first appearance.
    type Group = { key: string; lines: typeof quote.lines };
    const groups: Group[] = [];
    const groupIndexByKey = new Map<string, number>();
    for (const line of quote.lines) {
      // Alternates priced for comparison don't belong on a production copy.
      if (line.optional && !showPricing) continue;
      const key = `${line.decorationId ?? ""}::${line.priceColumnId ?? ""}::${line.lineItem ?? 0}`;
      let idx = groupIndexByKey.get(key);
      if (idx === undefined) {
        idx = groups.length;
        groupIndexByKey.set(key, idx);
        groups.push({ key, lines: [] });
      }
      groups[idx].lines.push(line);
    }

    for (const group of groups) {
      const first = group.lines[0];

      // Keep the group heading + at least one card together.
      if (doc.y > doc.page.height - doc.page.margins.bottom - (60 + estimateCardHeight())) {
        doc.addPage();
      }

      // Non-garment items (signs, tumblers, etc. added as "other" custom or
      // customer-supplied items) with no decoration.
      const nonGarmentGroup = group.lines.every(
        (l) => l.customerSupplied && (l.itemType ?? "other") === "other" && !l.decorationId
      );

      // Line-item header (ShopVox style): number + decoration on the left,
      // pieces and the combined line total on the right.
      const counted = group.lines.filter((l) => !l.optional);
      const pcs = counted.reduce((n, l) => n + l.quantity, 0);
      const total = counted.reduce((n, l) => n + l.subtotal, 0);
      const styles = new Set(group.lines.map((l) => `${l.styleNumber ?? l.productName ?? ""}|${l.colorName ?? ""}`)).size;
      const headTop = doc.y;
      const rightW = 170;
      // Customer copies show the line's custom decoration name when it has
      // one; the internal copy and the work order keep the real type.
      const decoName = internal || workOrder ? first.decorationLabel : (first.decorationDisplayName ?? first.decorationLabel);
      const title = decoName
        ? `${decoName}${first.priceColumnLabel ? ` (${first.priceColumnLabel})` : ""}`
        : nonGarmentGroup
          ? "Items"
          : "Garment only — no decoration";
      doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(11).text(`${++itemNo}`, left, headTop, { width: 14 });
      doc.text(title, left + CARD_INDENT, headTop, { width: pageWidth - CARD_INDENT - rightW - 10 });
      const leftBottom = doc.y;
      doc
        .fillColor(GRAY)
        .font("Helvetica")
        .fontSize(8.5)
        .text(`${styles} item${styles === 1 ? "" : "s"} · ${pcs} pcs`, left + CARD_INDENT, leftBottom + 1);
      const leftEnd = doc.y;
      if (showPricing) {
        doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7).text("LINE TOTAL", left + pageWidth - rightW, headTop, { width: rightW, align: "right" });
        doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(11.5).text(money(total), left + pageWidth - rightW, doc.y + 1, { width: rightW, align: "right" });
      }
      doc.y = Math.max(leftEnd, doc.y) + 6;

      for (const line of group.lines) {
        if (doc.y > doc.page.height - doc.page.margins.bottom - estimateCardHeight(line) - CARD_PAD * 2) {
          doc.addPage();
        }
        drawGarmentCard(line);
      }

      doc.moveDown(0.5);
    }

    // Work order: mock-ups that aren't linked to a line still go to production.
    if (workOrder && invoiceMeta?.unlinkedMockups?.length) {
      drawMockupRow(invoiceMeta.unlinkedMockups, "MOCK-UPS");
    }

    // --- Setup charges ----------------------------------------------------
    // Named, flat one-time charges attached to the quote as a whole (not
    // tied to any decoration/line) — e.g. "Digitizing for embroidery",
    // "Logo vectorization". Listed here for visibility, but their dollar
    // amount is already folded into the subtotal below rather than added a
    // second time as its own totals row.
    if (quote.setupCharges.length > 0) {
      if (doc.y > doc.page.height - doc.page.margins.bottom - 60) {
        doc.addPage();
      }
      doc
        .fillColor(GRAY)
        .font("Helvetica-Bold")
        .fontSize(9)
        .text(workOrder ? "SETUP REQUIRED" : "SETUP CHARGES", left, doc.y, { width: pageWidth });
      doc.moveDown(0.2);
      doc.font("Helvetica").fontSize(9.5);
      for (const charge of quote.setupCharges) {
        const n = ++itemNo;
        doc.fillColor(NAVY).text(
          `${n}. ${showPricing ? `${charge.label} — ${money(charge.price)}` : charge.label}`,
          left,
          doc.y
        );
      }
      doc.moveDown(1);
    }

    // --- Miscellaneous fees ------------------------------------------------
    // Ad-hoc, one-off charges entered on this quote only (a rush fee, a
    // shipping surcharge, etc.) — see lib/quote.ts's QuoteInput.miscFees.
    // Like setup charges, the dollar amount is already folded into the
    // subtotal below; this is just an itemized breakdown. Skipped on the
    // work order — these are billing line items, not production ones.
    if (quote.miscFees.length > 0 && showPricing) {
      if (doc.y > doc.page.height - doc.page.margins.bottom - 60) {
        doc.addPage();
      }
      // Numbered table like the old ShopVox invoices: # / Item / Qty /
      // Unit price / Total. Heading says "ITEMS" when these are the whole
      // invoice (no garments), "ADDITIONAL ITEMS" otherwise.
      const colNum = left;
      const colItem = left + 22;
      const colTotalW = 70;
      const colPriceW = 64;
      const colQtyW = 34;
      const colTotal = left + pageWidth - colTotalW;
      const colPrice = colTotal - colPriceW;
      const colQty = colPrice - colQtyW;
      const itemW = colQty - colItem - 8;
      const headY = doc.y;
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(7.5);
      doc.text("#", colNum, headY, { width: 18 });
      doc.text(groups.length ? "ADDITIONAL ITEMS" : "ITEMS", colItem, headY, { width: itemW });
      doc.text("QTY", colQty, headY, { width: colQtyW, align: "right" });
      doc.text("PRICE", colPrice, headY, { width: colPriceW, align: "right" });
      doc.text("TOTAL", colTotal, headY, { width: colTotalW, align: "right" });
      doc.y = headY + 11;
      doc.strokeColor(BORDER).lineWidth(0.5).moveTo(left, doc.y).lineTo(left + pageWidth, doc.y).stroke();
      doc.y += 5;
      for (const fee of quote.miscFees) {
        const n = ++itemNo;
        doc.font("Helvetica").fontSize(9.5);
        const labelH = doc.heightOfString(fee.label, { width: itemW });
        doc.fontSize(8.5);
        const descH = fee.description ? doc.heightOfString(fee.description, { width: itemW }) + 3 : 0;
        doc.fontSize(9.5);
        const h = labelH + descH;
        if (doc.y + h > doc.page.height - doc.page.margins.bottom - 20) doc.addPage();
        const rowY = doc.y;
        doc.fillColor(NAVY).font("Helvetica-Bold").text(String(n), colNum, rowY, { width: 18 });
        doc.font("Helvetica");
        doc.text(String(fee.quantity), colQty, rowY, { width: colQtyW, align: "right" });
        doc.text(money(fee.amount), colPrice, rowY, { width: colPriceW, align: "right" });
        doc.text(money(fee.lineTotal), colTotal, rowY, { width: colTotalW, align: "right" });
        doc.text(fee.label, colItem, rowY, { width: itemW });
        if (fee.description) {
          // Breakdown under the item (ShopVox-style line description).
          doc.fillColor(GRAY).font("Helvetica").fontSize(8.5).text(fee.description, colItem, rowY + labelH + 3, { width: itemW });
          doc.fillColor(NAVY).fontSize(9.5);
        }
        doc.y = rowY + h + 3;
        doc.strokeColor(BORDER).lineWidth(0.3).moveTo(left, doc.y).lineTo(left + pageWidth, doc.y).stroke();
        doc.y += 5;
      }
      doc.x = left;
      doc.moveDown(1);
    }

    // --- Totals -------------------------------------------------------
    if (doc.y > doc.page.height - doc.page.margins.bottom - 150) {
      doc.addPage();
    }
    doc
      .strokeColor(NAVY)
      .lineWidth(1)
      .moveTo(left, doc.y)
      .lineTo(left + pageWidth, doc.y)
      .stroke();
    doc.moveDown(0.6);

    // Build the row list first, then size a single bordered/shaded box to
    // fit them — the "boxed totals, bottom-right" look from the reference
    // layout — rather than the old plain right-aligned rows with no box.
    const totalsRows: { label: string; value: string; bold?: boolean }[] = [];
    if (showPricing) {
      // Setup charges and misc fees are already folded into subtotalBeforeTax
      // (see quote.subtotalBeforeTax) — they're itemized above, in their own
      // sections, rather than shown again as a separate addend here.
      // Garment quantity alone reads as "0 units" (misleadingly implying an
      // empty invoice) when a quote/invoice is made up only of misc fees
      // (shipping, a rush fee, etc.) with no garment lines — fold the misc
      // fees' own quantities in so the count always reflects everything
      // actually being billed.
      const miscFeeQuantity = quote.miscFees.reduce((sum, fee) => sum + fee.quantity, 0);
      const totalItemCount = quote.totalQuantity + miscFeeQuantity;
      totalsRows.push({
        label: `Subtotal (${totalItemCount} item${totalItemCount === 1 ? "" : "s"})`,
        value: money(quote.subtotalBeforeTax),
      });
      if (quote.discountAmount > 0) {
        totalsRows.push({
          label: `Military discount (${quote.militaryDiscountPercent ?? 10}%)`,
          value: `-${money(quote.discountAmount)}`,
        });
      }
      if (quote.taxAmount > 0) {
        totalsRows.push({ label: `Tax (${quote.taxRatePercent}%)`, value: money(quote.taxAmount) });
      }
      totalsRows.push({ label: invoice ? "Amount Due" : "Grand Total", value: money(quote.grandTotal), bold: true });

      const amountPaid = invoice ? invoiceMeta?.amountPaid ?? 0 : 0;
      if (invoice && amountPaid > 0) {
        const remaining = Math.max(0, quote.grandTotal - amountPaid);
        totalsRows.push({ label: "Paid to date", value: money(amountPaid) });
        totalsRows.push({ label: "Balance remaining", value: money(remaining), bold: true });
      } else if (!netTerms && quote.depositPercent && quote.depositPercent < 100) {
        const depositAmount = quote.grandTotal * (quote.depositPercent / 100);
        const balanceAmount = quote.grandTotal - depositAmount;
        totalsRows.push({ label: `Deposit due now (${quote.depositPercent}%)`, value: money(depositAmount) });
        totalsRows.push({ label: "Balance due at pickup", value: money(balanceAmount) });
      }
    } else {
      totalsRows.push({ label: "Total units", value: String(quote.totalQuantity), bold: true });
    }

    const totalsBoxWidth = 240;
    const totalsBoxX = left + pageWidth - totalsBoxWidth;
    const totalsRowH = 20;
    const totalsBoxTop = doc.y;
    const totalsBoxHeight = totalsRows.length * totalsRowH + 16;
    doc.rect(totalsBoxX, totalsBoxTop, totalsBoxWidth, totalsBoxHeight).fill(BAR_BG);
    doc.strokeColor(BORDER).lineWidth(0.75).rect(totalsBoxX, totalsBoxTop, totalsBoxWidth, totalsBoxHeight).stroke();

    let totalsRowY = totalsBoxTop + 8;
    for (const row of totalsRows) {
      doc
        .font(row.bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(row.bold ? 12 : 10)
        .fillColor(row.bold ? RED : NAVY)
        .text(row.label, totalsBoxX + 12, totalsRowY, { width: totalsBoxWidth - 120 })
        .text(row.value, totalsBoxX + totalsBoxWidth - 108, totalsRowY, { width: 96, align: "right" });
      totalsRowY += totalsRowH;
    }
    doc.y = totalsBoxTop + totalsBoxHeight;

    // A quiet, small-caps "Status: ... · Paid: ..." line right under (and
    // outside of) the totals box — replaces the old full-width colored
    // "UNPAID"/"PAID" banner up top. Always shows both the status word and
    // the actual dollar amount paid so far (0.00 if nothing has been paid
    // yet), per how this invoice's payment state should read on the PDF.
    if (invoice) {
      const paidAmountForStatus = invoiceMeta?.amountPaid ?? 0;
      const statusWord =
        invoiceMeta?.invoiceStatus === "paid"
          ? "Paid"
          : invoiceMeta?.invoiceStatus === "partially_paid"
            ? "Partially paid"
            : "Unpaid";
      doc.moveDown(0.35);
      doc
        .font("Helvetica")
        .fontSize(8.5)
        .fillColor(GRAY)
        .text(`Status: ${statusWord}    Paid: ${money(paidAmountForStatus)}`, totalsBoxX, doc.y, {
          width: totalsBoxWidth,
          align: "right",
        });
      doc.moveDown(0.4);

      // Pay-by-check instructions on any invoice that still has a balance.
      if (invoiceMeta?.invoiceStatus !== "paid") {
        doc.moveDown(0.4);

        // Zelle: tiny clickable QR + the email, side by side.
        const zelleY = doc.y;
        const zq = 64;
        const textX = zelleQrPng ? left + zq + 10 : left;
        const textW = pageWidth - (textX - left);
        if (zelleQrPng) {
          doc.image(zelleQrPng, left, zelleY, { width: zq, height: zq });
          doc.link(left, zelleY, zq, zq, ZELLE_PAY_URL);
        }
        doc
          .font("Helvetica-Bold")
          .fontSize(9)
          .fillColor(NAVY)
          .text("PAY WITH ZELLE", textX, zelleY + 2, { width: textW });
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor(NAVY)
          .text(
            `Send to ${ZELLE_EMAIL} (${ZELLE_NAME}) from your bank's app, or scan the code. ` +
              `Put ${invoiceMeta?.invoiceNumber ? `invoice ${invoiceMeta.invoiceNumber}` : "the invoice number"} in the memo.`,
            textX,
            doc.y + 1,
            { width: textW }
          );
        doc.y = (zelleQrPng ? Math.max(doc.y, zelleY + zq) : doc.y) + 8;
        const checkY = doc.y;
        doc
          .font("Helvetica-Bold")
          .fontSize(9)
          .fillColor(NAVY)
          .text("PAY BY CHECK", left, checkY, { width: pageWidth });
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor(NAVY)
          .text(
            `Make checks payable to ${CHECK_PAYABLE_TO}. Mail or drop off at ${COMPANY_ADDRESS}. ` +
              `Please write ${invoiceMeta?.invoiceNumber ? `invoice ${invoiceMeta.invoiceNumber}` : "the invoice number"} on the memo line.`,
            left,
            doc.y + 1,
            { width: pageWidth }
          );
        doc.moveDown(0.4);
      }
    }

    // --- Notes + footer -------------------------------------------------
    // Reserve enough room for the notes block plus the closing disclaimer
    // paragraph above the fixed page-footer stamp drawn below — otherwise
    // a quote with enough line items/fees to push doc.y down near the
    // bottom margin can land this text right on top of that stamp.
    // (Without notes, the closing note below handles its own fit.)
    // Customer notes print everywhere; the internal notes field only on the
    // internal copy and the work order (never customer quotes/invoices).
    const noteBlocks: { title: string; text: string }[] = [];
    if (quote.customerNotes) noteBlocks.push({ title: internal || workOrder ? "CUSTOMER NOTES" : "NOTES", text: quote.customerNotes });
    if ((internal || workOrder) && quote.notes) noteBlocks.push({ title: "INTERNAL NOTES", text: quote.notes });
    for (const nb of noteBlocks) {
      // Measure the actual notes (they can run several lines) so the whole
      // block lands on one page instead of being cut off at the margin.
      doc.font("Helvetica").fontSize(9.5);
      const notesH = doc.heightOfString(nb.text, { width: pageWidth }) + 40;
      if (doc.y + notesH > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
      doc.moveDown(1.5);
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(9).text(nb.title, left, doc.y, { width: pageWidth });
      doc.font("Helvetica").fontSize(9.5).fillColor(NAVY).text(nb.text, left, doc.y, { width: pageWidth });
      if (doc.y > doc.page.height - doc.page.margins.bottom - 50) doc.addPage();
    }

    const closingNote =
        netTerms && showPricing
          ? `Payment terms: ${netTerms} — payment is due within ${quote.netTermsDays} days of the invoice date. Thank you for your business!`
          : invoice
          ? isPartialDeposit
            ? `A ${quote.depositPercent}% deposit is due to begin your order; the balance is due at pickup. Thank you for your business!`
            : "Payment is due upon receipt. Thank you for your business!"
          : showPricing
            ? "This quote is an estimate based on current supplier pricing and is valid for 30 days. " +
                "Final pricing may vary based on artwork, exact stitch/print specifications, and order changes."
            : "Production work order — verify sizes, quantities, and decoration details against the customer's " +
                "approved artwork before starting.";
    // Keep the closing note on the same page when it fits (leaving room for
    // the printed-on footer stamp) by tightening the gap above it, instead of
    // spilling a lone line onto a second page.
    doc.font("Helvetica").fontSize(8);
    const noteHeight = doc.heightOfString(closingNote, { width: pageWidth });
    const noteLimit = doc.page.height - doc.page.margins.bottom - 24;
    const fullGap = doc.currentLineHeight() * 2;
    if (doc.y + fullGap + noteHeight <= noteLimit) doc.moveDown(2);
    else if (doc.y + 6 + noteHeight <= noteLimit) doc.y += 6;
    else doc.addPage();
    doc.fillColor(GRAY).text(closingNote, left, doc.y, { width: pageWidth });

    // --- Page-footer stamp (every page) ------------------------------------
    const pageRange = doc.bufferedPageRange();
    const printedStamp = `PRINTED ON ${new Date()
      .toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: SHOP_TIME_ZONE })
      .toUpperCase()} — JM DIGITAL MEDIA`;
    for (let i = pageRange.start; i < pageRange.start + pageRange.count; i++) {
      doc.switchToPage(i);
      // Stay inside the printable area (above the bottom margin) — pdfkit
      // auto-inserts a new page for any text() call positioned past the
      // margin boundary, even with an explicit y, which would otherwise
      // spawn extra blank trailing pages just from stamping the footer.
      const stampY = doc.page.height - doc.page.margins.bottom - 18;
      doc
        .fillColor(GRAY)
        .font("Helvetica")
        .fontSize(7)
        .text(printedStamp, left, stampY, { width: pageWidth / 2, align: "left" })
        .text(
          `PAGE ${i - pageRange.start + 1} OF ${pageRange.count}`,
          left + pageWidth / 2,
          stampY,
          { width: pageWidth / 2, align: "right" }
        );
    }

    doc.end();
  });
}

// ---------------------------------------------------------------------------
// A standalone receipt for ONE payment — distinct from renderQuotePdf's
// "invoice"/"customer" modes above, which always render the record's
// current, whole-order snapshot (every line item, the running total paid,
// etc.) rather than a single transaction. That's the right document once
// something is paid in full, but it means a customer who put down a 50%
// deposit and comes back later for a record of *that* payment specifically
// — e.g. for their own bookkeeping — had nothing to point at: downloading
// "the receipt" always produced the same whole-order document no matter
// which payment they meant. This renders a small, dedicated receipt for
// exactly one entry in QuoteRecord.payments, used by
// app/api/pay/[id]/payments/[paymentId]/receipt-pdf/route.ts and linked
// from each row of the payment-history list in InvoicePayClient.tsx /
// AdminInvoicePaymentModal.tsx.
// ---------------------------------------------------------------------------

export type PaymentReceiptData = {
  docLabel: string; // e.g. "Quote QT-1004" or "Invoice INV-0002"
  customerName?: string;
  customerCompany?: string;
  payment: {
    amount: number;
    methodLabel: string; // already resolved to a display string — "Card", "Cash", "Check", "Other"
    createdAt: string; // ISO datetime
    note?: string;
    transactionId?: string; // bank reference, e.g. Chase Zelle transaction number
  };
  // Cumulative total paid THROUGH this payment (i.e. including it), and the
  // balance remaining as of right after it — not necessarily today's
  // current balance, so a receipt for an old payment stays historically
  // accurate even if more has been paid (or the order total has changed)
  // since.
  paidToDate: number;
  grandTotal: number;
  balanceAfter: number;
  payPageUrl: string;
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: SHOP_TIME_ZONE });
}

export async function renderPaymentReceiptPdf(data: PaymentReceiptData): Promise<Buffer> {
  const paidInFull = data.balanceAfter <= 0.005;
  const logoBuffer = await loadLogoBuffer();

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 50 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const left = doc.page.margins.left;

    // --- Header -----------------------------------------------------------
    doc.y = 50;
    drawCompanyBlock(doc, left, pageWidth, logoBuffer);
    drawTitleBar(doc, left, pageWidth, "Payment Receipt", [
      { label: "Date", value: formatDateTime(data.payment.createdAt) },
      { label: "For", value: data.docLabel },
      { label: "Method", value: data.payment.methodLabel },
    ]);
    doc.moveDown(0.3);

    doc
      .strokeColor(NAVY)
      .lineWidth(1.5)
      .moveTo(left, doc.y)
      .lineTo(left + pageWidth, doc.y)
      .stroke();
    doc.moveDown(0.8);

    // --- Billed to ----------------------------------------------------------
    if (data.customerName || data.customerCompany) {
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(9).text("RECEIVED FROM", left, doc.y);
      doc
        .fillColor(NAVY)
        .font("Helvetica")
        .fontSize(10)
        .text([data.customerName, data.customerCompany].filter(Boolean).join(" — "), left, doc.y);
      doc.moveDown(1);
    }

    // --- Amount paid, front and center ------------------------------------
    doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(9).text("AMOUNT PAID", left, doc.y);
    doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(28).text(money(data.payment.amount), left, doc.y);
    doc.moveDown(0.6);

    doc.fillColor(CREAM);
    const boxY = doc.y;
    const boxH = data.payment.transactionId ? 88 : 70;
    doc.rect(left, boxY, pageWidth, boxH).fill(CREAM);
    doc.fillColor(NAVY).font("Helvetica").fontSize(10);
    let rowY = boxY + 10;
    const col2 = left + pageWidth / 2;
    doc.text("Payment method", left + 12, rowY);
    doc.font("Helvetica-Bold").text(data.payment.methodLabel, col2, rowY, { width: pageWidth / 2 - 24, align: "right" });
    rowY += 18;
    if (data.payment.transactionId) {
      doc.font("Helvetica").text("Transaction ID", left + 12, rowY);
      doc.font("Helvetica-Bold").text(data.payment.transactionId, col2, rowY, { width: pageWidth / 2 - 24, align: "right" });
      rowY += 18;
    }
    doc.font("Helvetica").text("Paid to date", left + 12, rowY);
    doc
      .font("Helvetica-Bold")
      .text(`${money(data.paidToDate)} of ${money(data.grandTotal)}`, col2, rowY, {
        width: pageWidth / 2 - 24,
        align: "right",
      });
    rowY += 18;
    doc.font("Helvetica").text("Balance after this payment", left + 12, rowY);
    doc
      .fillColor(paidInFull ? GREEN : NAVY)
      .font("Helvetica-Bold")
      .text(paidInFull ? "Paid in full" : money(data.balanceAfter), col2, rowY, {
        width: pageWidth / 2 - 24,
        align: "right",
      });
    doc.y = boxY + boxH;
    doc.moveDown(1);

    if (data.payment.note) {
      doc.fillColor(GRAY).font("Helvetica-Bold").fontSize(9).text("NOTE", left, doc.y);
      doc.fillColor(NAVY).font("Helvetica").fontSize(9.5).text(data.payment.note, left, doc.y, { width: pageWidth });
      doc.moveDown(1);
    }

    doc
      .fillColor(NAVY)
      .font("Helvetica-Bold")
      .fontSize(10)
      .text("View online: ", left, doc.y, { continued: true })
      .font("Helvetica")
      .fillColor("#1a56cd")
      .text(data.payPageUrl, { link: data.payPageUrl, underline: true });

    doc.moveDown(2);
    doc
      .fillColor(GRAY)
      .font("Helvetica")
      .fontSize(8)
      .text("Thank you for your business! Keep this receipt for your records.", left, doc.y, { width: pageWidth });

    doc.end();
  });
}

// ---------------------------------------------------------------------------
// Job folder — a production packet handed to the floor: page 1 is the
// existing no-pricing "work order" rendering above (mode "work-order",
// unchanged), page 2 is a garment mock-up image plus a plain-text list of
// where to find each print file (e.g. a path on a mounted Google Drive
// folder, or a Drive share link — see
// lib/quotes-store.ts's JobFolderPrintFile doc comment for why this is just
// text rather than a true file reference). Built as two independent pdfkit
// documents merged with pdf-lib rather than one shared PDFDocument instance,
// so this never has to duplicate (or risk drifting from) the work-order
// layout above — renderQuotePdf's full multi-page item-list logic runs
// exactly as it does for the existing "Download work order" button.
// ---------------------------------------------------------------------------

export type JobFolderPdfPrintFile = {
  label: string;
  path: string;
  url?: string; // Google Drive link (kept on the record; not printed)
  appliesTo?: string[]; // line items this file is for; empty = all items
};

export type JobFolderPdfMockup = {
  buffer: Buffer; // pre-fetched image bytes (PNG/JPEG)
  location?: string; // pill label, e.g. "Front — Left Chest"
  caption?: string; // e.g. which line item it shows
  // "Applies to" labels of every line item it shows (e.g. "ST450 Black (49)"),
  // used to find its press setting when it covers several items.
  itemLabels?: string[];
};

export type JobFolderPdfLine = {
  name: string; // e.g. "Port & Company PC54"
  color?: string;
  short?: string; // compact row label for multi-item tables, e.g. "PC54 Red"
  decoration?: string; // e.g. "Digital Print (2 Locations)"
  sizes: { size: string; quantity: number }[];
  quantity: number;
};

export type JobFolderPdfPress = {
  heat: string;
  time: string;
  pressure?: string;
  notes?: string;
  name?: string;
  appliesTo?: string[]; // line items this setting is for; empty = all items
};

export type JobFolderPdfData = {
  docLabel: string; // e.g. "Quote QT-1004" or "Invoice INV-0002"
  customerName?: string;
  customerCompany?: string;
  dueDate?: string; // ISO date — shown as the red "DUE" badge
  lines?: JobFolderPdfLine[];
  press?: JobFolderPdfPress; // legacy single setting — folded into pressSettings
  pressSettings?: JobFolderPdfPress[];
  mockups?: JobFolderPdfMockup[];
  // Legacy single-image fields (older callers) — folded into `mockups`.
  mockupImageBuffer?: Buffer;
  mockupLineItemLabel?: string;
  printFiles: JobFolderPdfPrintFile[];
  // Set when the packet is split by decoration type — e.g. "Embroidery".
  section?: string;
  sectionIndex?: number; // 1-based, for "Section 2 of 3"
  sectionCount?: number;
};

const SIZE_RANK = ["XS", "S", "M", "L", "XL", "2XL", "XXL", "3XL", "4XL", "5XL", "6XL"];
function sizeRank(size: string): number {
  const i = SIZE_RANK.indexOf(size.toUpperCase());
  return i === -1 ? 100 : i;
}

function roundedBox(doc: PDFKit.PDFDocument, x: number, y: number, w: number, h: number, stroke = BORDER, lineWidth = 1) {
  doc.save().lineWidth(lineWidth).strokeColor(stroke).roundedRect(x, y, w, h, 6).stroke().restore();
}

function pill(doc: PDFKit.PDFDocument, text: string, centerX: number, y: number, fill = NAVY) {
  doc.font("Helvetica-Bold").fontSize(8.5);
  const w = doc.widthOfString(text) + 18;
  doc.save().roundedRect(centerX - w / 2, y, w, 16, 8).fill(fill).restore();
  doc.fillColor("#ffffff").text(text, centerX - w / 2, y + 4, { width: w, align: "center", lineBreak: false });
}

// Production sheet (job folder page 2) — modeled on the shop's hand-made
// "Work Order — Press Only" sheet: customer + garment boxes, a size/quantity
// table, big Heat / Press time boxes, mock-ups side by side with location
// pills, then where to find each print file.
export async function renderJobFolderExtrasPdf(data: JobFolderPdfData): Promise<Buffer> {
  const mockups: JobFolderPdfMockup[] =
    data.mockups ??
    (data.mockupImageBuffer ? [{ buffer: data.mockupImageBuffer, caption: data.mockupLineItemLabel }] : []);
  const lines = data.lines ?? [];

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 40 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const pageWidth = doc.page.width - left - doc.page.margins.right;
    const bottomLimit = () => doc.page.height - doc.page.margins.bottom;
    const ensureRoom = (h: number) => {
      if (doc.y + h > bottomLimit()) {
        doc.addPage();
        doc.y = doc.page.margins.top;
      }
    };
    // Solid navy header bar for each section, so it's obvious where one
    // part of the sheet ends and the next begins.
    const sectionBand = (title: string, note?: string) => {
      const h = 18;
      const y = doc.y;
      doc.save().roundedRect(left, y, pageWidth, h, 3).fill(NAVY).restore();
      doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9).text(title.toUpperCase(), left + 8, y + 5, { width: pageWidth - 16, characterSpacing: 0.8, lineBreak: false });
      if (note) {
        doc.fillColor("#cfd3dc").font("Helvetica").fontSize(8.5).text(note, left + 8, y + 5.5, { width: pageWidth - 16, align: "right", lineBreak: false });
      }
      doc.y = y + h + 8;
    };

    // --- Header -------------------------------------------------------------
    const badgeW = 120;
    const titleW = pageWidth - (data.dueDate ? badgeW + 12 : 0);
    doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(22).text("PRODUCTION SHEET", left, 40, { width: titleW });
    if (data.section) {
      const of = data.sectionCount && data.sectionCount > 1 ? `   ${data.sectionIndex} of ${data.sectionCount}` : "";
      doc
        .fillColor(RED).font("Helvetica-Bold").fontSize(13)
        .text(data.section.toUpperCase(), left, doc.y + 1, { width: titleW, continued: !!of })
        .fillColor(GRAY).font("Helvetica").fontSize(9.5);
      if (of) doc.text(of);
    }
    doc
      .fillColor(GRAY)
      .font("Helvetica")
      .fontSize(9.5)
      .text(
        [data.customerCompany || data.customerName, `Ref: ${data.docLabel}`, COMPANY_NAME].filter(Boolean).join(" · "),
        left,
        doc.y + 2,
        { width: titleW }
      );
    if (data.dueDate) {
      const bx = left + pageWidth - badgeW;
      doc.save().roundedRect(bx, 38, badgeW, 42, 6).fill(RED).restore();
      doc.fillColor("#ffffff").font("Helvetica").fontSize(9).text("DUE", bx, 44, { width: badgeW - 12, align: "right" });
      const d = new Date(`${data.dueDate}T12:00:00Z`);
      const due = d
        .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
        .toUpperCase();
      doc.font("Helvetica-Bold").fontSize(15).text(due, bx, 57, { width: badgeW - 12, align: "right" });
    }
    const ruleY = Math.max(doc.y + 8, data.dueDate ? 88 : 0);
    doc.save().moveTo(left, ruleY).lineTo(left + pageWidth, ruleY).lineWidth(2).strokeColor(NAVY).stroke().restore();
    doc.y = ruleY + 12;

    // Customer/garment boxes and the size table used to repeat here, but
    // page 1 (the work order) already lists them — this page starts at the
    // press settings.
    const gap = 12;
    const halfW = (pageWidth - gap) / 2;

    // --- Heat / Press time ----------------------------------------------------
    // With mock-ups, the big Heat / Press time boxes sit inside each mock-up
    // card (see drawMockupCards) and this section is a compact summary table.
    // Without mock-ups, the big boxes go here so they're never lost.
    const pressList = (data.pressSettings ?? (data.press ? [data.press] : [])).filter((p) => p.heat || p.time);
    const drawPressBoxes = (p: JobFolderPdfPress, x0: number, width: number, h: number, valueSize: number) => {
      const y = doc.y;
      const boxW = (width - gap) / 2;
      [
        { label: "HEAT", value: p.heat || "—" },
        { label: "PRESS TIME", value: p.time || "—" },
      ].forEach((b, i) => {
        const x = x0 + i * (boxW + gap);
        roundedBox(doc, x, y, boxW, h, NAVY, 1.5);
        doc.fillColor(GRAY).font("Helvetica").fontSize(8).text(b.label, x, y + 6, { width: boxW, align: "center", characterSpacing: 0.6 });
        doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(valueSize).text(b.value, x, y + h / 2 - valueSize / 2 + 5, { width: boxW, align: "center", lineBreak: false });
      });
      doc.y = y + h + 4;
      const extra = [p.pressure ? `Pressure: ${p.pressure}` : "", p.notes || ""].filter(Boolean).join("   ·   ");
      if (extra) doc.fillColor("#333333").font("Helvetica").fontSize(9).text(extra, x0, doc.y, { width, align: "center", lineBreak: false, ellipsis: true });
    };
    const pressExtraLine = (p: JobFolderPdfPress) => !!(p.pressure || p.notes);

    if (pressList.length && !mockups.length) {
      ensureRoom(26 + 80);
      sectionBand("Heat press settings", pressList.length === 1 && !pressList[0].appliesTo?.length ? "All items" : undefined);
      pressList.forEach((p) => {
        ensureRoom(18 + 58 + 18);
        if (pressList.length > 1 || p.appliesTo?.length) {
          doc
            .fillColor(GRAY).font("Helvetica").fontSize(9)
            .text("For: ", left, doc.y, { width: pageWidth, continued: true })
            .fillColor(NAVY).font("Helvetica-Bold").fontSize(10)
            .text(p.appliesTo?.length ? p.appliesTo.join(", ") : "All other items");
          doc.y += 3;
        }
        drawPressBoxes(p, left, pageWidth, 58, 26);
        doc.moveDown(0.8);
      });
    } else if (pressList.length) {
      // Compact table: For | Heat | Time | Pressure | Notes
      const cols = [
        { label: "FOR", w: pageWidth * 0.42 },
        { label: "HEAT", w: pageWidth * 0.13 },
        { label: "TIME", w: pageWidth * 0.13 },
        { label: "PRESSURE", w: pageWidth * 0.13 },
        { label: "NOTES", w: pageWidth * 0.19 },
      ];
      ensureRoom(26 + 18 + 22 * pressList.length);
      sectionBand("Heat press settings");
      const top = doc.y;
      doc.save().rect(left, top, pageWidth, 18).fill("#e8eaf0").restore();
      let cx = left;
      cols.forEach((c) => {
        doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(8.5).text(c.label, cx + 6, top + 5, { width: c.w - 12, lineBreak: false });
        cx += c.w;
      });
      let y = top + 18;
      pressList.forEach((p) => {
        const forText = p.appliesTo?.length ? p.appliesTo.join(", ") : pressList.length > 1 ? "All other items" : "All items";
        doc.font("Helvetica").fontSize(9);
        const rowH = Math.max(22, doc.heightOfString(forText, { width: cols[0].w - 12 }) + 10);
        doc.save().rect(left, y, pageWidth, rowH).lineWidth(0.75).strokeColor(BORDER).stroke().restore();
        const vals = [forText, p.heat || "—", p.time || "—", p.pressure || "—", p.notes || "—"];
        cx = left;
        vals.forEach((v, i) => {
          const bold = i === 1 || i === 2;
          doc.fillColor(bold ? NAVY : "#222222").font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 9)
            .text(v, cx + 6, y + (bold ? 5 : 6), { width: cols[i].w - 12, ...(i === 0 ? {} : { lineBreak: false, ellipsis: true }) });
          cx += cols[i].w;
        });
        y += rowH;
      });
      doc.y = y + 14;
    }

    // Which press setting (if any) covers a given line item — used to tag
    // each mock-up so e.g. a hat next to the shirt mock-ups clearly isn't
    // being heat pressed. A setting with no appliesTo covers everything
    // that no other setting claims.
    const pressFor = (m: JobFolderPdfMockup): JobFolderPdfPress | undefined => {
      if (!pressList.length) return undefined;
      const labels = m.itemLabels?.length ? m.itemLabels : m.caption ? [m.caption, ...m.caption.split(", ")] : [];
      if (!labels.length) return undefined;
      return (
        pressList.find((p) => p.appliesTo?.some((a) => labels.includes(a))) ??
        pressList.find((p) => !p.appliesTo?.length)
      );
    };

    // --- Mock-ups -----------------------------------------------------------
    // Each mock-up gets at least a quarter page so the artwork is readable.
    // If that won't fit below the press settings, the print files go here
    // instead and the mock-ups get a page
    // of their own: 1 image fills it, 2 stack at half a page each, 3–4 go
    // in a 2×2 grid.
    const MIN_CARD_H = 300;
    const drawMockupCards = (perRow: number, cardH: number) => {
      const cardW = perRow === 1 ? pageWidth : halfW;
      let rowY = doc.y;
      mockups.forEach((m, i) => {
        const col = i % perRow;
        if (col === 0 && i > 0) rowY += cardH + gap;
        const x = left + col * (cardW + gap);
        const y = rowY;
        roundedBox(doc, x, y, cardW, cardH, "#dddddd");
        const hasPill = !!m.location;
        const press = pressFor(m);
        // Big Heat / Press time boxes at the bottom of the card when a press
        // setting covers this mock-up's item.
        const boxH = cardW > halfW + 1 ? 54 : 46;
        const boxValue = cardW > halfW + 1 ? 24 : 18;
        const pressH = press ? boxH + 8 + (pressExtraLine(press) ? 13 : 0) : 0;
        const capH = (m.caption ? 16 : 0) + pressH;
        const imgTop = y + (hasPill ? 26 : 8);
        const imgH = cardH - (imgTop - y) - capH - 8;
        try {
          doc.image(m.buffer, x + 6, imgTop, { fit: [cardW - 12, imgH], align: "center", valign: "center" });
        } catch (err) {
          console.error("renderJobFolderExtrasPdf: failed to embed mock-up image", err);
          doc.fillColor(RED).font("Helvetica").fontSize(9).text("(Image couldn't be rendered.)", x + 10, imgTop + 10, { width: cardW - 20, align: "center" });
        }
        if (hasPill) pill(doc, m.location!.toUpperCase(), x + cardW / 2, y + 6);
        if (m.caption) {
          doc.fillColor("#333333").font("Helvetica").fontSize(10).text(m.caption, x + 8, y + cardH - capH - 4, { width: cardW - 16, align: "center", lineBreak: false, ellipsis: true });
        }
        if (press) {
          doc.y = y + cardH - pressH - 2;
          drawPressBoxes(press, x + 10, cardW - 20, boxH, boxValue);
        }
      });
      doc.y = rowY + cardH + 14;
    };

    const drawPrintFiles = () => {
      // --- Print file locations ---------------------------------------------
      // Keep the heading with at least the first file row.
      ensureRoom(data.printFiles.length ? 100 : 50);
      sectionBand("Print file locations");
      const pageWidthInner = pageWidth;

      if (data.printFiles.length === 0) {
        doc
          .fillColor(GRAY)
          .font("Helvetica-Oblique")
          .fontSize(9)
          .text("No print file locations have been added for this job.", left, doc.y);
      } else {
        const rowPadding = 8;
        // Just the label + folder location — staff find the file themselves in
        // Google Drive (web or the Drive folder on their computer); no link/QR.
        data.printFiles.forEach((file) => {
          const estimatedHeight = rowPadding * 2 + 40;
          if (doc.y + estimatedHeight > bottomLimit()) {
            doc.addPage();
            doc.y = doc.page.margins.top;
          }
          const rowTop = doc.y;
          const textWidth = pageWidthInner - rowPadding * 2;
          doc
            .fillColor(GRAY)
            .font("Helvetica")
            .fontSize(9)
            .text("Print location: ", left + rowPadding, rowTop + rowPadding, { width: textWidth, continued: true })
            .fillColor(NAVY)
            .font("Helvetica-Bold")
            .fontSize(10)
            .text(file.label || "Not specified");
          doc
            .fillColor(GRAY)
            .font("Helvetica")
            .fontSize(9)
            .text("File location: ", left + rowPadding, doc.y + 3, { width: textWidth, continued: true })
            .fillColor("#1c1917")
            .text(file.path || "(no path entered)");
          doc
            .fillColor(GRAY)
            .font("Helvetica")
            .fontSize(9)
            .text("For: ", left + rowPadding, doc.y + 3, { width: textWidth, continued: true })
            .fillColor("#1c1917")
            .font(file.appliesTo?.length ? "Helvetica" : "Helvetica-Oblique")
            .text(file.appliesTo?.length ? file.appliesTo.join(", ") : "All items");
          const rowBottom = doc.y + rowPadding;
          doc.save().roundedRect(left, rowTop, pageWidthInner, rowBottom - rowTop, 6).lineWidth(1).strokeColor(BORDER).stroke().restore();
          doc.y = rowBottom + 8;
        });
      }
    };

    if (!mockups.length) {
      drawPrintFiles();
    } else {
      const inlinePerRow = mockups.length === 1 ? 1 : 2;
      const inlineRows = Math.ceil(mockups.length / inlinePerRow);
      // Mock-ups right under the press settings take priority (like the
      // shop's original press sheet); the print files then follow, on the
      // next page if needed.
      const inlineSpace = bottomLimit() - doc.y - 26 - (inlineRows - 1) * gap;
      const inlineCardH = Math.min(mockups.length === 1 ? 380 : 340, inlineSpace / inlineRows);

      if (inlineCardH >= MIN_CARD_H) {
        // Room right under the press settings (e.g. a single-style order).
        sectionBand("Mock-ups");
        drawMockupCards(inlinePerRow, inlineCardH);
        drawPrintFiles();
      } else {
        drawPrintFiles();
        doc.addPage();
        doc.y = doc.page.margins.top;
        doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(16).text("MOCK-UPS", left, doc.y, { width: pageWidth, continued: true })
          .fillColor(GRAY).font("Helvetica").fontSize(10).text(`   ${data.customerCompany || data.customerName || ""} · ${data.docLabel}`);
        doc.y += 8;
        const perRow = mockups.length <= 2 ? 1 : 2;
        const rows = Math.ceil(mockups.length / perRow);
        const cardH = (bottomLimit() - doc.y - (rows - 1) * gap - 4) / rows;
        drawMockupCards(perRow, cardH);
      }
    }

    doc.end();
  });
}

async function mergePdfBuffers(buffers: Buffer[]): Promise<Buffer> {
  const merged = await PdfLibDocument.create();
  for (const buf of buffers) {
    const src = await PdfLibDocument.load(buf);
    const pages = await merged.copyPages(src, src.getPageIndices());
    pages.forEach((p) => merged.addPage(p));
  }
  const bytes = await merged.save();
  return Buffer.from(bytes);
}

// Public entry point — app/api/admin/quotes/[id]/job-folder/pdf/route.ts.
// Page 1 is produced by the unmodified work-order renderer above; page 2 (or
// more, if the print-file list runs long) is the mock-up/print-files page
// built just above. workOrderMeta is passed straight through to
// renderQuotePdf — same shape the existing work-order download already uses.
export async function renderJobFolderPdf(
  quote: ComputedQuote,
  workOrderMeta: InvoiceMeta | undefined,
  jobFolderData: JobFolderPdfData
): Promise<Buffer> {
  const workOrderPdf = await renderQuotePdf(quote, "work-order", workOrderMeta);
  const extrasPdf = await renderJobFolderExtrasPdf(jobFolderData);
  return mergePdfBuffers([workOrderPdf, extrasPdf]);
}

// Job folder split by decoration type: one work order + production sheet per
// section (e.g. Digital Print, then Embroidery), all in one PDF so each
// department can pull its own pages.
export async function renderJobFolderPdfSections(
  sections: { quote: ComputedQuote; workOrderMeta: InvoiceMeta | undefined; data: JobFolderPdfData }[]
): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (const s of sections) {
    parts.push(await renderQuotePdf(s.quote, "work-order", s.workOrderMeta));
    parts.push(await renderJobFolderExtrasPdf(s.data));
  }
  return mergePdfBuffers(parts);
}
