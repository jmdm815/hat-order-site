import { put, list } from "@vercel/blob";
import { v4 as uuid } from "uuid";
import type { ComputedQuote, QuoteInput } from "./quote";
import type { QuoteRecord, QuoteRecordStatus } from "./quotes-store";
import { isPersistent } from "./pricing-store";

// ---------------------------------------------------------------------------
// Sales team TEST quotes and invoices
// ---------------------------------------------------------------------------
// Completely separate from the real admin quotes (lib/quotes-store.ts): one
// private blob per rep at sales-test/<repId>.json. Numbers are prefixed
// "TEST-" so a test record can never be mistaken for a real one. Nothing in
// the admin reads this file.
// ---------------------------------------------------------------------------

type TestFile = { records: QuoteRecord[]; nextQuote: number; nextInvoice: number };

const memory = new Map<string, TestFile>();

function pathFor(repId: string): string {
  return `sales-test/${repId.replace(/[^A-Za-z0-9_-]/g, "")}.json`;
}

async function readFile(repId: string): Promise<TestFile> {
  const empty: TestFile = { records: [], nextQuote: 1001, nextInvoice: 5001 };
  if (!isPersistent()) return memory.get(repId) ?? empty;
  try {
    const pathname = pathFor(repId);
    const { blobs } = await list({ prefix: pathname, limit: 1 });
    const match = blobs.find((b) => b.pathname === pathname);
    if (!match) return empty;
    const sep = match.url.includes("?") ? "&" : "?";
    const res = await fetch(`${match.url}${sep}t=${Date.now()}`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
    });
    if (!res.ok) return empty;
    return (await res.json()) as TestFile;
  } catch (err) {
    console.error("sales-test-store: read failed", err);
    return empty;
  }
}

async function writeFile(repId: string, file: TestFile): Promise<boolean> {
  memory.set(repId, file);
  if (!isPersistent()) return false;
  try {
    await put(pathFor(repId), JSON.stringify(file), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
    return true;
  } catch (err) {
    console.error("sales-test-store: write failed", err);
    return false;
  }
}

export async function listTestRecords(repId: string): Promise<QuoteRecord[]> {
  const file = await readFile(repId);
  return file.records
    .filter((r) => !r.deletedAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getTestRecord(repId: string, id: string): Promise<QuoteRecord | undefined> {
  const file = await readFile(repId);
  return file.records.find((r) => r.id === id && !r.deletedAt);
}

function stamp(file: TestFile, kind: QuoteRecordStatus): Partial<QuoteRecord> {
  return kind === "invoice"
    ? { invoiceNumber: `TEST-INV-${file.nextInvoice++}`, invoiceStatus: "unpaid" }
    : { quoteNumber: `TEST-Q-${file.nextQuote++}` };
}

export async function createTestRecord(
  repId: string,
  input: QuoteInput,
  computed: ComputedQuote,
  kind: QuoteRecordStatus
): Promise<{ record: QuoteRecord; persisted: boolean }> {
  const file = await readFile(repId);
  const now = new Date().toISOString();
  const record = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    contentUpdatedAt: now,
    input,
    computed,
    status: kind,
    ...stamp(file, kind),
  } as QuoteRecord;
  file.records.push(record);
  return { record, persisted: await writeFile(repId, file) };
}

export async function updateTestRecord(
  repId: string,
  id: string,
  input: QuoteInput,
  computed: ComputedQuote
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const file = await readFile(repId);
  const i = file.records.findIndex((r) => r.id === id && !r.deletedAt);
  if (i < 0) return { record: null, persisted: true };
  const now = new Date().toISOString();
  file.records[i] = { ...file.records[i], input, computed, updatedAt: now, contentUpdatedAt: now };
  return { record: file.records[i], persisted: await writeFile(repId, file) };
}

export async function deleteTestRecord(repId: string, id: string): Promise<boolean> {
  const file = await readFile(repId);
  const rec = file.records.find((r) => r.id === id && !r.deletedAt);
  if (!rec) return false;
  rec.deletedAt = new Date().toISOString();
  await writeFile(repId, file);
  return true;
}

export async function convertTestRecord(
  repId: string,
  id: string
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const file = await readFile(repId);
  const quote = file.records.find((r) => r.id === id && !r.deletedAt);
  if (!quote) return { record: null, persisted: true };
  if (quote.linkedInvoiceId) {
    const linked = file.records.find((r) => r.id === quote.linkedInvoiceId && !r.deletedAt);
    if (linked) return { record: linked, persisted: true };
  }
  const now = new Date().toISOString();
  const invoice = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    contentUpdatedAt: now,
    input: quote.input,
    computed: quote.computed,
    status: "invoice",
    convertedAt: now,
    linkedQuoteId: quote.id,
    linkedQuoteNumber: quote.quoteNumber,
    ...stamp(file, "invoice"),
  } as QuoteRecord;
  quote.linkedInvoiceId = invoice.id;
  quote.linkedInvoiceNumber = invoice.invoiceNumber;
  quote.archivedAt = now;
  quote.archiveReason = "converted";
  quote.updatedAt = now;
  file.records.push(invoice);
  return { record: invoice, persisted: await writeFile(repId, file) };
}

export async function duplicateTestRecord(
  repId: string,
  id: string,
  kind: QuoteRecordStatus
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const file = await readFile(repId);
  const source = file.records.find((r) => r.id === id && !r.deletedAt);
  if (!source) return { record: null, persisted: true };
  const now = new Date().toISOString();
  const record = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    contentUpdatedAt: now,
    input: source.input,
    computed: source.computed,
    status: kind,
    ...stamp(file, kind),
  } as QuoteRecord;
  file.records.push(record);
  return { record, persisted: await writeFile(repId, file) };
}
