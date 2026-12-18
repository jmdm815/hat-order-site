import { Resend } from "resend";
import { CartLine, PaymentMethodId } from "./types";

// ---------------------------------------------------------------------------
// Transactional email (Resend). Two flows send through this file:
//  1. Admin invoice payments — app/api/pay/[id]/route.ts, after a customer
//     pays a saved quote/invoice online (card, Apple Pay, or Google Pay).
//  2. Regular storefront checkout — app/api/checkout/route.ts, after a
//     customer places an order via the normal catalog -> cart -> checkout
//     flow (any payment method, including the demo/simulated ones — this is
//     a sample-orders prototype, so a "demo_simulated" order still gets a
//     confirmation email since nothing about the flow felt different to the
//     customer up to that point).
//
// To go live:
//   1. Create a Resend account at https://resend.com and generate an API key.
//   2. Set RESEND_API_KEY in your host's secret manager.
//   3. Verify a sending domain in Resend's dashboard (Domains > Add Domain)
//      and add the DNS records it gives you. Until a domain is verified,
//      Resend's default sender (onboarding@resend.dev) can only deliver to
//      the email address on the Resend account itself — not to
//      ADMIN_NOTIFICATION_EMAIL below — so this will silently fail to
//      reach the admin inbox until that's done.
//   4. Set EMAIL_FROM to an address on that verified domain (e.g.
//      "Hat Order Site <notifications@buyjmmedia.com>"). Falls back to
//      Resend's onboarding@resend.dev sender if unset, for early testing.
//   5. Set ADMIN_NOTIFICATION_EMAIL to where payment notifications should
//      land (purchasing@buyjmmedia.com).
// ---------------------------------------------------------------------------

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.ADMIN_NOTIFICATION_EMAIL);
}

// Separate from isEmailConfigured() above — a customer receipt only needs
// RESEND_API_KEY and an EMAIL_FROM sender, not ADMIN_NOTIFICATION_EMAIL
// (the "to" address is whatever the customer typed in on the pay page).
export function isReceiptEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

function getResendClient(): Resend {
  return new Resend(process.env.RESEND_API_KEY ?? "");
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

export type InvoicePaymentNotification = {
  invoiceId: string;
  invoiceNumber?: string;
  customerName?: string;
  customerCompany?: string;
  amount: number; // this payment, dollars
  method: "square_card" | "square_apple_pay" | "square_google_pay" | string;
  grandTotal: number;
  amountPaid: number; // running total after this payment
  balance: number; // remaining after this payment
  payPageUrl: string;
};

const METHOD_LABEL: Record<string, string> = {
  square_card: "Card",
  square_apple_pay: "Apple Pay",
  square_google_pay: "Google Pay",
};

// Fire-and-forget from the caller's point of view — failures are logged,
// never thrown, so a flaky email provider can never block a payment that
// Square has already successfully charged.
export async function sendInvoicePaymentNotification(notice: InvoicePaymentNotification): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn(
      "sendInvoicePaymentNotification: RESEND_API_KEY / ADMIN_NOTIFICATION_EMAIL not set, skipping email"
    );
    return;
  }

  const who = [notice.customerName, notice.customerCompany].filter(Boolean).join(" — ") || "A customer";
  const label = notice.invoiceNumber ? `Invoice ${notice.invoiceNumber}` : `Invoice ${notice.invoiceId.slice(0, 8)}`;
  const methodLabel = METHOD_LABEL[notice.method] ?? notice.method;
  const paidInFull = notice.balance <= 0.01;

  const subject = `Payment received — ${label} (${money(notice.amount)})`;

  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 480px;">
      <h2 style="margin: 0 0 4px;">Payment received</h2>
      <p style="margin: 0 0 16px; color: #666;">${who} paid ${label} online.</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #666;">Amount paid</td><td style="padding: 4px 0; text-align: right; font-weight: bold;">${money(notice.amount)}</td></tr>
        <tr><td style="padding: 4px 0; color: #666;">Method</td><td style="padding: 4px 0; text-align: right;">${methodLabel}</td></tr>
        <tr><td style="padding: 4px 0; color: #666;">Paid to date</td><td style="padding: 4px 0; text-align: right;">${money(notice.amountPaid)} of ${money(notice.grandTotal)}</td></tr>
        <tr><td style="padding: 4px 0; color: #666;">Balance remaining</td><td style="padding: 4px 0; text-align: right;">${paidInFull ? "Paid in full" : money(notice.balance)}</td></tr>
      </table>
      <p style="margin: 20px 0 0;"><a href="${notice.payPageUrl}" style="color: #1a56cd;">View the invoice</a></p>
    </div>
  `.trim();

  const text = [
    `${who} paid ${label} online.`,
    `Amount paid: ${money(notice.amount)}`,
    `Method: ${methodLabel}`,
    `Paid to date: ${money(notice.amountPaid)} of ${money(notice.grandTotal)}`,
    `Balance remaining: ${paidInFull ? "Paid in full" : money(notice.balance)}`,
    `Invoice: ${notice.payPageUrl}`,
  ].join("\n");

  try {
    const resend = getResendClient();
    const { error } = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
      to: process.env.ADMIN_NOTIFICATION_EMAIL as string,
      subject,
      html,
      text,
    });
    if (error) {
      console.error("sendInvoicePaymentNotification: Resend returned an error", error);
    }
  } catch (err) {
    console.error("sendInvoicePaymentNotification: failed to send", err);
  }
}

export type InvoiceReceiptEmail = {
  to: string;
  invoiceNumber?: string;
  // Set instead of invoiceNumber for a payment/receipt on a still-unconverted
  // quote (a pre-invoice deposit) — see app/api/pay/[id]/route.ts and
  // app/api/pay/[id]/receipt-email/route.ts, both of which now support a
  // plain quote just as well as an invoice.
  quoteNumber?: string;
  customerName?: string;
  customerCompany?: string;
  amount: number; // this payment, dollars
  method: "square_card" | "square_apple_pay" | "square_google_pay" | string;
  grandTotal: number;
  amountPaid: number; // running total after this payment
  balance: number; // remaining after this payment
  payPageUrl: string;
  pdf: { filename: string; content: Buffer };
  // Optional extras (admin receipt route): a resolved method label
  // ("Zelle"), the bank transaction reference, more attachments, and a
  // subject prefix (e.g. "[Preview] ").
  methodLabel?: string;
  transactionId?: string;
  extraAttachments?: { filename: string; content: Buffer }[];
  subjectPrefix?: string;
};

// Customer-facing payment receipt — sent two ways:
//  1. app/api/pay/[id]/route.ts, right after a payment, when the customer
//     typed an email in on the pay page (optional there, opt-in per
//     payment).
//  2. app/api/pay/[id]/receipt-email/route.ts, on demand, from the "Email
//     receipt" button that appears on the pay page once something's been
//     paid — lets the customer (re-)request a receipt to any one address at
//     a time, independent of whether they opted in at payment time.
// Attaches the same invoice PDF the admin can download, generated fresh so
// it always reflects the invoice's current paid/balance status. Throws on
// failure/misconfiguration (unlike most of this file's senders) so an
// on-demand request can surface a real error — callers that want today's
// old best-effort, never-blocks-the-response behavior (the payment flow
// above) just wrap the call in their own try/catch, same as they already do
// for the PDF render alongside it.
export async function sendInvoiceReceiptEmail(receipt: InvoiceReceiptEmail): Promise<void> {
  if (!isReceiptEmailConfigured()) {
    throw new Error("Email isn't configured yet (RESEND_API_KEY is not set).");
  }

  const label = receipt.invoiceNumber
    ? `Invoice ${receipt.invoiceNumber}`
    : receipt.quoteNumber
      ? `Quote ${receipt.quoteNumber}`
      : "your order";
  const methodLabel = receipt.methodLabel ?? METHOD_LABEL[receipt.method] ?? receipt.method;
  const paidInFull = receipt.balance <= 0.01;
  const greetingName = receipt.customerName || receipt.customerCompany || "there";

  const subject =
    (receipt.subjectPrefix ?? "") +
    (paidInFull ? `Receipt — ${label} paid in full` : `Receipt — payment received on ${label}`);
  const txRowHtml = receipt.transactionId
    ? `<tr><td style="padding: 4px 0; color: #666;">Transaction ID</td><td style="padding: 4px 0; text-align: right;">${receipt.transactionId}</td></tr>`
    : "";

  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 480px;">
      <h2 style="margin: 0 0 4px;">Thank you, ${greetingName}!</h2>
      <p style="margin: 0 0 16px; color: #666;">We received your payment on ${label}. The PDF receipt is attached.</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #666;">Amount paid</td><td style="padding: 4px 0; text-align: right; font-weight: bold;">${money(receipt.amount)}</td></tr>
        <tr><td style="padding: 4px 0; color: #666;">Method</td><td style="padding: 4px 0; text-align: right;">${methodLabel}</td></tr>
        ${txRowHtml}
        <tr><td style="padding: 4px 0; color: #666;">Paid to date</td><td style="padding: 4px 0; text-align: right;">${money(receipt.amountPaid)} of ${money(receipt.grandTotal)}</td></tr>
        <tr><td style="padding: 4px 0; color: #666;">Balance remaining</td><td style="padding: 4px 0; text-align: right;">${paidInFull ? "Paid in full" : money(receipt.balance)}</td></tr>
      </table>
      <p style="margin: 20px 0 0;"><a href="${receipt.payPageUrl}" style="color: #1a56cd;">View it online</a></p>
      <p style="margin: 20px 0 0; color: #999; font-size: 12px;">JM Digital Media — buyjmmedia.com</p>
    </div>
  `.trim();

  const text = [
    `Thank you! We received your payment on ${label}.`,
    `Amount paid: ${money(receipt.amount)}`,
    `Method: ${methodLabel}`,
    ...(receipt.transactionId ? [`Transaction ID: ${receipt.transactionId}`] : []),
    `Paid to date: ${money(receipt.amountPaid)} of ${money(receipt.grandTotal)}`,
    `Balance remaining: ${paidInFull ? "Paid in full" : money(receipt.balance)}`,
    `View online: ${receipt.payPageUrl}`,
  ].join("\n");

  const resend = getResendClient();
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
    to: receipt.to,
    subject,
    html,
    text,
    attachments: [{ filename: receipt.pdf.filename, content: receipt.pdf.content }, ...(receipt.extraAttachments ?? [])],
  });
  if (error) {
    console.error("sendInvoiceReceiptEmail: Resend returned an error", error);
    throw new Error(error.message || "Resend rejected the email");
  }
}

export type SendQuoteDocumentEmail = {
  to: string[]; // one or more recipient addresses, admin-entered — see
  // app/api/admin/quotes/[id]/send/route.ts and AdminSendDocumentModal.tsx.
  kind: "quote" | "invoice";
  label: string; // e.g. "Quote QT-1001" or "Invoice INV-1002"
  customerName?: string;
  customerCompany?: string;
  grandTotal: number;
  payPageUrl?: string; // this record's permanent pay page (/pay/[id]) — works for a quote's deposit or an invoice's balance alike
  pdf: { filename: string; content: Buffer };
};

// Admin-initiated "send to customer" — the quote builder's / saved-quotes
// list's "Send to customer" button (app/api/admin/quotes/[id]/send/route.ts)
// renders the same PDF the admin can download and emails it to one or more
// addresses the admin typed in (the customer's profile email, pre-filled, is
// just a starting point — any address(es) can be added/removed). Uses the
// same lighter isReceiptEmailConfigured() gate as the customer receipt email
// above (no ADMIN_NOTIFICATION_EMAIL needed — the recipient is whatever the
// admin supplied). SMS is not wired up yet; this is the email-only path.
export async function sendQuoteDocumentEmail(msg: SendQuoteDocumentEmail): Promise<void> {
  if (!isReceiptEmailConfigured()) {
    throw new Error("Email isn't configured yet (RESEND_API_KEY is not set).");
  }

  const greetingName = msg.customerName || msg.customerCompany || "there";
  const docWord = msg.kind === "invoice" ? "invoice" : "quote";
  const subject = `${msg.label} from JM Digital Media`;

  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 480px;">
      <h2 style="margin: 0 0 4px;">Hi ${greetingName},</h2>
      <p style="margin: 0 0 16px; color: #666;">
        Here&rsquo;s your ${docWord} from JM Digital Media — ${msg.label}. The PDF is attached.
      </p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        <tr><td style="padding: 4px 0; color: #666;">Total</td><td style="padding: 4px 0; text-align: right; font-weight: bold;">${money(msg.grandTotal)}</td></tr>
      </table>
      ${msg.payPageUrl ? `<p style="margin: 20px 0 0;"><a href="${msg.payPageUrl}" style="color: #1a56cd;">View and pay online</a></p>` : ""}
      <p style="margin: 20px 0 0; color: #999; font-size: 12px;">JM Digital Media — buyjmmedia.com</p>
    </div>
  `.trim();

  const text = [
    `Hi ${greetingName},`,
    `Here's your ${docWord} from JM Digital Media — ${msg.label}. The PDF is attached.`,
    `Total: ${money(msg.grandTotal)}`,
    msg.payPageUrl ? `View and pay online: ${msg.payPageUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const resend = getResendClient();
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
    to: msg.to,
    subject,
    html,
    text,
    attachments: [{ filename: msg.pdf.filename, content: msg.pdf.content }],
  });
  if (error) {
    console.error("sendQuoteDocumentEmail: Resend returned an error", error);
    throw new Error(error.message || "Resend rejected the email");
  }
}

// ---------------------------------------------------------------------------
// Regular storefront checkout (app/api/checkout/route.ts) — a customer
// confirmation/receipt, and a matching admin "new order" notice, sent right
// after an order is placed through the normal catalog -> cart -> checkout
// flow. Separate from the invoice-pay emails above since there's no PDF to
// attach here and the order shape (CartLine[]) is different from a quote.
// ---------------------------------------------------------------------------

const CHECKOUT_METHOD_LABEL: Record<PaymentMethodId, string> = {
  card: "Credit / Debit Card",
  afterpay: "Afterpay",
  klarna: "Klarna",
  affirm: "Affirm",
  zelle: "Zelle",
};

function cartLineDescription(line: CartLine): string {
  const parts = [line.styleNumber, line.colorName].filter(Boolean);
  if (line.size) parts.push(line.size);
  else if (line.sizes?.length) {
    parts.push(line.sizes.map((s) => `${s.size} × ${s.quantity}`).join(", "));
  }
  return parts.join(" — ");
}

function cartLinesTable(cart: CartLine[]): string {
  return cart
    .map(
      (l) => `
        <tr>
          <td style="padding: 6px 0; border-top: 1px solid #eee;">${cartLineDescription(l)} (× ${l.quantity})</td>
          <td style="padding: 6px 0; border-top: 1px solid #eee; text-align: right; white-space: nowrap;">${money(l.lineTotal)}</td>
        </tr>`
    )
    .join("");
}

function cartLinesText(cart: CartLine[]): string[] {
  return cart.map((l) => `  ${cartLineDescription(l)} (× ${l.quantity}) — ${money(l.lineTotal)}`);
}

export type OrderEmailSummary = {
  id: string;
  cart: CartLine[];
  customerName: string;
  customerEmail: string;
  paymentMethod: PaymentMethodId;
  subtotal: number;
  setupFees: number;
  total: number;
  status: string;
};

// Sent to whatever email the customer typed in at checkout — always
// attempted (no opt-in checkbox the way the invoice-pay receipt has one,
// since an email address is a required checkout field).
export async function sendOrderConfirmationEmail(order: OrderEmailSummary): Promise<void> {
  if (!isReceiptEmailConfigured()) {
    console.warn("sendOrderConfirmationEmail: RESEND_API_KEY not set, skipping email");
    return;
  }

  const shortId = order.id.slice(0, 8);
  const methodLabel = CHECKOUT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod;
  const zelle = order.status === "awaiting_zelle_confirmation";

  const subject = `Order confirmation — ${shortId}`;

  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 480px;">
      <h2 style="margin: 0 0 4px;">Thanks for your order, ${order.customerName || "there"}!</h2>
      <p style="margin: 0 0 16px; color: #666;">
        We've received order ${shortId}${zelle ? " and are waiting on your Zelle payment" : ""}.
      </p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        ${cartLinesTable(order.cart)}
        <tr><td style="padding: 8px 0 2px; color: #666;">Subtotal</td><td style="padding: 8px 0 2px; text-align: right;">${money(order.subtotal)}</td></tr>
        ${order.setupFees > 0 ? `<tr><td style="padding: 2px 0; color: #666;">Setup fees</td><td style="padding: 2px 0; text-align: right;">${money(order.setupFees)}</td></tr>` : ""}
        <tr><td style="padding: 6px 0; font-weight: bold; border-top: 1px solid #eee;">Total</td><td style="padding: 6px 0; text-align: right; font-weight: bold; border-top: 1px solid #eee;">${money(order.total)}</td></tr>
      </table>
      <p style="margin: 16px 0 0; font-size: 13px; color: #666;">Payment method: ${methodLabel}</p>
      <p style="margin: 20px 0 0; color: #999; font-size: 12px;">JM Digital Media — buyjmmedia.com</p>
    </div>
  `.trim();

  const text = [
    `Thanks for your order, ${order.customerName || "there"}!`,
    `Order ${shortId}${zelle ? " — awaiting your Zelle payment" : ""}`,
    "",
    ...cartLinesText(order.cart),
    "",
    `Subtotal: ${money(order.subtotal)}`,
    ...(order.setupFees > 0 ? [`Setup fees: ${money(order.setupFees)}`] : []),
    `Total: ${money(order.total)}`,
    `Payment method: ${methodLabel}`,
  ].join("\n");

  try {
    const resend = getResendClient();
    const { error } = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
      to: order.customerEmail,
      subject,
      html,
      text,
    });
    if (error) {
      console.error("sendOrderConfirmationEmail: Resend returned an error", error);
    }
  } catch (err) {
    console.error("sendOrderConfirmationEmail: failed to send", err);
  }
}

// Mirrors sendInvoicePaymentNotification's admin-facing pattern — lets the
// admin see new storefront orders land in their inbox without needing to
// keep /admin open. Fire-and-forget: never blocks or fails checkout.
export async function sendOrderAdminNotification(order: OrderEmailSummary): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn("sendOrderAdminNotification: RESEND_API_KEY / ADMIN_NOTIFICATION_EMAIL not set, skipping email");
    return;
  }

  const shortId = order.id.slice(0, 8);
  const methodLabel = CHECKOUT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod;

  const subject = `New order — ${shortId} (${money(order.total)})`;

  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 480px;">
      <h2 style="margin: 0 0 4px;">New order received</h2>
      <p style="margin: 0 0 16px; color: #666;">${order.customerName || "A customer"} (${order.customerEmail}) placed order ${shortId}.</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
        ${cartLinesTable(order.cart)}
        <tr><td style="padding: 6px 0; font-weight: bold; border-top: 1px solid #eee;">Total</td><td style="padding: 6px 0; text-align: right; font-weight: bold; border-top: 1px solid #eee;">${money(order.total)}</td></tr>
      </table>
      <p style="margin: 16px 0 0; font-size: 13px; color: #666;">Payment method: ${methodLabel} — status: ${order.status}</p>
    </div>
  `.trim();

  const text = [
    `New order received — ${shortId}`,
    `${order.customerName || "A customer"} (${order.customerEmail})`,
    "",
    ...cartLinesText(order.cart),
    "",
    `Total: ${money(order.total)}`,
    `Payment method: ${methodLabel} — status: ${order.status}`,
  ].join("\n");

  try {
    const resend = getResendClient();
    const { error } = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
      to: process.env.ADMIN_NOTIFICATION_EMAIL as string,
      subject,
      html,
      text,
    });
    if (error) {
      console.error("sendOrderAdminNotification: Resend returned an error", error);
    }
  } catch (err) {
    console.error("sendOrderAdminNotification: failed to send", err);
  }
}

// ---------------------------------------------------------------------------
// Website shop order (standalone/jm-site /checkout), to the shop's inbox only.
export type ShopOrderNotification = {
  ref: string;
  demo: boolean;
  name: string;
  email: string;
  phone: string;
  fulfillment: "ship" | "pickup";
  address?: { line1: string; line2: string; city: string; state: string; zip: string };
  notes: string;
  lines: { name: string; qty: number; cents: number; link?: string }[];
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const cents = (c: number) => money(c / 100);

export async function sendShopOrderNotification(o: ShopOrderNotification): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn("sendShopOrderNotification: RESEND_API_KEY / ADMIN_NOTIFICATION_EMAIL not set, skipping email");
    return;
  }
  const how = o.fulfillment === "pickup" ? "Pickup in Rosenberg" : "Ship";
  const addr = o.address ? [o.address.line1, o.address.line2, `${o.address.city}, ${o.address.state} ${o.address.zip}`].filter(Boolean) : [];
  const subject = `${o.demo ? "[TEST] " : ""}New website order ${o.ref} (${cents(o.totalCents)}) · ${how}`;
  const rows = o.lines
    .map(
      (l) =>
        `<tr><td style="padding:4px 0">${esc(l.name)} × ${l.qty}${l.link ? `<br><a href="${esc(l.link)}" style="color:#1a56cd;font-size:13px">Print file</a>` : ""}</td><td style="padding:4px 0;text-align:right">${cents(l.cents)}</td></tr>`
    )
    .join("");
  const html = `
    <div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 520px;">
      <h2 style="margin:0 0 4px">${o.demo ? "Test order (not charged)" : "New website order, paid"}</h2>
      <p style="margin:0 0 16px;color:#666">${esc(o.name)} · ${esc(o.email)} · ${esc(o.phone)}</p>
      <p style="margin:0 0 12px"><b>${how}</b>${addr.length ? `<br>${addr.map(esc).join("<br>")}` : ""}</p>
      ${o.notes ? `<p style="margin:0 0 12px;font-style:italic">“${esc(o.notes)}”</p>` : ""}
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        ${rows}
        <tr><td style="padding:4px 0;color:#666;border-top:1px solid #eee">Subtotal</td><td style="padding:4px 0;text-align:right;border-top:1px solid #eee">${cents(o.subtotalCents)}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Shipping</td><td style="padding:4px 0;text-align:right">${cents(o.shippingCents)}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Sales tax</td><td style="padding:4px 0;text-align:right">${cents(o.taxCents)}</td></tr>
        <tr><td style="padding:6px 0;font-weight:bold">Total</td><td style="padding:6px 0;text-align:right;font-weight:bold">${cents(o.totalCents)}</td></tr>
      </table>
      <p style="margin:16px 0 0;font-size:13px;color:#666">Order ${esc(o.ref)}. It's in Square under Orders.</p>
    </div>`.trim();
  const text = [
    `${o.demo ? "TEST order (not charged)" : "New website order, paid"}: ${o.ref}`,
    `${o.name} · ${o.email} · ${o.phone}`,
    how,
    ...addr,
    o.notes ? `Notes: ${o.notes}` : "",
    "",
    ...o.lines.map((l) => `${l.name} × ${l.qty}: ${cents(l.cents)}${l.link ? `\n  Print file: ${l.link}` : ""}`),
    "",
    `Subtotal ${cents(o.subtotalCents)} · Shipping ${cents(o.shippingCents)} · Tax ${cents(o.taxCents)}`,
    `Total ${cents(o.totalCents)}`,
  ].join("\n");
  try {
    const { error } = await getResendClient().emails.send({
      from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
      to: process.env.ADMIN_NOTIFICATION_EMAIL as string,
      subject,
      html,
      text,
    });
    if (error) console.error("sendShopOrderNotification: Resend returned an error", error);
  } catch (err) {
    console.error("sendShopOrderNotification: failed to send", err);
  }
}

// ---------------------------------------------------------------------------
// SanMar health alert (lib/sanmar-health.ts), to the shop's own inbox only.
// Sent at most once a day while SanMar pricing or the bot sign-in is broken.
export async function sendSanmarHealthAlert(problems: string[]): Promise<void> {
  if (!isEmailConfigured()) {
    console.warn("sendSanmarHealthAlert: RESEND_API_KEY / ADMIN_NOTIFICATION_EMAIL not set, skipping email");
    return;
  }
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const subject = "SanMar pricing needs attention";
  const text = [
    "The daily SanMar check found a problem. Quotes keep using your saved account prices (up to 14 days old) until it's fixed.",
    "",
    ...problems.map((p) => `- ${p}`),
    "",
    "Details: Admin > SanMar Order (status at the top).",
  ].join("\n");
  const html = `<div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 520px;">
    <h2 style="margin: 0 0 8px;">SanMar pricing needs attention</h2>
    <p style="margin: 0 0 12px;">The daily SanMar check found a problem. Quotes keep using your saved account prices (up to 14 days old) until it's fixed.</p>
    <ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
    <p style="color: #666; font-size: 13px;">Details: Admin &gt; SanMar Order (status at the top).</p></div>`;
  const resend = getResendClient();
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
    to: process.env.ADMIN_NOTIFICATION_EMAIL as string,
    subject,
    html,
    text,
  });
  if (error) console.error("sendSanmarHealthAlert: Resend returned an error", error);
}

// ---------------------------------------------------------------------------
// Partner site password reset (app/api/partner/password-reset-email). Goes
// only to the partner's own address, checked in lib/partner-reset.ts, and
// only when someone presses "Forgot password?" on the partner site.
export async function sendPartnerPasswordResetEmail(msg: { to: string; resetUrl: string; minutes: number }): Promise<void> {
  if (!isReceiptEmailConfigured()) throw new Error("Email isn't configured yet (RESEND_API_KEY is not set).");
  const subject = "Reset your quote site password / Restablece tu contraseña";
  const text = [
    "Someone asked to reset the password for your quotes and mockups site.",
    `Open this link to choose a new password. It works once, for ${msg.minutes} minutes:`,
    "",
    msg.resetUrl,
    "",
    "If you didn't ask for this, ignore this email. Your password stays the same.",
    "",
    "---",
    "",
    "Alguien pidió restablecer la contraseña de tu sitio de cotizaciones y mockups.",
    `Abre este enlace para elegir una nueva contraseña. Funciona una sola vez, durante ${msg.minutes} minutos:`,
    "",
    msg.resetUrl,
    "",
    "Si no lo pediste, ignora este correo. Tu contraseña no cambia.",
  ].join("\n");
  const button = `<p style="margin: 16px 0;"><a href="${msg.resetUrl}" style="display: inline-block; background: #1a2332; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: bold;">`;
  const html = `<div style="font-family: Helvetica, Arial, sans-serif; color: #1a2332; max-width: 520px;">
    <h2 style="margin: 0 0 8px;">Reset your password</h2>
    <p style="margin: 0;">Someone asked to reset the password for your quotes and mockups site. This link works once, for ${msg.minutes} minutes.</p>
    ${button}Choose a new password</a></p>
    <p style="color: #666; font-size: 13px;">If you didn't ask for this, ignore this email. Your password stays the same.</p>
    <hr style="border: none; border-top: 1px solid #ddd; margin: 20px 0;" />
    <h2 style="margin: 0 0 8px;">Restablece tu contraseña</h2>
    <p style="margin: 0;">Alguien pidió restablecer la contraseña de tu sitio de cotizaciones y mockups. Este enlace funciona una sola vez, durante ${msg.minutes} minutos.</p>
    ${button}Elegir nueva contraseña</a></p>
    <p style="color: #666; font-size: 13px;">Si no lo pediste, ignora este correo. Tu contraseña no cambia.</p></div>`;
  const resend = getResendClient();
  const { error } = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? "JM Digital Media <onboarding@resend.dev>",
    to: msg.to,
    subject,
    html,
    text,
  });
  if (error) throw new Error(`Resend error: ${error.message}`);
}
