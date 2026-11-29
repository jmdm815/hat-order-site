// Cart pricing shared by the shop UI (this site) and the checkout endpoint
// (hat-order-site app/api/shop/checkout imports this same file), so the total
// shown in the cart is computed exactly the way the charge is. Everything is
// in whole cents to avoid floating-point drift.
import catalog from "./catalog.json";

export type Product = (typeof catalog.products)[number];
export type Fulfillment = "ship" | "pickup";
export type CartItem = { slug: string; qty: number };
/** A DTF gang sheet saved by the designer (hat-order-site). The server re-reads
 *  the saved sheet by id and prices it from its own size, never from this. */
export type SheetLine = { id: string; number: string; lengthIn: number; qty: number };

export const shop = catalog;

export const activeProducts = (): Product[] => catalog.products.filter((p) => p.active);

export const findProduct = (slug: string): Product | undefined =>
  catalog.products.find((p) => p.slug === slug && p.active);

export const toCents = (dollars: number) => Math.round(dollars * 100);

export const money = (cents: number) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: catalog.currency });

export type PricedCart = {
  lines: { product: Product; qty: number; unitCents: number; lineCents: number }[];
  sheetLines: { sheet: SheetLine; label: string; unitCents: number; lineCents: number }[];
  itemCount: number;
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
};

/** Drops unknown/inactive products and clamps quantities to 1..maxPerItem. */
export function cleanCart(items: CartItem[]): CartItem[] {
  const out = new Map<string, number>();
  for (const it of items ?? []) {
    if (!it || typeof it.slug !== "string" || !findProduct(it.slug)) continue;
    const q = Math.floor(Number(it.qty));
    if (!Number.isFinite(q) || q < 1) continue;
    out.set(it.slug, Math.min(catalog.maxPerItem, (out.get(it.slug) ?? 0) + q));
  }
  return [...out].map(([slug, qty]) => ({ slug, qty }));
}

const SHEET_ID = /^[a-f0-9-]{36}$/;
const SHEET_NO = /^GS-[A-Z0-9]{4,10}$/;

/** Drops malformed sheets and unknown sizes, clamps copies, at most 20 sheets. */
export function cleanSheets(sheets: SheetLine[] | undefined): SheetLine[] {
  const out = new Map<string, SheetLine>();
  for (const s of sheets ?? []) {
    if (!s || typeof s.id !== "string" || !SHEET_ID.test(s.id) || typeof s.number !== "string" || !SHEET_NO.test(s.number)) continue;
    const lengthIn = Number(s.lengthIn);
    if (!catalog.dtf.sizes.some((z) => z.lengthIn === lengthIn)) continue;
    const q = Math.floor(Number(s.qty));
    if (!Number.isFinite(q) || q < 1) continue;
    out.set(s.id, { id: s.id, number: s.number, lengthIn, qty: Math.min(catalog.dtf.maxCopies, q) });
  }
  return [...out.values()].slice(0, 20);
}

/**
 * Shipping counts each product unit, plus one unit for all gang sheets together
 * (DTF film ships flat, so sheets alone cost the first-item rate once).
 */
export function shippingCents(itemCount: number, fulfillment: Fulfillment): number {
  if (fulfillment === "pickup" || itemCount === 0) return 0;
  return toCents(catalog.shipping.firstItem) + toCents(catalog.shipping.eachAdditional) * (itemCount - 1);
}

/** Tax is on the items only, matching Square, which doesn't tax the shipping fee. */
export function priceCart(items: CartItem[], fulfillment: Fulfillment, sheets: SheetLine[] = []): PricedCart {
  const lines = cleanCart(items).map(({ slug, qty }) => {
    const product = findProduct(slug)!;
    const unitCents = toCents(product.price);
    return { product, qty, unitCents, lineCents: unitCents * qty };
  });
  const sheetLines = cleanSheets(sheets).map((sheet) => {
    const unitCents = toCents(catalog.dtf.sizes.find((z) => z.lengthIn === sheet.lengthIn)!.price);
    return { sheet, label: `DTF gang sheet 24 × ${sheet.lengthIn} in`, unitCents, lineCents: unitCents * sheet.qty };
  });
  const productUnits = lines.reduce((n, l) => n + l.qty, 0);
  const itemCount = productUnits + sheetLines.reduce((n, l) => n + l.sheet.qty, 0);
  const subtotalCents = lines.reduce((n, l) => n + l.lineCents, 0) + sheetLines.reduce((n, l) => n + l.lineCents, 0);
  const ship = shippingCents(productUnits + (sheetLines.length ? 1 : 0), fulfillment);
  const taxCents = Math.round((subtotalCents * catalog.taxRatePercent) / 100);
  return { lines, sheetLines, itemCount, subtotalCents, shippingCents: ship, taxCents, totalCents: subtotalCents + ship + taxCents };
}

// ---------------------------------------------------------------- DTF sheets
export const dtf = catalog.dtf;

export type DtfPriced = {
  lengthIn: number;
  copies: number;
  unitCents: number;
  subtotalCents: number;
  shippingCents: number;
  taxCents: number;
  totalCents: number;
};

/** Prices one gang sheet order: copies of one 24"-wide sheet, one flat shipping charge. */
export function priceDtf(lengthIn: number, copies: number, fulfillment: Fulfillment): DtfPriced | null {
  const size = dtf.sizes.find((s) => s.lengthIn === lengthIn);
  if (!size) return null;
  const n = Math.min(dtf.maxCopies, Math.max(1, Math.floor(copies) || 1));
  const unitCents = toCents(size.price);
  const subtotalCents = unitCents * n;
  const shippingCents = fulfillment === "ship" ? toCents(dtf.shippingPerOrder) : 0;
  const taxCents = Math.round((subtotalCents * catalog.taxRatePercent) / 100);
  return { lengthIn, copies: n, unitCents, subtotalCents, shippingCents, taxCents, totalCents: subtotalCents + shippingCents + taxCents };
}
