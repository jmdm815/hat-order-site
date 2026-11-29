import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { OrderLineItemTaxScope } from "square";
import { getSquareClient, getSquareLocationId, isSquareConfigured } from "@/lib/square-client";
import { getSheet, saveSheet } from "@/lib/gang-sheet-store";
import { dtf, priceDtf, shop, type Fulfillment } from "@/standalone/jm-site/shop/pricing";

// ---------------------------------------------------------------------------
// Square checkout for a gang sheet saved from the business website's designer
// (source "jm"). Prices come from standalone/jm-site/shop/catalog.json (dtf),
// never from the browser. The Square order carries the sheet number and a
// link to its print file page, so the order in the Square Dashboard leads
// straight to the 300 dpi PNG. Returns { url } for the browser to open.
// ---------------------------------------------------------------------------

export const runtime = "nodejs";

const SITES = ["https://jm-media-site.vercel.app", "https://buyjmmedia.com", "https://www.buyjmmedia.com", "http://localhost:3311"];
const siteFor = (s: unknown) =>
  typeof s === "string" && (SITES.includes(s) || /^https:\/\/jm-media-site-[a-z0-9-]+\.vercel\.app$/.test(s)) ? s : SITES[0];

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { fulfillment?: string; site?: string };
  const rec = await getSheet(id);
  if (!rec || rec.source !== "jm") return NextResponse.json({ error: "We couldn't find that gang sheet. Please save it again." }, { status: 404 });

  const fulfillment: Fulfillment = body.fulfillment === "pickup" ? "pickup" : "ship";
  const priced = priceDtf(rec.lengthIn, rec.quantity, fulfillment);
  if (!priced) return NextResponse.json({ error: "That sheet size isn't available anymore." }, { status: 400 });

  const site = siteFor(body.site);
  const thanks = new URL("/shop/thanks", site);
  thanks.searchParams.set("f", fulfillment);
  thanks.searchParams.set("gs", rec.number);

  const ref = `WEB-${rec.number}`;
  rec.checkout = { ref, fulfillment, totalCents: priced.totalCents, at: new Date().toISOString() };
  await saveSheet(rec);

  if (!isSquareConfigured()) {
    thanks.searchParams.set("demo", "1");
    return NextResponse.json({ url: thanks.toString(), demo: true });
  }

  const fileLink = `${req.nextUrl.origin}/gang-sheet/${rec.id}`;
  try {
    const response = await getSquareClient().checkout.paymentLinks.create({
      idempotencyKey: randomUUID(),
      description: `DTF gang sheet ${rec.number}`,
      order: {
        locationId: getSquareLocationId(),
        referenceId: ref,
        source: { name: "buyjmmedia.com DTF transfers" },
        lineItems: [
          {
            name: `${dtf.label} 24 × ${rec.lengthIn} in (${rec.number})`,
            quantity: String(priced.copies),
            basePriceMoney: { amount: BigInt(priced.unitCents), currency: "USD" },
            note: `Print file: ${fileLink}`,
          },
        ],
        taxes:
          shop.taxRatePercent > 0
            ? [{ uid: "sales-tax", name: "Sales tax", percentage: String(shop.taxRatePercent), scope: OrderLineItemTaxScope.Order }]
            : undefined,
      },
      checkoutOptions: {
        askForShippingAddress: fulfillment === "ship",
        shippingFee:
          priced.shippingCents > 0
            ? { name: shop.shipping.label, charge: { amount: BigInt(priced.shippingCents), currency: "USD" } }
            : undefined,
        redirectUrl: thanks.toString(),
        merchantSupportEmail: "purchasing@buyjmmedia.com",
        allowTipping: false,
      },
      paymentNote: `${ref} · ${fulfillment === "pickup" ? "PICKUP in Rosenberg" : "SHIP"} · ${fileLink}`,
    });
    const url = response.paymentLink?.url;
    if (!url) throw new Error("Square did not return a checkout link");
    rec.checkout = { ...rec.checkout!, squareOrderId: response.paymentLink?.orderId };
    await saveSheet(rec);
    return NextResponse.json({ url, ref });
  } catch (err) {
    console.error("gang sheet checkout: Square payment link failed", err);
    return NextResponse.json({ error: "Checkout isn't available right now. Text us at 281-344-1772 and we'll take your order." }, { status: 502 });
  }
}
