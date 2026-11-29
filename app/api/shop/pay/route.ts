import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { SquareError, type Square } from "square";
import { getSquareClient, getSquareLocationId, isSquareConfigured } from "@/lib/square-client";
import { shopCors, shopOriginAllowed, shopRateLimited } from "@/lib/shop-cors";
import { getSheet, saveSheet } from "@/lib/gang-sheet-store";
import type { GangSheetRecord } from "@/lib/gang-sheet";
import { sendShopOrderNotification } from "@/lib/email";
import { cleanSheets, priceCart, shop, type Fulfillment, type SheetLine } from "@/standalone/jm-site/shop/pricing";

// ---------------------------------------------------------------------------
// The business website's own checkout (standalone/jm-site /checkout), like the
// invoice pay page: the card is entered on the site in Square's card form,
// which hands us a one-time token; this route re-prices the cart from
// catalog.json (and each gang sheet from its saved record), creates the Square
// order (line items, sales tax, shipping charge, ship or pickup fulfillment),
// charges the token for exactly the order's total, and emails the shop.
// ---------------------------------------------------------------------------

export const runtime = "nodejs";

type Body = {
  items?: unknown;
  sheets?: unknown;
  fulfillment?: unknown;
  contact?: { name?: unknown; email?: unknown; phone?: unknown };
  address?: { line1?: unknown; line2?: unknown; city?: unknown; state?: unknown; zip?: unknown };
  notes?: unknown;
  sourceId?: unknown;
  verificationToken?: unknown;
  attemptId?: unknown;
};

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const DECLINES: Record<string, string> = {
  CARD_DECLINED: "Your card was declined. Try another card.",
  GENERIC_DECLINE: "Your card was declined. Try another card.",
  INSUFFICIENT_FUNDS: "Your card was declined for insufficient funds. Try another card.",
  CVV_FAILURE: "The security code (CVV) didn't match. Check it and try again.",
  ADDRESS_VERIFICATION_FAILURE: "The billing ZIP code didn't match your card. Check it and try again.",
  INVALID_EXPIRATION: "The card's expiration date isn't valid.",
  INVALID_CARD: "That card number isn't valid.",
  CARD_EXPIRED: "That card has expired. Try another card.",
  VERIFY_CVV_FAILURE: "The security code (CVV) didn't match. Check it and try again.",
  VERIFY_AVS_FAILURE: "The billing ZIP code didn't match your card. Check it and try again.",
  TRANSACTION_LIMIT: "This charge is over your card's limit. Try another card.",
};

export function OPTIONS(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: shopCors(req) });
}

export async function POST(req: NextRequest) {
  const headers = shopCors(req);
  const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
  const origin = req.headers.get("origin") ?? "";
  if (!shopOriginAllowed(origin)) return fail("Not allowed.", 403);
  if (shopRateLimited(req, 15)) return fail("Too many attempts. Wait a few minutes and try again.", 429);

  let b: Body;
  try {
    b = await req.json();
  } catch {
    return fail("Your order couldn't be read. Refresh the page and try again.", 400);
  }

  // ---- contact and address
  const fulfillment: Fulfillment = b.fulfillment === "pickup" ? "pickup" : "ship";
  const name = str(b.contact?.name, 120);
  const email = str(b.contact?.email, 200);
  const phone = str(b.contact?.phone, 40);
  const notes = str(b.notes, 1000);
  if (!name) return fail("Enter your name.", 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Enter a valid email address.", 400);
  if (phone.replace(/\D/g, "").length < 10) return fail("Enter a phone number so we can text you about your order.", 400);
  const address = {
    line1: str(b.address?.line1, 200),
    line2: str(b.address?.line2, 200),
    city: str(b.address?.city, 100),
    state: str(b.address?.state, 40).toUpperCase(),
    zip: str(b.address?.zip, 10),
  };
  if (fulfillment === "ship") {
    if (!address.line1 || !address.city) return fail("Enter your shipping address.", 400);
    if (!/^[A-Z]{2}$/.test(address.state)) return fail("Enter the state as two letters, like TX.", 400);
    if (!/^\d{5}(-\d{4})?$/.test(address.zip)) return fail("Enter a 5-digit ZIP code.", 400);
  }
  const sourceId = str(b.sourceId, 500);
  if (!sourceId) return fail("Enter your card details.", 400);

  // ---- price the cart (gang sheets from their saved records)
  const records = new Map<string, GangSheetRecord>();
  const sheets: SheetLine[] = [];
  for (const s of cleanSheets(Array.isArray(b.sheets) ? (b.sheets as SheetLine[]) : [])) {
    const rec = await getSheet(s.id);
    if (!rec || rec.source !== "jm") return fail(`We couldn't find gang sheet ${s.number}. Remove it from your cart and save it again.`, 400);
    if (rec.status === "failed") return fail(`Gang sheet ${rec.number} couldn't be prepared for print. Remove it and save it again, or text us at 281-344-1772.`, 400);
    records.set(rec.id, rec);
    sheets.push({ id: rec.id, number: rec.number, lengthIn: rec.lengthIn, qty: s.qty });
  }
  const priced = priceCart(Array.isArray(b.items) ? b.items : [], fulfillment, sheets);
  if (priced.lines.length === 0 && priced.sheetLines.length === 0) return fail("Your cart is empty or those items aren't available anymore.", 400);

  const ref = `WEB-${randomUUID().slice(0, 8).toUpperCase()}`;
  const fileLink = (id: string) => `${req.nextUrl.origin}/gang-sheet/${id}`;
  const summaryLines = [
    ...priced.lines.map((l) => ({ name: `${l.product.name}${l.product.color ? ` (${l.product.color})` : ""}`, qty: l.qty, cents: l.lineCents })),
    ...priced.sheetLines.map((l) => ({ name: `${l.label} (${l.sheet.number})`, qty: l.sheet.qty, cents: l.lineCents, link: fileLink(l.sheet.id) })),
  ];

  const finish = async (squareOrderId?: string, squarePaymentId?: string) => {
    const now = new Date().toISOString();
    for (const l of priced.sheetLines) {
      const rec = records.get(l.sheet.id)!;
      rec.checkout = { ref, fulfillment, totalCents: priced.totalCents, at: now, copies: l.sheet.qty, squareOrderId, squarePaymentId, paidAt: squarePaymentId ? now : undefined };
      rec.customer = { ...rec.customer, name, email, phone, notes: notes || rec.customer.notes };
      await saveSheet(rec);
    }
    await sendShopOrderNotification({
      ref,
      demo: !squarePaymentId,
      name,
      email,
      phone,
      fulfillment,
      address: fulfillment === "ship" ? address : undefined,
      notes,
      lines: summaryLines,
      subtotalCents: priced.subtotalCents,
      shippingCents: priced.shippingCents,
      taxCents: priced.taxCents,
      totalCents: priced.totalCents,
    });
  };

  if (!isSquareConfigured()) {
    await finish();
    return NextResponse.json({ ok: true, demo: true, ref, totalCents: priced.totalCents }, { headers });
  }

  const client = getSquareClient();
  const locationId = getSquareLocationId();
  const recipient: Square.FulfillmentRecipient = {
    displayName: name,
    emailAddress: email,
    phoneNumber: phone,
    address:
      fulfillment === "ship"
        ? { addressLine1: address.line1, addressLine2: address.line2 || undefined, locality: address.city, administrativeDistrictLevel1: address.state, postalCode: address.zip, country: "US" }
        : undefined,
  };

  let order: Square.Order | undefined;
  try {
    const res = await client.orders.create({
      idempotencyKey: randomUUID(),
      order: {
        locationId,
        referenceId: ref,
        source: { name: "buyjmmedia.com checkout" },
        lineItems: [
          ...priced.lines.map((l) => ({
            name: `${l.product.name}${l.product.color ? ` (${l.product.color})` : ""}`.slice(0, 500),
            quantity: String(l.qty),
            basePriceMoney: { amount: BigInt(l.unitCents), currency: "USD" as const },
            note: l.product.slug,
          })),
          ...priced.sheetLines.map((l) => ({
            name: `${l.label} (${l.sheet.number})`,
            quantity: String(l.sheet.qty),
            basePriceMoney: { amount: BigInt(l.unitCents), currency: "USD" as const },
            note: `Print file: ${fileLink(l.sheet.id)}`,
          })),
        ],
        taxes: shop.taxRatePercent > 0 ? [{ uid: "sales-tax", name: "Sales tax", percentage: String(shop.taxRatePercent), scope: "ORDER" as const }] : undefined,
        serviceCharges:
          priced.shippingCents > 0
            ? [{ uid: "shipping", name: shop.shipping.label, amountMoney: { amount: BigInt(priced.shippingCents), currency: "USD" as const }, calculationPhase: "TOTAL_PHASE" as const, taxable: false }]
            : undefined,
        fulfillments: [
          fulfillment === "ship"
            ? { type: "SHIPMENT" as const, state: "PROPOSED" as const, shipmentDetails: { recipient, shippingNote: notes || undefined } }
            : { type: "PICKUP" as const, state: "PROPOSED" as const, pickupDetails: { recipient, scheduleType: "ASAP" as const, prepTimeDuration: "P3D", note: notes || "Pickup by appointment at 815 2nd St, Rosenberg" } },
        ],
      },
    });
    order = res.order;
  } catch (err) {
    console.error("shop pay: Square order failed", err);
    return fail("Checkout isn't available right now. Text us at 281-344-1772 and we'll take your order.", 502);
  }

  const totalCents = Number(order?.totalMoney?.amount ?? 0);
  // Square works the tax out itself; it should match the cart to the cent.
  if (!order?.id || Math.abs(totalCents - priced.totalCents) > 2) {
    console.error("shop pay: order total mismatch", { ours: priced.totalCents, square: totalCents });
    return fail("We couldn't confirm your total. Refresh the page and try again.", 409);
  }

  try {
    const attempt = str(b.attemptId, 36).replace(/[^a-zA-Z0-9-]/g, "") || randomUUID();
    const pay = await client.payments.create({
      sourceId,
      verificationToken: str(b.verificationToken, 2000) || undefined,
      idempotencyKey: attempt.slice(0, 45),
      amountMoney: { amount: BigInt(totalCents), currency: "USD" },
      orderId: order.id,
      locationId,
      referenceId: ref,
      buyerEmailAddress: email,
      shippingAddress: recipient.address,
      note: `${ref} · ${fulfillment === "pickup" ? "PICKUP in Rosenberg" : "SHIP"}${priced.sheetLines.length ? ` · DTF ${priced.sheetLines.map((l) => l.sheet.number).join(", ")}` : ""}`.slice(0, 500),
    });
    const paymentId = pay.payment?.id;
    if (!paymentId || (pay.payment?.status !== "COMPLETED" && pay.payment?.status !== "APPROVED")) throw new Error(`Payment status ${pay.payment?.status ?? "unknown"}`);
    await finish(order.id, paymentId);
    return NextResponse.json({ ok: true, ref, orderId: order.id, totalCents, receiptUrl: pay.payment?.receiptUrl ?? null }, { headers });
  } catch (err) {
    if (err instanceof SquareError) {
      const code = err.errors?.[0]?.code ?? "";
      console.warn("shop pay: card not charged", code);
      return fail(DECLINES[code] ?? "Your card couldn't be charged. Check the details or try another card.", 402);
    }
    console.error("shop pay: payment failed", err);
    return fail("Your card couldn't be charged. Check the details or try another card.", 402);
  }
}
