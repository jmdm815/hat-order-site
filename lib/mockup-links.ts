import sharp from "sharp";
import type { QuoteRecord } from "./quotes-store";
import { getJobFolderMockups } from "./quotes-store";
import { isTrustedBlobUrl } from "./item-photo";

// ---------------------------------------------------------------------------
// Job-folder mock-ups linked to quote/invoice lines, loaded for PDF rendering
// ---------------------------------------------------------------------------
// Returns lineId -> images (smallish JPEG buffers) for every mock-up linked
// to that line. `audience: "customer"` (quote/invoice PDFs the customer sees)
// skips mock-ups with showOnQuote === false; internal copies get them all.
// A failed image fetch just leaves that image off — never fails the PDF.
// ---------------------------------------------------------------------------

export type LineMockupImage = { id: string; buffer: Buffer; location?: string };
export type LineMockups = Record<string, LineMockupImage[]>;

// "Front · Embroidery" — the location and decoration type, whichever are set.
export function mockupLabel(m: { location?: string; method?: string }): string | undefined {
  return [m.location, m.method].map((s) => s?.trim()).filter(Boolean).join(" · ") || undefined;
}

async function fetchMockupImage(blobUrl: string, token: string): Promise<Buffer | null> {
  if (!isTrustedBlobUrl(blobUrl)) return null;
  try {
    const res = await fetch(blobUrl, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (!res.ok) return null;
    return await sharp(Buffer.from(await res.arrayBuffer()))
      .flatten({ background: "#ffffff" })
      .resize(700, 700, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
  } catch (err) {
    console.error("mockup-links: fetch failed", err);
    return null;
  }
}

export async function loadLineMockups(record: QuoteRecord, audience: "customer" | "internal"): Promise<LineMockups> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const mockups = getJobFolderMockups(record.jobFolder).filter(
    (m) => m.lineIds?.length && (audience === "internal" || m.showOnQuote !== false),
  );
  if (!token || mockups.length === 0) return {};
  const loaded = await Promise.all(mockups.map(async (m) => ({ m, buffer: await fetchMockupImage(m.blobUrl, token) })));
  const out: LineMockups = {};
  for (const { m, buffer } of loaded) {
    if (!buffer) continue;
    for (const lineId of m.lineIds ?? []) {
      (out[lineId] ??= []).push({ id: m.id, buffer, location: mockupLabel(m) });
    }
  }
  return out;
}

// Mock-ups not linked to any line (e.g. uploaded from the order page's
// "Mock-up approval" box) — shown in their own section on the work order so
// production still sees them. Internal use only.
export async function loadUnlinkedMockups(record: QuoteRecord): Promise<LineMockupImage[]> {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const mockups = getJobFolderMockups(record.jobFolder).filter((m) => !m.lineIds?.length && m.blobUrl);
  if (!token || mockups.length === 0) return [];
  const loaded = await Promise.all(mockups.map(async (m) => ({ m, buffer: await fetchMockupImage(m.blobUrl, token) })));
  return loaded.flatMap(({ m, buffer }) => (buffer ? [{ id: m.id, buffer, location: mockupLabel(m) }] : []));
}
