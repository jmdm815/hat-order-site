import { put, list } from "@vercel/blob";
import { isPersistent } from "./pricing-store";
import type { SanmarLivePriceRow } from "./sanmar-pricing";

// ---------------------------------------------------------------------------
// Last known good SanMar ACCOUNT prices, one Blob file per style.
//
// Every successful call to SanMar's pricing service (the shop's own signed-in
// account price, sale price included) is saved here. When SanMar is slow or
// down, quotes and product pages use this saved account price instead of the
// catalog LIST price, which runs higher than what the shop pays and made
// quotes look too expensive. The daily SanMar health check refreshes every
// style that's been quoted recently, so saved prices are normally < 1 day old.
// ---------------------------------------------------------------------------

export type SavedSanmarPrices = { style: string; rows: SanmarLivePriceRow[]; fetchedAt: string };

// A saved account price is trusted for this long. Past it, the price counts
// as unavailable (quotes block sending, same as the old list-price rule).
export const SAVED_PRICE_MAX_AGE_DAYS = 14;

const PREFIX = "sanmar-account-prices/";
const pathFor = (style: string) => `${PREFIX}${style.trim().toUpperCase()}.json`;

// Per-instance memory so a busy instance doesn't rewrite the same file on
// every request: rewrite only when prices changed or every 6 hours.
const lastWrite = new Map<string, { sig: string; at: number }>();
const REWRITE_MS = 6 * 60 * 60 * 1000;

export async function saveAccountPrices(style: string, rows: SanmarLivePriceRow[]): Promise<void> {
  if (!isPersistent() || !rows.length) return;
  const key = style.trim().toUpperCase();
  const sig = JSON.stringify(rows);
  const prev = lastWrite.get(key);
  if (prev && prev.sig === sig && Date.now() - prev.at < REWRITE_MS) return;
  const body: SavedSanmarPrices = { style: key, rows, fetchedAt: new Date().toISOString() };
  try {
    await put(pathFor(key), JSON.stringify(body), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
    lastWrite.set(key, { sig, at: Date.now() });
  } catch (err) {
    console.error(`sanmar-price-memory: save failed (${key})`, err);
  }
}

export async function loadAccountPrices(style: string): Promise<SavedSanmarPrices | null> {
  if (!isPersistent()) return null;
  const pathname = pathFor(style);
  try {
    const { blobs } = await list({ prefix: pathname, limit: 1 });
    const match = blobs.find((b) => b.pathname === pathname);
    if (!match) return null;
    const res = await fetch(match.url, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as SavedSanmarPrices;
    return Array.isArray(data?.rows) && data.rows.length ? data : null;
  } catch (err) {
    console.error(`sanmar-price-memory: load failed (${pathname})`, err);
    return null;
  }
}

export function ageDays(iso: string): number {
  return (Date.now() - new Date(iso).getTime()) / 86_400_000;
}
