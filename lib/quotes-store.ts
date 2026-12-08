import { put, list, BlobPreconditionFailedError, del } from "@vercel/blob";
import { v4 as uuid } from "uuid";
import { createHash } from "node:crypto";
import { ComputedQuote, QuoteInput } from "./quote";
import { isPersistent } from "./pricing-store";

// ---------------------------------------------------------------------------
// Saved quotes / invoices store
// ---------------------------------------------------------------------------
// Persists quotes built in the admin Quote Builder so they live on the site
// instead of only existing for as long as the browser tab stays open. A
// saved record keeps BOTH the raw input (so it can be reopened and edited)
// and a computed pricing snapshot from the moment it was last saved — the
// snapshot is what PDFs are rendered from, so a quote or invoice a customer
// already received never silently changes if catalog/decoration pricing is
// edited later.
//
// A record starts life as a "quote". Converting it to an "invoice" assigns
// a sequential invoice number and an unpaid payment status; from there its
// payment status can be updated (unpaid / partially_paid / paid).
//
// Persistence: ONE JSON blob PER QUOTE (quotes/{id}.json), not a single
// combined quotes.json array the way most other admin stores in this
// codebase work (lib/decoration-types-store.ts, lib/setup-charges-store.ts,
// etc). That single-blob-list design previously used here did a
// non-atomic read-the-whole-list -> modify -> write-the-whole-list-back on
// *every* create/update/delete — so any two saves anywhere in the store
// racing within the same stretch of time would silently lose whichever one
// wrote last (a classic lost update). This was confirmed happening live:
// a quote saved successfully (the API call returned persisted: true) could
// vanish entirely moments later because a second, unrelated save overwrote
// the whole list without it, which is also what produced the "quote not
// found" errors on save/PDF-download the admin ran into. Giving every quote
// its own blob path means two saves to two *different* quotes can never
// race with each other — they touch different files; only two concurrent
// saves of the literal same quote id can still race, a far narrower and
// rarer case. Reads always go straight to Blob (no indefinite in-memory
// cache to go stale across serverless instances); the in-memory fallback
// below is only used when Blob isn't connected at all.
// ---------------------------------------------------------------------------

export type QuoteRecordStatus = "quote" | "invoice";
export type InvoicePaymentStatus = "unpaid" | "partially_paid" | "paid";

export type QuoteRecord = {
  id: string;
  // Human-readable sequential number assigned at creation (e.g. "QT-1001"),
  // distinct from `id` (an opaque uuid used for the blob path/URL) — shown
  // to the admin and on quote PDFs instead of the uuid. See
  // nextQuoteNumber() below. Optional only because records saved before
  // this field existed don't have one; createQuote always sets it on any
  // new record going forward.
  quoteNumber?: string;
  // Set when an automated creator (inbox watcher) passed one, e.g.
  // "email:purchasing:<messageId>" — saving again with it returns this record.
  dedupeKey?: string;
  // Potential quote — a draft the inbox watcher (or anyone) started that
  // Jhairson hasn't accepted yet. Shown only in the "Potential Quotes" tab,
  // never in the Quotes to-do list. Gets no QT number until it's promoted
  // (setQuotePotential(id, false)).
  potential?: boolean;
  promotedAt?: string;
  createdAt: string;
  updatedAt: string;
  // When the quote's content (customer, lines, terms…) was last saved —
  // unlike updatedAt, not bumped by payments, job folders or pay links.
  // The builder uses it to warn when someone else edited the same quote.
  contentUpdatedAt?: string;
  input: QuoteInput;
  computed: ComputedQuote;
  status: QuoteRecordStatus;
  invoiceNumber?: string;
  invoiceStatus?: InvoicePaymentStatus;
  convertedAt?: string;
  paidAt?: string;
  // paymentLinkUrl/paymentLinkId/squareOrderId: legacy Square-hosted "Pay
  // online" checkout link fields (lib/square-payment-links.ts). The admin UI
  // no longer creates these — every record now hands the customer this
  // site's own permanent, branded /pay/[id] page instead (see
  // app/api/pay/[id]/route.ts and the "Copy pay page link" buttons in
  // AdminSavedQuotesList.tsx / AdminInvoicePaymentModal.tsx), which supports
  // both quotes and invoices and never changes URL. These three fields are
  // kept only so a record that already had a Square link from before this
  // change keeps working: squareOrderId still lets a Square webhook event
  // (app/api/webhooks/square/route.ts) match back to the record and record
  // the payment, and paymentLinkUrl/paymentLinkId are otherwise inert.
  // squarePaymentId is filled in once a charge actually completes (or once
  // an admin manually enters/confirms one). paymentLinkAmount/
  // paymentLinkKind now record the admin's chosen "amount to pay" for the
  // /pay/[id] page's pre-fill (see setSuggestedPaymentAmount below) — "full"
  // auto-tracks the record's current total, "deposit-percent" auto-tracks
  // the quote's payment-terms deposit, "deposit-fixed" is a specific dollar
  // figure the admin typed by hand and is never silently recalculated.
  paymentLinkUrl?: string;
  paymentLinkId?: string;
  squareOrderId?: string;
  squarePaymentId?: string;
  paymentLinkAmount?: number;
  paymentLinkKind?: "full" | "deposit-percent" | "deposit-fixed";
  // Running total actually collected on this invoice (dollars), and a log of
  // each individual payment — populated by real card charges made through
  // the branded /pay/[id] page (app/api/pay/[id]/route.ts,
  // recordInvoicePayment() below), which supports partial payments/deposits.
  // The three "Mark paid"/"Mark unpaid" admin buttons also keep this in
  // sync for the unambiguous full-paid/full-unpaid cases (see
  // setInvoicePaymentStatus) so the pay page's balance-due figure never
  // disagrees with what the admin sees. invoiceStatus is still the
  // source of truth for which banner/buttons show in the admin UI and on
  // PDFs; amountPaid is the source of truth for "how much is actually left
  // to pay" on the customer-facing pay page.
  amountPaid?: number;
  payments?: InvoicePaymentEntry[];
  // Soft delete — set by deleteQuote() ("Move to Recently deleted" in the
  // admin UI) instead of removing the blob outright, so a mis-click doesn't
  // instantly lose a quote/invoice. getQuotes() excludes anything with this
  // set; getDeletedQuotes() returns only records with this set, for the
  // admin's "Recently deleted" view. purgeExpiredDeletedQuotes() hard-deletes
  // (permanentlyDeleteQuote) anything that's been sitting here more than
  // DELETED_RETENTION_DAYS — called opportunistically from getDeletedQuotes()
  // and from the scheduled app/api/cron/purge-deleted-quotes route, so it
  // happens on a real cadence even if nobody opens that admin tab.
  deletedAt?: string;
  // Optional reason the admin typed when deleting (shown in Recently deleted).
  deleteReason?: string;
  // Archived — hidden from the normal Quotes/Invoices list (which is the
  // shop's to-do list) but kept forever and still counted everywhere else
  // (reports, customer history, payments). A quote is archived
  // automatically when it's converted to an invoice ("converted"), or by
  // hand ("manual").
  archivedAt?: string;
  archiveReason?: "converted" | "manual";
  // Quote -> invoice linking. A quote and the invoice made from it are now
  // two separate records, each with its own full life in its own tab (see
  // AdminQuotesTab), rather than one record that flips its `status` field
  // in place — that let an invoice's own history erase the quote it came
  // from. Conversion is one-directional (quotes convert to invoices, never
  // the reverse) — convertQuoteToInvoice() sets these on both sides. The
  // *Number fields are denormalized copies of the linked record's
  // quoteNumber/invoiceNumber, purely so the admin list/builder can show
  // "from quote QT-1001" without an extra fetch — they're not re-synced if
  // the linked record is later renumbered (never happens today) or deleted
  // (the admin UI treats a dangling link as informational only and doesn't
  // try to navigate to a 404).
  linkedInvoiceId?: string;
  linkedInvoiceNumber?: string;
  linkedQuoteId?: string;
  linkedQuoteNumber?: string;
  // "Job folder" — a 2-page production packet the admin can generate for
  // this quote/invoice (see lib/quote-pdf.ts's renderJobFolderPdf): page 1
  // is the existing no-pricing "work order" PDF, page 2 is a garment
  // mock-up image plus a list of where to find each print file (e.g. on a
  // mounted Google Drive), so a production employee has everything in one
  // handout. Both pieces are optional/independent — a record can have
  // print files with no mock-up yet, or vice versa — and persist across
  // edits until the admin changes them again.
  jobFolder?: JobFolderData;
  // Present only on ORDER records (the Orders section). An order is the one
  // editable record; its quote (QT-<n>) and invoice (INV-<n>) are just two
  // printouts of it, sharing order.number. Order records are stored as
  // status "invoice" so payments, pay links and the invoice PDF work as-is,
  // and they're left out of the classic Quotes/Invoices lists.
  order?: OrderInfo;
  // Mock-up approval requests sent to the customer (see /approve/[token]),
  // plus approvals the shop recorded by hand.
  approvals?: MockupApproval[];
  // The shop decided this order doesn't need a mock-up approval.
  approvalWaived?: { at: string; note?: string };
};

export type OrderStage = "quote" | "order" | "invoiced" | "paid" | "done";
export const ORDER_STAGES: OrderStage[] = ["quote", "order", "invoiced", "paid", "done"];

export type OrderSentDoc = {
  id: string;
  doc: "quote" | "invoice";
  to: string[];
  sentAt: string;
  // Private Blob copy of the exact PDF that was emailed. Never changes.
  blobUrl?: string;
};

export type OrderInfo = {
  number: string; // "1074" — QT-1074 / INV-1074
  stage: OrderStage;
  stageAt?: Partial<Record<OrderStage, string>>;
  sent?: OrderSentDoc[];
};

export type ApprovalMethod = "in_person" | "text" | "email" | "phone" | "other";
export const APPROVAL_METHOD_LABEL: Record<ApprovalMethod, string> = {
  in_person: "In person",
  text: "Text message",
  email: "Email",
  phone: "Phone call",
  other: "Other",
};

export type ApprovalCheckId = "spelling" | "colors" | "artwork" | "placement" | "final";
export const APPROVAL_CHECKS: { id: ApprovalCheckId; text: string }[] = [
  { id: "spelling", text: "I checked the spelling of every word, name, phone number and email in the design." },
  { id: "colors", text: "I checked the colors. I understand thread and ink colors can look slightly different from my screen." },
  { id: "artwork", text: "I checked that this is the correct, most recent version of my logo and artwork." },
  { id: "placement", text: "I checked where the design goes on each item and how big it is." },
  { id: "final", text: "I understand my order will be produced exactly as shown, and mistakes I approve here can't be fixed for free after production." },
];

export type MockupApproval = {
  id: string;
  tokenHash: string; // sha256 of the link token, used to look the link up
  token: string; // kept (admin-only record) so the link can be copied again
  createdAt: string;
  message?: string;
  // The exact images the customer is approving, frozen at send time.
  mockups: { id: string; blobUrl: string; label?: string }[];
  status: "pending" | "approved" | "changes" | "cancelled";
  // Set when the shop marked it approved by hand (no link answered).
  manual?: { method: ApprovalMethod };
  response?: {
    at: string;
    name: string;
    initials?: string;
    checks?: ApprovalCheckId[];
    note?: string;
    ip?: string;
    userAgent?: string;
  };
};

export type JobFolderPrintFile = {
  id: string;
  // Freeform — "Front", "Back", "Left Sleeve", "Right Sleeve", or whatever
  // the admin types (AdminJobFolderModal.tsx suggests the common ones via a
  // <datalist> but never restricts to them).
  label: string;
  // Where to find the actual print file — a plain string the admin pastes
  // in themselves (e.g. a path copied from Finder's "Copy as Pathname" on a
  // mounted Google Drive folder, or a Google Drive share link). A website
  // cannot read a real OS file path back from a file picker for security
  // reasons in any browser, so this is intentionally just text instead of
  // a true file reference — see AdminJobFolderModal.tsx's "Browse…" helper,
  // which can still fill in the filename portion for convenience. When the
  // file was chosen with "Pick from Google Drive", this is filled in
  // automatically with its full Drive folder chain (e.g. "My Drive/
  // Customers/Sugar Mill/FRONT.pdf") — see lib/drive-location.ts.
  path: string;
  // Direct Google Drive link to the file (webViewLink), set only when it was
  // chosen with "Pick from Google Drive". Kept for reference only — the
  // modal and job-folder PDF show just the folder path (shop request).
  url?: string;
  // Which of the order's line items this file is for — e.g. an adult print
  // for "ST450 Black (49)" + "ST450 True Royal (51)" and a separate youth
  // print for "YST450 True Royal (15)". Stored as the short line labels
  // shown in AdminJobFolderModal.tsx (printFileLineLabel) at the time of
  // saving, not re-validated later. Empty/undefined means "all items".
  appliesTo?: string[];
};

// One garment mock-up image on the job folder's production sheet — e.g. a
// "Front — Left Chest" and a "Back — Upper Back" image shown side by side.
export type JobFolderMockup = {
  id: string;
  blobUrl: string; // private Vercel Blob URL (served via lib/item-photo.ts)
  location?: string; // print location shown as the image's pill label
  // Decoration type for this image, e.g. "Embroidery" or "DTF Print" —
  // shown next to the location on the work order and production sheet.
  method?: string;
  lineItemLabel?: string; // which line item it depicts, or "For reference only" (legacy text link)
  // Quote/invoice lines this mock-up belongs to (QuoteLineInput.lineId) —
  // one mock-up can cover several lines (e.g. the same left-chest logo on
  // polos and jackets). Empty/undefined = not linked ("for reference only").
  lineIds?: string[];
  // Show this mock-up under its linked line(s) on the customer quote/invoice
  // PDF. Defaults to true once linked; internal/work-order copies always show it.
  showOnQuote?: boolean;
};

// Heat-press settings printed in the production sheet's Heat / Press time
// boxes. Copied from a saved preset (lib/press-presets-store.ts) when picked,
// then editable per job — so editing or deleting a preset later never
// changes what an existing job folder says.
export type JobFolderPress = {
  id?: string; // set on entries in JobFolderData.pressSettings
  // Line items this setting is for (same short labels as print files'
  // appliesTo, e.g. "ST450 Black (49)"); empty/undefined = all items.
  appliesTo?: string[];
  presetId?: string;
  name?: string;
  heat: string;
  time: string;
  pressure?: string;
  notes?: string;
};

export type JobFolderData = {
  // Mock-up images for the production sheet (up to 4). Older records only
  // have the single mockupImageBlobUrl/mockupLineItemLabel below — read
  // through getJobFolderMockups(), which folds that in as one entry.
  mockups?: JobFolderMockup[];
  // Heat-press settings — one per material when an order mixes them (e.g.
  // cotton tees vs. polyester), each with its own appliesTo. Older records
  // have the single `press` below; read through getJobFolderPressSettings().
  pressSettings?: JobFolderPress[];
  press?: JobFolderPress;
  // The raw, private Vercel Blob URL (never shown to the client directly —
  // see lib/item-photo.ts's itemPhotoUrl(), reused here as-is since it's
  // just a generic "serve a private blob" proxy). Undefined once no
  // mock-up has been uploaded (or after one's removed).
  mockupImageBlobUrl?: string;
  // Which line item this mock-up actually depicts — a quote/invoice can
  // have several garments, so a single mock-up image needs to say which one
  // it's for rather than leaving staff to guess. Set at upload time
  // (AdminJobFolderModal.tsx prompts for this whenever the order has line
  // items) to either a line item's own label (see QuoteRecord's
  // computed.lines — the same text shown in the picker, e.g. "24 x Gildan
  // 5000 - Navy", not re-derived or re-validated against the order later)
  // or the literal string "For reference only" when it doesn't represent
  // any specific line (a general layout mock-up, a style reference, etc.)
  // or the order has no line items to assign to. Undefined only for a
  // mock-up uploaded before this field existed.
  mockupLineItemLabel?: string;
  printFiles: JobFolderPrintFile[];
};

// How long a soft-deleted quote/invoice stays in "Recently deleted" before
// it's purged for good.
export const DELETED_RETENTION_DAYS = 5;

export type InvoicePaymentEntry = {
  id: string;
  amount: number; // dollars
  method: "square_card" | "manual";
  squarePaymentId?: string;
  // How a "manual" payment was actually collected (cash in hand, a check,
  // etc.) — unset/irrelevant for method: "square_card" since that's always a
  // card charge. Shown in the admin payment-history list.
  tender?: "cash" | "check" | "card" | "shopvox" | "zelle" | "other";
  // Check number, for tender: "check" payments.
  checkNumber?: string;
  // Bank/processor reference for the payment — e.g. the Chase Zelle
  // "Transaction number". Printed on the payment receipt; also used to
  // avoid recording the same Zelle alert twice.
  transactionId?: string;
  createdAt: string;
  note?: string;
};

const PREFIX = "quotes/";
// The old, pre-migration combined-list blob — see "Legacy migration" below.
const LEGACY_PATHNAME = "quotes.json";

function pathFor(id: string): string {
  return `${PREFIX}${id}.json`;
}

// Non-persistent fallback only (Blob not connected at all) — every write
// still lands here too, just so a same-instance read-after-write works out
// of the box in that mode, same as the rest of this codebase.
let memoryIndex: Map<string, QuoteRecord> | null = null;

function memoryList(): QuoteRecord[] {
  return memoryIndex ? Array.from(memoryIndex.values()) : [];
}

async function fetchBlobJson<T>(pathname: string): Promise<T | null> {
  try {
    const { blobs } = await list({ prefix: pathname, limit: 1 });
    const match = blobs.find((b) => b.pathname === pathname);
    if (!match) return null;
    // A unique query string on every read so Blob's CDN can't hand back a
    // cached copy from before the latest write (overwrites keep the same
    // URL) — without it, a save could take minutes to show up in PDFs.
    const sep = match.url.includes("?") ? "&" : "?";
    const res = await fetch(`${match.url}${sep}t=${Date.now()}`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch (err) {
    console.error(`quotes-store: blob read failed (${pathname})`, err);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Legacy migration — one-time, per warm instance (memoized via this
// promise so concurrent calls don't all kick it off at once). Reads the
// old combined quotes.json blob (if it still exists) and writes out any
// record from it that doesn't already have its own quotes/{id}.json yet,
// so quotes saved before this store switched to per-record blobs aren't
// orphaned. Safe to run more than once — it only ever adds a record that's
// missing, never overwrites one that's already been migrated or
// since-updated under the new scheme.
// ---------------------------------------------------------------------------
let legacyMigration: Promise<void> | null = null;

function migrateLegacyIfNeeded(): Promise<void> {
  if (!isPersistent()) return Promise.resolve();
  if (!legacyMigration) {
    legacyMigration = (async () => {
      try {
        const legacy = await fetchBlobJson<QuoteRecord[]>(LEGACY_PATHNAME);
        if (!legacy || legacy.length === 0) return;
        await Promise.all(
          legacy.map(async (record) => {
            if (!record?.id) return;
            const already = await fetchBlobJson<QuoteRecord>(pathFor(record.id));
            if (already) return;
            try {
              await put(pathFor(record.id), JSON.stringify(record), {
                access: "private",
                addRandomSuffix: false,
                allowOverwrite: false,
                contentType: "application/json",
              });
            } catch (err) {
              console.error(`quotes-store: legacy migration write failed for ${record.id}`, err);
            }
          })
        );
      } catch (err) {
        console.error("quotes-store: legacy migration failed", err);
      }
    })();
  }
  return legacyMigration;
}

async function readRecord(id: string): Promise<QuoteRecord | null> {
  await migrateLegacyIfNeeded();
  if (!isPersistent()) return memoryIndex?.get(id) ?? null;
  return fetchBlobJson<QuoteRecord>(pathFor(id));
}

// Read a record together with the ETag of the exact copy that was read, so
// a later write can say "only if nobody saved in between" (ifMatch).
async function readRecordVersioned(id: string): Promise<{ record: QuoteRecord | null; etag?: string }> {
  await migrateLegacyIfNeeded();
  if (!isPersistent()) return { record: memoryIndex?.get(id) ?? null };
  const norm = (e: string | null | undefined) => (e ?? "").replace(/^W\//, "").replace(/"/g, "");
  try {
    const pathname = pathFor(id);
    for (let attempt = 0; attempt < 3; attempt++) {
      const { blobs } = await list({ prefix: pathname, limit: 1 });
      const match = blobs.find((b) => b.pathname === pathname);
      if (!match) return { record: null };
      const sep = match.url.includes("?") ? "&" : "?";
      const res = await fetch(`${match.url}${sep}t=${Date.now()}`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
      });
      if (!res.ok) return { record: null };
      const record = (await res.json()) as QuoteRecord;
      // The listed ETag is the one ifMatch understands. If the copy we
      // downloaded says it's a different version, the two reads disagree
      // (a save just landed): read again instead of pairing them.
      const served = res.headers.get("etag");
      if (served && norm(served) !== norm(match.etag) && attempt < 2) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      return { record, etag: match.etag || undefined };
    }
    return { record: null };
  } catch (err) {
    console.error(`quotes-store: versioned read failed (${id})`, err);
    return { record: null };
  }
}

// Read-modify-write that can't overwrite someone else's save. Two requests
// touching the same record at once (e.g. the editor's background save and
// "Record payment") used to race: the slower one wrote back the copy it had
// read, silently erasing the other's change (a recorded check vanished this
// way). Now the write only lands if the record is unchanged since it was
// read; otherwise it re-reads and applies the change again.
// `change` returns the new record, or null to leave the record as it is.
async function atomicUpdate(
  id: string,
  change: (record: QuoteRecord) => QuoteRecord | null
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { record: existing, etag } = await readRecordVersioned(id);
    if (!existing) return { record: null, persisted: true };
    const next = change(existing);
    if (!next) return { record: existing, persisted: true };
    if (!memoryIndex) memoryIndex = new Map();
    memoryIndex.set(next.id, next);
    if (!isPersistent()) return { record: next, persisted: false };
    try {
      await put(pathFor(next.id), JSON.stringify(next), {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        ...(etag ? { ifMatch: etag } : {}),
      });
      return { record: next, persisted: true };
    } catch (err) {
      if (err instanceof BlobPreconditionFailedError) {
        await new Promise((r) => setTimeout(r, 150 + Math.random() * 250 * (attempt + 1)));
        continue;
      }
      console.error("quotes-store: blob write failed", err);
      return { record: next, persisted: false };
    }
  }
  console.error(`quotes-store: gave up saving ${id} after repeated conflicts`);
  return { record: null, persisted: false };
}

async function writeRecord(record: QuoteRecord): Promise<{ persisted: boolean }> {
  if (!memoryIndex) memoryIndex = new Map();
  memoryIndex.set(record.id, record);
  if (!isPersistent()) return { persisted: false };
  try {
    await put(pathFor(record.id), JSON.stringify(record), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
    });
    return { persisted: true };
  } catch (err) {
    console.error("quotes-store: blob write failed", err);
    return { persisted: false };
  }
}

async function removeRecord(id: string): Promise<{ persisted: boolean }> {
  memoryIndex?.delete(id);
  if (!isPersistent()) return { persisted: false };
  try {
    await del(pathFor(id));
    return { persisted: true };
  } catch (err) {
    console.error("quotes-store: blob delete failed", err);
    return { persisted: false };
  }
}

// Every record, soft-deleted or not — the shared fetch-all used by
// getQuotes() (live records), getDeletedQuotes() ("Recently deleted"), and
// purgeExpiredDeletedQuotes(). Not exported: callers always want one of
// those three, which make the "what counts as visible" decision explicit.
async function getAllRecordsRaw(): Promise<QuoteRecord[]> {
  await migrateLegacyIfNeeded();
  if (!isPersistent()) {
    return memoryList().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  try {
    const { blobs } = await list({ prefix: PREFIX });
    const records = await Promise.all(
      blobs.map(async (b) => {
        try {
          const res = await fetch(b.url, {
            cache: "no-store",
            headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
          });
          if (!res.ok) return null;
          return (await res.json()) as QuoteRecord;
        } catch {
          return null;
        }
      })
    );
    const valid = records.filter((r): r is QuoteRecord => r !== null);
    return valid.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (err) {
    console.error("quotes-store: blob list failed", err);
    return memoryList().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

// Live quotes/invoices — what every existing list/number-assignment call
// expects (anything soft-deleted via deleteQuote() is hidden here, same as
// if it had actually been removed).
export async function getQuotes(): Promise<QuoteRecord[]> {
  const all = await getAllRecordsRaw();
  return all.filter((r) => !r.deletedAt);
}

// "Recently deleted" admin view — opportunistically purges anything past
// DELETED_RETENTION_DAYS first (see purgeExpiredDeletedQuotes), so simply
// opening this list is enough to keep it tidy even if the scheduled cron
// route never fires for some reason.
export async function getDeletedQuotes(): Promise<QuoteRecord[]> {
  await purgeExpiredDeletedQuotes();
  const all = await getAllRecordsRaw();
  return all
    .filter((r): r is QuoteRecord & { deletedAt: string } => Boolean(r.deletedAt))
    .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}

// Hard-deletes every soft-deleted record older than DELETED_RETENTION_DAYS.
// Called from getDeletedQuotes() (so the admin's own "Recently deleted" tab
// self-cleans) and from the scheduled app/api/cron/purge-deleted-quotes
// route (so it also happens on a real daily cadence without anyone opening
// that tab). Best-effort per record — one failed delete doesn't block the
// rest.
export async function purgeExpiredDeletedQuotes(): Promise<{ purged: number }> {
  const all = await getAllRecordsRaw();
  const cutoff = Date.now() - DELETED_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const expired = all.filter((r) => r.deletedAt && new Date(r.deletedAt).getTime() <= cutoff);
  let purged = 0;
  for (const r of expired) {
    try {
      await removeRecord(r.id);
      purged++;
    } catch (err) {
      console.error(`quotes-store: purge failed for ${r.id}`, err);
    }
  }
  return { purged };
}

export async function getQuote(id: string): Promise<QuoteRecord | undefined> {
  const record = await readRecord(id);
  return record ?? undefined;
}

// Numbers start from the highest one visible in the store (QT-1001 first),
// then are CLAIMED atomically: each number gets a marker blob written with
// allowOverwrite:false, which the Blob API rejects if it already exists.
// The store's list() can lag a few seconds behind a write, so two quotes
// saved close together used to see the same "max" and both get it (two
// QT-1025s on 11/10/26). The claim makes the second one move on to 1026.
function maxNumber(all: QuoteRecord[], field: "quoteNumber" | "invoiceNumber", re: RegExp, floor: number): number {
  let max = floor;
  for (const q of all) {
    const match = q[field]?.match(re);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return max;
}

const isAlreadyExists = (err: unknown) => err instanceof Error && /already exists/i.test(err.message);

// Writes `pathname` only if nothing is there yet. true = we own it,
// false = someone else already wrote it. Other errors are thrown.
async function claimBlob(pathname: string, body: string): Promise<boolean> {
  try {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
    });
    return true;
  } catch (err) {
    if (isAlreadyExists(err)) return false;
    throw err;
  }
}

async function claimNextNumber(start: number, format: (n: number) => string): Promise<string> {
  if (!isPersistent()) return format(start);
  for (let n = start, tries = 0; tries < 50; n++, tries++) {
    const label = format(n);
    try {
      if (await claimBlob(`quote-numbers/${label}.json`, JSON.stringify({ claimedAt: new Date().toISOString() }))) {
        return label;
      }
    } catch (err) {
      // Blob trouble other than "taken": fall back to the old behaviour
      // rather than failing the save.
      console.error(`quotes-store: number claim failed for ${label}`, err);
      return label;
    }
  }
  return format(start + 50);
}

async function nextQuoteNumber(all: QuoteRecord[]): Promise<string> {
  return claimNextNumber(maxNumber(all, "quoteNumber", /^QT-(\d+)$/, 1000) + 1, (n) => `QT-${n}`);
}

// Optional idempotency for automated creators (the inbox watcher): the
// first save with a given key claims quote-dedupe/<hash>.json pointing at
// its record id; any later save with the same key gets that record back
// instead of a new one. A claim blob (not a list() scan) so it holds even
// when the store hasn't caught up with the first save yet.
async function claimDedupe(dedupeKey: string | undefined, id: string): Promise<string | null> {
  if (!dedupeKey || !isPersistent()) return null;
  const path = `quote-dedupe/${createHash("sha256").update(dedupeKey).digest("hex")}.json`;
  try {
    if (await claimBlob(path, JSON.stringify({ id, dedupeKey }))) return null;
  } catch (err) {
    console.error("quotes-store: dedupe claim failed", err);
    return null;
  }
  const existing = await fetchBlobJson<{ id: string }>(path);
  return existing?.id ?? null;
}

export type CreateResult = { record: QuoteRecord; persisted: boolean; duplicateOf?: string };

async function existingFor(existingId: string): Promise<CreateResult> {
  // The first save may still be settling; retry briefly.
  for (let i = 0; i < 4; i++) {
    const record = await readRecord(existingId);
    if (record) return { record, persisted: true, duplicateOf: existingId };
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new QuoteDuplicatePendingError(existingId);
}

export class QuoteDuplicatePendingError extends Error {
  constructor(public existingId: string) {
    super(`A quote for this dedupeKey was already created (${existingId}) and is still saving`);
  }
}

export async function createQuote(
  input: QuoteInput,
  computed: ComputedQuote,
  dedupeKey?: string,
  opts: { potential?: boolean } = {}
): Promise<CreateResult> {
  const id = uuid();
  const existingId = await claimDedupe(dedupeKey, id);
  if (existingId) return existingFor(existingId);
  const all = await getQuotes();
  const now = new Date().toISOString();
  const record: QuoteRecord = {
    id,
    ...(dedupeKey ? { dedupeKey } : {}),
    ...(opts.potential ? { potential: true } : { quoteNumber: await nextQuoteNumber(all) }),
    createdAt: now,
    updatedAt: now,
    input,
    computed,
    status: "quote",
  };
  const { persisted } = await writeRecord(record);
  return { record, persisted };
}

// Creates a brand-new INVOICE directly — no quote step first. Used by the
// admin's "+ New invoice" button (as opposed to "+ New quote", which calls
// createQuote above), so a record can start life as an invoice the same way
// convertQuoteToInvoice's output does, just without a linked quote. There's
// no way back to a quote — conversion only runs quote -> invoice.
export async function createInvoice(
  input: QuoteInput,
  computed: ComputedQuote,
  dedupeKey?: string
): Promise<CreateResult> {
  const id = uuid();
  const existingId = await claimDedupe(dedupeKey, id);
  if (existingId) return existingFor(existingId);
  const all = await getQuotes();
  const now = new Date().toISOString();
  const record: QuoteRecord = {
    id,
    ...(dedupeKey ? { dedupeKey } : {}),
    createdAt: now,
    updatedAt: now,
    input,
    computed,
    status: "invoice",
    invoiceNumber: await nextInvoiceNumber(all),
    invoiceStatus: "unpaid",
  };
  const { persisted } = await writeRecord(record);
  return { record, persisted };
}

export async function updateQuoteContent(
  id: string,
  input: QuoteInput,
  computed: ComputedQuote
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  return atomicUpdate(id, (existing) => {
    const now = new Date().toISOString();
    // Keep stable line ids (job-folder mock-up links point at them) even when
    // the caller didn't send them back, and align computed lines with them.
    return ensureLineIds({
      ...existing,
      input: { ...input, lines: inheritLineIds(existing.input.lines, input.lines) },
      computed,
      updatedAt: now,
      contentUpdatedAt: now,
    });
  });
}

// Link (or unlink, with null) a quote/invoice to a saved customer — the
// customer page's "Link a quote or invoice". Only touches input.customerId,
// so it doesn't count as a content edit.
export async function setQuoteCustomerId(
  id: string,
  customerId: string | null
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const input = { ...existing.input };
  if (customerId) input.customerId = customerId;
  else delete input.customerId;
  const updated: QuoteRecord = { ...existing, input, updatedAt: new Date().toISOString() };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Soft delete — "Move to Recently deleted" in the admin UI. The record
// still exists (readRecord/getQuote can still find it) but drops out of
// getQuotes(), so it's gone from the normal Quotes/Invoices tabs. See
// restoreQuote() to undo this and permanentlyDeleteQuote() to actually
// remove it — purgeExpiredDeletedQuotes() calls the latter automatically
// after DELETED_RETENTION_DAYS.
export async function deleteQuote(id: string, reason?: string): Promise<{ deleted: boolean; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { deleted: false, persisted: true };
  const updated: QuoteRecord = {
    ...existing,
    deletedAt: new Date().toISOString(),
    deleteReason: reason?.trim() ? reason.trim().slice(0, 500) : undefined,
  };
  const { persisted } = await writeRecord(updated);
  return { deleted: true, persisted };
}

// Pulls a record back out of "Recently deleted". A no-op (but still
// succeeds) if it wasn't deleted in the first place.
export async function restoreQuote(id: string): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = { ...existing, deletedAt: undefined, deleteReason: undefined, updatedAt: new Date().toISOString() };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Archive / unarchive — see QuoteRecord.archivedAt.
export async function setQuoteArchived(
  id: string,
  archived: boolean,
  reason: "converted" | "manual" = "manual"
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = archived
    ? { ...existing, archivedAt: existing.archivedAt ?? new Date().toISOString(), archiveReason: existing.archiveReason ?? reason }
    : { ...existing, archivedAt: undefined, archiveReason: undefined };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Potential quotes: move a quote into (true) or out of (false) the
// "Potential Quotes" list. Promoting gives it a QT number if it has none.
export async function setQuotePotential(
  id: string,
  potential: boolean
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing || existing.status !== "quote") return { record: null, persisted: true };
  let updated: QuoteRecord;
  if (potential) {
    updated = { ...existing, potential: true, updatedAt: new Date().toISOString() };
  } else {
    const quoteNumber = existing.quoteNumber ?? (await nextQuoteNumber(await getQuotes()));
    updated = {
      ...existing,
      potential: undefined,
      quoteNumber,
      promotedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Actually removes the blob — the "Delete permanently" button in
// "Recently deleted", and what purgeExpiredDeletedQuotes() calls once a
// soft-deleted record ages out. Unlike deleteQuote(), this works whether or
// not the record is currently soft-deleted (the admin can always hard-delete
// something from Recently deleted, which by definition already is).
export async function permanentlyDeleteQuote(id: string): Promise<{ deleted: boolean; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { deleted: false, persisted: true };
  const { persisted } = await removeRecord(id);
  return { deleted: true, persisted };
}

async function nextInvoiceNumber(all: QuoteRecord[]): Promise<string> {
  return claimNextNumber(maxNumber(all.filter((r) => !r.order), "invoiceNumber", /^INV-(\d+)$/, 0) + 1, (n) => `INV-${String(n).padStart(4, "0")}`);
}

// Converts a quote into an invoice by creating a brand-new, separate invoice
// record (rather than flipping `status` on the same one) and linking the two
// — see the QuoteRecord.linkedInvoiceId/linkedQuoteId comment. This is what
// lets "Quotes" and "Invoices" live as genuinely separate admin tabs: the
// original quote keeps existing (and keeps showing up under Quotes) even
// after it's been invoiced, instead of disappearing into the invoice.
//
// Any Square payment-link/payment state already on the quote (a pre-invoice
// deposit — see recordInvoicePayment's comment) MOVES to the new invoice
// rather than being copied: the invoice is now the live financial document
// for this order, and leaving the same squareOrderId on two records would
// make findQuoteBySquareOrderId's webhook lookup ambiguous. The quote record
// is left with the garment/pricing content and the link back to its
// invoice, but no payment data of its own once this runs.
//
// Idempotent: calling this again on a quote that's already been converted
// just returns the existing linked invoice (unless that invoice was itself
// since deleted, in which case a new one is created, same as the first
// time) rather than minting a second invoice or erroring.
export async function convertQuoteToInvoice(
  id: string
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };

  if (existing.linkedInvoiceId) {
    const linked = await readRecord(existing.linkedInvoiceId);
    if (linked && !linked.deletedAt) {
      if (!existing.archivedAt) {
        await writeRecord({ ...existing, archivedAt: new Date().toISOString(), archiveReason: "converted" });
      }
      return { record: linked, persisted: true };
    }
  }

  // Scanning every quote for the current max invoice number (rather than a
  // dedicated counter) means two quotes converted at the exact same instant
  // could theoretically land on the same number — a narrow edge case, and
  // no narrower than the lost-update risk the per-record redesign above
  // specifically set out to close, so left as-is rather than adding a
  // separate counter blob for this one rare case.
  const all = await getQuotes();
  const now = new Date().toISOString();
  // A deposit may already have been collected on this record while it was
  // still a quote (see recordInvoicePayment's pre-invoice support) — carry
  // that over into the new invoice's status instead of resetting to
  // "unpaid" and losing track of money already in hand.
  const amountPaid = existing.amountPaid ?? 0;
  const grandTotal = existing.computed.grandTotal;
  const invoiceStatus: InvoicePaymentStatus =
    amountPaid <= 0 ? "unpaid" : amountPaid >= grandTotal - 0.005 ? "paid" : "partially_paid";

  const invoice: QuoteRecord = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    input: existing.input,
    computed: existing.computed,
    status: "invoice",
    invoiceNumber: await nextInvoiceNumber(all),
    invoiceStatus,
    convertedAt: now,
    paidAt: invoiceStatus === "paid" ? now : existing.paidAt,
    amountPaid: existing.amountPaid,
    payments: existing.payments,
    paymentLinkUrl: existing.paymentLinkUrl,
    paymentLinkId: existing.paymentLinkId,
    squareOrderId: existing.squareOrderId,
    squarePaymentId: existing.squarePaymentId,
    paymentLinkAmount: existing.paymentLinkAmount,
    paymentLinkKind: existing.paymentLinkKind,
    linkedQuoteId: existing.id,
    linkedQuoteNumber: existing.quoteNumber,
  };
  const updatedQuote: QuoteRecord = {
    ...existing,
    linkedInvoiceId: invoice.id,
    linkedInvoiceNumber: invoice.invoiceNumber,
    amountPaid: undefined,
    payments: undefined,
    paymentLinkUrl: undefined,
    paymentLinkId: undefined,
    squareOrderId: undefined,
    squarePaymentId: undefined,
    paymentLinkAmount: undefined,
    paymentLinkKind: undefined,
    // Converted quotes leave the Quotes to-do list automatically (kept, not deleted).
    potential: undefined,
    archivedAt: now,
    archiveReason: "converted",
    updatedAt: now,
  };

  const [invoiceWrite, quoteWrite] = await Promise.all([writeRecord(invoice), writeRecord(updatedQuote)]);
  return { record: invoice, persisted: invoiceWrite.persisted && quoteWrite.persisted };
}

// Creates an independent copy of a quote/invoice as a brand-new record of
// the requested kind — not a conversion and not a link back to the
// original (see convertQuoteToInvoice above for that); this is a plain
// "Create a copy" admin action for a repeat order or a near-duplicate quote
// for a different customer. The copy carries over the garments/pricing
// (input + computed) as a starting point the admin can then edit freely,
// but starts completely clean otherwise: its own new quote/invoice number,
// no payment history, no payment link, and no soft-delete state.
export async function duplicateQuote(
  id: string,
  kind: QuoteRecordStatus
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const source = await readRecord(id);
  if (!source) return { record: null, persisted: true };

  const all = await getQuotes();
  const now = new Date().toISOString();
  const record: QuoteRecord = {
    id: uuid(),
    createdAt: now,
    updatedAt: now,
    input: source.input,
    computed: source.computed,
    status: kind,
    // A quote copied from a Potential quote stays a Potential quote (no QT
    // number yet) so it lands next to the original instead of in Quotes.
    ...(kind === "invoice"
      ? { invoiceNumber: await nextInvoiceNumber(all), invoiceStatus: "unpaid" as InvoicePaymentStatus }
      : source.potential
        ? { potential: true }
        : { quoteNumber: await nextQuoteNumber(all) }),
  };
  const { persisted } = await writeRecord(record);
  return { record, persisted };
}

export async function setInvoicePaymentStatus(
  id: string,
  invoiceStatus: InvoicePaymentStatus
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const result = await atomicUpdate(id, (existing) => {
  if (existing.status !== "invoice") return null;
  const now = new Date().toISOString();
  const updated: QuoteRecord = {
    ...existing,
    invoiceStatus,
    // Keep amountPaid in sync for the two unambiguous cases — "paid" means
    // the full total was collected (by whatever means, e.g. cash/check),
    // "unpaid" means none of it was — so the /pay/[id] page's balance-due
    // figure never disagrees with what the admin just set here. For
    // "partially_paid" there's no dollar figure attached to this manual
    // button, so amountPaid is left as whatever recordInvoicePayment() has
    // already tracked from real payments (possibly 0, if this was set by
    // hand for an off-platform partial payment not tracked here).
    amountPaid:
      invoiceStatus === "paid"
        ? existing.computed.grandTotal
        : invoiceStatus === "unpaid"
          ? 0
          : existing.amountPaid,
    paidAt: invoiceStatus === "paid" ? now : undefined,
    updatedAt: now,
  };
  return updated;
  });
  // Callers treat a non-invoice as "not found".
  if (result.record && result.record.status !== "invoice") return { record: null, persisted: true };
  return result;
}

// Stores a freshly-created (or refreshed-in-place) Square "Pay online"
// payment link on a record — a quote (for a pre-invoice deposit) or an
// invoice. paymentLinkId/orderId are kept (not just the url) so a later
// Square webhook event, or a later edit's auto-refresh, can be matched back
// to this exact record/order.
export async function setInvoicePaymentLink(
  id: string,
  link: {
    url: string;
    paymentLinkId: string;
    orderId?: string;
    amount: number;
    kind: "full" | "deposit-percent" | "deposit-fixed";
  }
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = {
    ...existing,
    paymentLinkUrl: link.url,
    paymentLinkId: link.paymentLinkId,
    squareOrderId: link.orderId ?? existing.squareOrderId,
    paymentLinkAmount: link.amount,
    paymentLinkKind: link.kind,
    updatedAt: new Date().toISOString(),
  };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Persists the admin's chosen "amount to pay" for this record's permanent,
// branded pay page (app/pay/[id]) — called from
// app/api/admin/quotes/[id]/payment-link/route.ts (the admin's "Save
// deposit amount" action) and from this record's own save handler
// (app/api/admin/quotes/[id]/route.ts) when a "full"/"deposit-percent"
// suggestion needs to track an edit. Reuses the paymentLinkAmount/
// paymentLinkKind fields a Square-hosted link used to use (see the comment
// on those fields above) but never creates or touches a Square Payment
// Link/Order — the customer-facing link is always this one permanent URL,
// and this amount only pre-fills its "Amount to pay" field; the customer
// can still type a different amount there, up to the current balance.
export async function setSuggestedPaymentAmount(
  id: string,
  suggestion: { amount: number; kind: "full" | "deposit-percent" | "deposit-fixed" },
  // The record as just written by the caller, when it has one. Blob reads
  // right after a write can still return the previous version, so
  // re-reading here would write the OLD content back over a fresh edit
  // (this silently reverted price changes saved through PUT).
  base?: QuoteRecord
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = base ?? (await readRecord(id));
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = {
    ...existing,
    paymentLinkAmount: suggestion.amount,
    paymentLinkKind: suggestion.kind,
    updatedAt: new Date().toISOString(),
  };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Replaces this record's uploaded job-folder mock-up image (or clears it,
// passing null) — called from app/api/admin/quotes/[id]/job-folder/mockup
// after the file's been uploaded to Blob. Leaves printFiles untouched.
export async function setJobFolderMockupImage(
  id: string,
  mockupImageBlobUrl: string | null,
  // Passed together with the URL (not a separate call) since the admin
  // picks "which line item is this for?" as part of the same upload step
  // in AdminJobFolderModal.tsx — see JobFolderData.mockupLineItemLabel.
  // Omit to leave whatever label is already stored untouched (used by the
  // DELETE route, which clears the image but has no new label to set);
  // pass null explicitly to clear it (e.g. alongside clearing the image).
  mockupLineItemLabel?: string | null
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = {
    ...existing,
    jobFolder: {
      printFiles: existing.jobFolder?.printFiles ?? [],
      ...existing.jobFolder,
      mockupImageBlobUrl: mockupImageBlobUrl ?? undefined,
      mockupLineItemLabel:
        mockupLineItemLabel === undefined
          ? existing.jobFolder?.mockupLineItemLabel
          : (mockupLineItemLabel ?? undefined),
    },
    updatedAt: new Date().toISOString(),
  };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Replaces this record's full job-folder print-file list — called from
// app/api/admin/quotes/[id]/job-folder (the admin's "Save" in
// AdminJobFolderModal.tsx). The whole list is sent and replaced each time
// (not a single add/remove) since it's a short, admin-edited list with no
// concurrent-edit concern. Leaves mockupImageBlobUrl untouched.
export async function setJobFolderPrintFiles(
  id: string,
  printFiles: JobFolderPrintFile[]
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true };
  const updated: QuoteRecord = {
    ...existing,
    jobFolder: {
      ...existing.jobFolder,
      printFiles,
    },
    updatedAt: new Date().toISOString(),
  };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

// Used by the Square webhook handler to map an incoming payment/order event
// back to the invoice it belongs to. Scans getQuotes() rather than keeping a
// separate index — invoice volume here is small and this keeps the store's
// one-blob-per-record design simple; revisit if that stops being true.
export async function findQuoteBySquareOrderId(orderId: string): Promise<QuoteRecord | undefined> {
  const all = await getQuotes();
  return all.find((r) => r.squareOrderId === orderId);
}

// Records one real payment against a record — used by the branded
// customer-facing pay page (app/api/pay/[id]/route.ts) right after a Square
// card charge succeeds, by the admin's manual "Record payment" action, and
// now also usable on a plain quote (not just an invoice) so a deposit can be
// collected and tracked before the order is ever converted. Appends to
// `payments` and bumps `amountPaid`, then derives invoiceStatus from the new
// running total vs the record's grandTotal (a small epsilon avoids floating-
// point dust leaving a fully-paid invoice stuck at "partially_paid") —
// invoiceStatus itself is only meaningful once a record is an invoice, so
// it's left untouched on a quote; amountPaid/payments are what the admin UI
// and PDFs read for a quote's deposit progress. Idempotent on
// squarePaymentId: if this exact Square payment was already recorded (e.g. a
// retried request), it's a no-op rather than double-counted.
export async function recordInvoicePayment(
  id: string,
  payment: {
    amount: number;
    method: InvoicePaymentEntry["method"];
    squarePaymentId?: string;
    tender?: InvoicePaymentEntry["tender"];
    checkNumber?: string;
    transactionId?: string;
    note?: string;
  }
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const entryId = uuid();
  return atomicUpdate(id, (existing) => {
  if (payment.transactionId && existing.payments?.some((p) => p.transactionId === payment.transactionId)) {
    return null;
  }

  if (
    payment.squarePaymentId &&
    existing.payments?.some((p) => p.squarePaymentId === payment.squarePaymentId)
  ) {
    return null;
  }
  // A retry after a conflict must not add the same entry twice.
  if (existing.payments?.some((p) => p.id === entryId)) return null;

  const now = new Date().toISOString();
  const entry: InvoicePaymentEntry = {
    id: entryId,
    amount: payment.amount,
    method: payment.method,
    squarePaymentId: payment.squarePaymentId,
    tender: payment.tender,
    ...(payment.tender === "check" && payment.checkNumber ? { checkNumber: payment.checkNumber } : {}),
    ...(payment.transactionId ? { transactionId: payment.transactionId } : {}),
    createdAt: now,
    note: payment.note,
  };
  const newAmountPaid = Math.round(((existing.amountPaid ?? 0) + payment.amount) * 100) / 100;
  const grandTotal = existing.computed.grandTotal;
  // invoiceStatus is only a meaningful concept once a record is an invoice
  // (it's what the admin "Unpaid/Partially paid/Paid" badge reads) — a
  // deposit paid on a plain quote still bumps amountPaid/payments above so
  // the balance is tracked correctly, it just doesn't set this flag until
  // convertQuoteToInvoice() runs, which starts a fresh invoiceStatus anyway.
  const invoiceStatus: InvoicePaymentStatus | undefined =
    existing.status === "invoice"
      ? newAmountPaid <= 0
        ? "unpaid"
        : newAmountPaid >= grandTotal - 0.005
          ? "paid"
          : "partially_paid"
      : existing.invoiceStatus;

  const updated: QuoteRecord = {
    ...existing,
    amountPaid: newAmountPaid,
    payments: [...(existing.payments ?? []), entry],
    invoiceStatus,
    paidAt: invoiceStatus === "paid" ? now : existing.paidAt,
    updatedAt: now,
  };
  return updated;
  });
}

// Sets (or clears) the transaction ID / note on one already-recorded
// payment — e.g. attaching the Chase Zelle transaction number to a Zelle
// payment that was entered by hand.
export async function updatePaymentDetails(
  id: string,
  paymentId: string,
  details: { transactionId?: string | null; note?: string | null }
): Promise<{ record: QuoteRecord | null; payment: InvoicePaymentEntry | null; persisted: boolean }> {
  let found: InvoicePaymentEntry | null = null;
  const result = await atomicUpdate(id, (existing) => {
  found = null;
  const payments = (existing.payments ?? []).map((p) => {
    if (p.id !== paymentId) return p;
    const next: InvoicePaymentEntry = { ...p };
    if (details.transactionId !== undefined) {
      if (details.transactionId) next.transactionId = details.transactionId;
      else delete next.transactionId;
    }
    if (details.note !== undefined) {
      if (details.note) next.note = details.note;
      else delete next.note;
    }
    found = next;
    return next;
  });
  if (!found) return null;
  return { ...existing, payments, updatedAt: new Date().toISOString() };
  });
  return { ...result, payment: found };
}

// Clears every recorded payment and resets a record back to unpaid — the
// "Reset to unpaid" escape hatch in the admin payment modal, for when a
// manual entry (including a pre-invoice deposit) was recorded by mistake.
// Not exposed anywhere customer-facing.
export async function resetInvoicePayments(
  id: string
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  return atomicUpdate(id, (existing) => ({
    ...existing,
    amountPaid: 0,
    payments: [],
    invoiceStatus: existing.status === "invoice" ? "unpaid" : existing.invoiceStatus,
    paidAt: undefined,
    updatedAt: new Date().toISOString(),
  }));
}


// ---------------------------------------------------------------------------
// Job-folder mock-ups (multi-image) + press settings
// ---------------------------------------------------------------------------

export const MAX_JOB_FOLDER_MOCKUPS = 4;

/** All mock-ups on a record, folding in the legacy single-image fields. */
export function getJobFolderMockups(jobFolder: JobFolderData | undefined): JobFolderMockup[] {
  if (!jobFolder) return [];
  if (jobFolder.mockups) return jobFolder.mockups;
  if (jobFolder.mockupImageBlobUrl) {
    return [{ id: "legacy", blobUrl: jobFolder.mockupImageBlobUrl, lineItemLabel: jobFolder.mockupLineItemLabel }];
  }
  return [];
}

/**
 * Gives every line on a record a stable lineId (input + computed, which are
 * aligned the same way computeQuote aligns them: computed lines are the input
 * lines that have at least one size with quantity > 0). Pure — returns the
 * same record object when nothing was missing. Doesn't touch pricing or
 * contentUpdatedAt (ids aren't user-visible content).
 */
export function ensureLineIds(record: QuoteRecord): QuoteRecord {
  const inputLines = record.input.lines ?? [];
  const seen = new Set<string>();
  const hasDuplicate = inputLines.some((l) => {
    if (!l.lineId) return false;
    if (seen.has(l.lineId)) return true;
    seen.add(l.lineId);
    return false;
  });
  if (!hasDuplicate && inputLines.every((l) => l.lineId)) {
    // Computed lines may still lack ids on records saved before lineId existed.
    const counted = inputLines.filter((l) => l.sizes.some((s) => s.quantity > 0));
    if (record.computed.lines.every((l, i) => l.lineId || !counted[i])) {
      if (record.computed.lines.every((l) => l.lineId)) return record;
    }
  }
  // Two lines sharing one id (e.g. a style copied with its id) made the new
  // quote flow show the first line's color and sizes on both. The first keeps
  // the id (mock-up links point at it); later copies get a stable new one.
  const used = new Set<string>();
  const lines = inputLines.map((l, i) => {
    if (l.lineId && !used.has(l.lineId)) {
      used.add(l.lineId);
      return l;
    }
    const lineId = l.lineId ? `${l.lineId}-dup${i}` : `ln-${Date.now().toString(36)}-${i}-${Math.random().toString(36).slice(2, 7)}`;
    used.add(lineId);
    return { ...l, lineId };
  });
  const counted = lines.filter((l) => l.sizes.some((s) => s.quantity > 0));
  const computedLines = record.computed.lines.map((l, i) => (counted[i]?.lineId ? { ...l, lineId: counted[i].lineId } : l));
  return {
    ...record,
    input: { ...record.input, lines },
    computed: { ...record.computed, lines: computedLines },
  };
}

/** Keep existing line ids when an edit (API caller, older client) omits them — matched by position. */
export function inheritLineIds(previous: QuoteRecord["input"]["lines"] | undefined, next: QuoteRecord["input"]["lines"]) {
  if (!previous) return next;
  return next.map((l, i) => (l.lineId || !previous[i]?.lineId ? l : { ...l, lineId: previous[i].lineId }));
}

async function updateJobFolder(
  id: string,
  change: (jf: JobFolderData, record: QuoteRecord) => JobFolderData
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const raw = await readRecord(id);
  if (!raw) return { record: null, persisted: true };
  const existing = ensureLineIds(raw);
  const base: JobFolderData = { printFiles: [], ...existing.jobFolder };
  const next = change({ ...base, mockups: getJobFolderMockups(base) }, existing);
  // Once a record is on the multi-image list, drop the legacy single fields.
  delete next.mockupImageBlobUrl;
  delete next.mockupLineItemLabel;
  const updated: QuoteRecord = { ...existing, jobFolder: next, updatedAt: new Date().toISOString() };
  const { persisted } = await writeRecord(updated);
  return { record: updated, persisted };
}

/** All press settings on a record, folding in the legacy single `press`. */
export function getJobFolderPressSettings(jobFolder: JobFolderData | undefined): JobFolderPress[] {
  if (!jobFolder) return [];
  if (jobFolder.pressSettings) return jobFolder.pressSettings;
  return jobFolder.press ? [{ id: "legacy", ...jobFolder.press }] : [];
}

export function addJobFolderMockup(id: string, mockup: JobFolderMockup) {
  return updateJobFolder(id, (jf, record) => {
    // lineIds may hold "idx:N" tokens for lines that had no id yet.
    let m = mockup;
    if (m.lineIds?.length) {
      const valid = new Set(record.computed.lines.map((l) => l.lineId).filter(Boolean) as string[]);
      const ids = m.lineIds
        .map((t) => (t.startsWith("idx:") ? record.computed.lines[Number(t.slice(4))]?.lineId : t))
        .filter((t): t is string => !!t && valid.has(t));
      m = { ...m, lineIds: [...new Set(ids)] };
      if (!m.lineIds?.length) {
        const rest = { ...m };
        delete rest.lineIds;
        delete rest.showOnQuote;
        m = rest;
      }
    }
    return { ...jf, mockups: [...(jf.mockups ?? []), m].slice(-MAX_JOB_FOLDER_MOCKUPS) };
  });
}

export function removeJobFolderMockup(id: string, mockupId: string) {
  return updateJobFolder(id, (jf) => ({ ...jf, mockups: (jf.mockups ?? []).filter((m) => m.id !== mockupId) }));
}

/**
 * Saves the job folder's editable details in one go — print files, press
 * settings, and each mock-up's location/line-item labels (images themselves
 * are only added/removed through the mockup route). Fields left undefined
 * are kept as they are; pressSettings: [] clears the press settings.
 */
export function setJobFolderDetails(
  id: string,
  details: {
    printFiles?: JobFolderPrintFile[];
    pressSettings?: JobFolderPress[];
    mockupLabels?: { id: string; location?: string; method?: string; lineItemLabel?: string; lines?: string[]; showOnQuote?: boolean }[];
  }
) {
  return updateJobFolder(id, (jf, record) => {
    const next: JobFolderData = { ...jf };
    if (details.printFiles) next.printFiles = details.printFiles;
    if (details.pressSettings) {
      next.pressSettings = details.pressSettings;
      delete next.press; // superseded by the list
    }
    if (details.mockupLabels) {
      const byId = new Map(details.mockupLabels.map((m) => [m.id, m]));
      next.mockups = (jf.mockups ?? []).map((m) => {
        const patch = byId.get(m.id);
        if (!patch) return m;
        const updated: JobFolderMockup = { ...m, location: patch.location || undefined, lineItemLabel: patch.lineItemLabel || m.lineItemLabel };
        if (patch.lines) {
          // Each entry is a lineId, or "idx:N" (Nth computed line) for a line
          // that had no id yet when the editor loaded — resolved here now
          // that ensureLineIds has given every line one.
          const valid = new Set(record.computed.lines.map((l) => l.lineId).filter(Boolean) as string[]);
          const ids = patch.lines
            .map((t) => (t.startsWith("idx:") ? record.computed.lines[Number(t.slice(4))]?.lineId : t))
            .filter((t): t is string => !!t && valid.has(t));
          updated.lineIds = [...new Set(ids)];
          if (updated.lineIds.length === 0) delete updated.lineIds;
        }
        if (patch.method !== undefined) {
          if (patch.method) updated.method = patch.method;
          else delete updated.method;
        }
        if (patch.showOnQuote !== undefined) updated.showOnQuote = patch.showOnQuote;
        return updated;
      });
    }
    return next;
  });
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

/** The stage to show: paid in full counts as Paid once it's past a quote. */
export function displayStage(record: QuoteRecord): OrderStage {
  const stage = record.order?.stage ?? "quote";
  if (stage === "done" || stage === "quote") return stage;
  const total = record.computed.grandTotal;
  if (total > 0 && (record.amountPaid ?? 0) >= total - 0.005) return "paid";
  return stage;
}

// New order: takes the next number from the quote sequence (so numbers
// continue from the last QT-), and its invoice shares it as INV-<n>.
export async function createOrder(
  input: QuoteInput,
  computed: ComputedQuote,
  stage: OrderStage = "quote"
): Promise<CreateResult> {
  const id = uuid();
  const all = await getQuotes();
  const quoteNumber = await nextQuoteNumber(all);
  const n = quoteNumber.replace(/^QT-/, "");
  const invoiceNumber = `INV-${n}`;
  // Reserve INV-<n> so a classic invoice can never take the same label.
  if (isPersistent()) {
    try {
      await claimBlob(`quote-numbers/${invoiceNumber}.json`, JSON.stringify({ claimedAt: new Date().toISOString(), order: id }));
    } catch (err) {
      console.error(`quotes-store: couldn't reserve ${invoiceNumber}`, err);
    }
  }
  const now = new Date().toISOString();
  const record: QuoteRecord = {
    id,
    createdAt: now,
    updatedAt: now,
    input,
    computed,
    status: "invoice",
    quoteNumber,
    invoiceNumber,
    invoiceStatus: "unpaid",
    order: { number: n, stage, stageAt: { [stage]: now } },
  };
  const { persisted } = await writeRecord(record);
  return { record, persisted };
}

// Turns an existing quote or classic invoice into an order, in place (same
// record id, pay page and payments). Numbers already on the record are kept:
// a sent invoice never changes its label. What's missing is filled in the
// order way — a quote gets INV-<n> to match its QT-<n>; a classic invoice
// takes its source quote's number (or a new QT number) as its quote view.
// Already an order: returned as-is.
export async function convertRecordToOrder(
  id: string,
  stage?: OrderStage
): Promise<{ record: QuoteRecord | null; persisted: boolean; reason?: "not_found" | "deleted" }> {
  const existing = await readRecord(id);
  if (!existing) return { record: null, persisted: true, reason: "not_found" };
  if (existing.deletedAt) return { record: null, persisted: true, reason: "deleted" };
  if (existing.order) return { record: existing, persisted: true };

  const quoteNumber =
    existing.quoteNumber ?? existing.linkedQuoteNumber ?? (await nextQuoteNumber(await getQuotes()));
  const n = quoteNumber.replace(/^QT-/, "");
  let invoiceNumber = existing.invoiceNumber;
  if (!invoiceNumber) {
    invoiceNumber = `INV-${n}`;
    if (isPersistent()) {
      try {
        await claimBlob(`quote-numbers/${invoiceNumber}.json`, JSON.stringify({ claimedAt: new Date().toISOString(), order: id }));
      } catch (err) {
        console.error(`quotes-store: couldn't reserve ${invoiceNumber}`, err);
      }
    }
  }
  const wasQuote = existing.status === "quote";
  const startStage: OrderStage = stage ?? (wasQuote ? "quote" : "order");

  const result = await atomicUpdate(id, (r) => {
    if (r.order || r.deletedAt) return null;
    const now = new Date().toISOString();
    const paid = r.amountPaid ?? 0;
    const total = r.computed.grandTotal;
    const invoiceStatus: InvoicePaymentStatus =
      r.invoiceStatus ?? (paid <= 0 ? "unpaid" : paid >= total - 0.005 ? "paid" : "partially_paid");
    return {
      ...r,
      status: "invoice",
      quoteNumber,
      invoiceNumber,
      invoiceStatus,
      potential: undefined,
      order: { number: n, stage: startStage, stageAt: { [startStage]: now } },
      updatedAt: now,
    };
  });
  return result;
}

export async function getOrders(): Promise<QuoteRecord[]> {
  return (await getQuotes()).filter((r) => r.order);
}

async function mutateRecord(
  id: string,
  change: (record: QuoteRecord) => QuoteRecord | null
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  return atomicUpdate(id, (existing) => {
    const next = change(existing);
    return next ? { ...next, updatedAt: new Date().toISOString() } : null;
  });
}

export function setOrderStage(id: string, stage: OrderStage) {
  return mutateRecord(id, (r) => {
    if (!r.order) return null;
    const now = new Date().toISOString();
    return { ...r, order: { ...r.order, stage, stageAt: { ...r.order.stageAt, [stage]: r.order.stageAt?.[stage] ?? now } } };
  });
}

export function addOrderSentDoc(id: string, entry: OrderSentDoc) {
  return mutateRecord(id, (r) => {
    if (!r.order) return null;
    const order: OrderInfo = { ...r.order, sent: [...(r.order.sent ?? []), entry].slice(-50) };
    // Sending the invoice moves a quote/order along to Invoiced.
    if (entry.doc === "invoice" && (order.stage === "quote" || order.stage === "order")) {
      order.stage = "invoiced";
      order.stageAt = { ...order.stageAt, invoiced: order.stageAt?.invoiced ?? entry.sentAt };
    }
    return { ...r, order };
  });
}

// ---------------------------------------------------------------------------
// Mock-up approvals
// ---------------------------------------------------------------------------

const approvalIndex = new Map<string, { recordId: string; approvalId: string }>();
const approvalPath = (tokenHash: string) => `approvals/${tokenHash}.json`;
export const hashApprovalToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function createApproval(
  recordId: string,
  approval: Omit<MockupApproval, "status" | "createdAt">
): Promise<{ record: QuoteRecord | null; persisted: boolean }> {
  const full: MockupApproval = { ...approval, status: "pending", createdAt: new Date().toISOString() };
  approvalIndex.set(full.tokenHash, { recordId, approvalId: full.id });
  if (isPersistent()) {
    await put(approvalPath(full.tokenHash), JSON.stringify({ recordId, approvalId: full.id }), {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
    });
  }
  return mutateRecord(recordId, (r) => ({ ...r, approvals: [...(r.approvals ?? []), full].slice(-30) }));
}

export async function findApprovalByToken(
  token: string
): Promise<{ record: QuoteRecord; approval: MockupApproval } | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const tokenHash = hashApprovalToken(token);
  const ref = approvalIndex.get(tokenHash) ?? (isPersistent() ? await fetchBlobJson<{ recordId: string; approvalId: string }>(approvalPath(tokenHash)) : null);
  if (!ref) return null;
  const record = await readRecord(ref.recordId);
  if (!record || record.deletedAt) return null;
  const approval = record.approvals?.find((a) => a.id === ref.approvalId && a.tokenHash === tokenHash);
  return approval ? { record, approval } : null;
}

export function respondToApproval(
  recordId: string,
  approvalId: string,
  status: "approved" | "changes",
  response: NonNullable<MockupApproval["response"]>
) {
  return mutateRecord(recordId, (r) => {
    const list = r.approvals ?? [];
    const target = list.find((a) => a.id === approvalId);
    if (!target || target.status !== "pending") return null;
    return { ...r, approvals: list.map((a) => (a.id === approvalId ? { ...a, status, response } : a)) };
  });
}

export function cancelApproval(recordId: string, approvalId: string) {
  return mutateRecord(recordId, (r) => {
    const list = r.approvals ?? [];
    if (!list.some((a) => a.id === approvalId && a.status === "pending")) return null;
    return { ...r, approvals: list.map((a) => (a.id === approvalId ? { ...a, status: "cancelled" as const } : a)) };
  });
}

// The shop records an approval it got some other way (text, in person…).
// Any link still waiting is cancelled so the customer can't answer it later.
export function addManualApproval(
  recordId: string,
  entry: { id: string; method: ApprovalMethod; name: string; note?: string; mockups: MockupApproval["mockups"] }
) {
  return mutateRecord(recordId, (r) => {
    const at = new Date().toISOString();
    const approval: MockupApproval = {
      id: entry.id,
      token: "",
      tokenHash: "",
      createdAt: at,
      mockups: entry.mockups,
      status: "approved",
      manual: { method: entry.method },
      response: { at, name: entry.name, ...(entry.note ? { note: entry.note } : {}) },
    };
    const list = (r.approvals ?? []).map((a) => (a.status === "pending" ? { ...a, status: "cancelled" as const } : a));
    const { approvalWaived: _w, ...rest } = r;
    void _w;
    return { ...rest, approvals: [...list, approval].slice(-30) };
  });
}

export function setApprovalWaived(recordId: string, waived: boolean, note?: string) {
  return mutateRecord(recordId, (r) => {
    if (waived) return { ...r, approvalWaived: { at: new Date().toISOString(), ...(note ? { note } : {}) } };
    const { approvalWaived: _w, ...rest } = r;
    void _w;
    return rest;
  });
}

/** One word for lists: where this record stands on mock-up approval. */
export function approvalState(r: QuoteRecord): "approved" | "pending" | "changes" | "waived" | "none" {
  const list = (r.approvals ?? []).filter((a) => a.status !== "cancelled");
  if (list.some((a) => a.status === "pending")) return "pending";
  const last = list[list.length - 1];
  if (last) return last.status === "approved" ? "approved" : "changes";
  return r.approvalWaived ? "waived" : "none";
}
