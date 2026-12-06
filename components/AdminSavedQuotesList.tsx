"use client";

import { useEffect, useState } from "react";
import { QuoteRecord, InvoicePaymentStatus, DELETED_RETENTION_DAYS } from "@/lib/quotes-store";
import AdminInvoicePaymentModal from "./AdminInvoicePaymentModal";
import AdminSendDocumentModal from "./AdminSendDocumentModal";
import AdminJobFolderModal from "./AdminJobFolderModal";
import { CustomerNameLink, DocNumberButton } from "./AdminRowLinks";

type View = "quotes" | "potential" | "invoices" | "deleted";

type Props = {
  // Which slice of the store to show — a dedicated Quotes tab, a dedicated
  // Invoices tab, or the shared "Recently deleted" view (see
  // components/AdminQuotesTab.tsx). Quotes and invoices are separate,
  // linkable records (lib/quotes-store.ts) rather than one record that
  // flips status in place, so each tab only ever shows its own kind.
  view: View;
  // Bump this (e.g. a counter) whenever the parent knows the list is stale
  // (a save/update elsewhere) and this component should refetch.
  refreshToken: number;
  onEdit: (id: string) => void;
};

const STATUS_LABEL: Record<InvoicePaymentStatus, string> = {
  unpaid: "Unpaid",
  partially_paid: "Partially paid",
  paid: "Paid",
};

const STATUS_CLASS: Record<InvoicePaymentStatus, string> = {
  unpaid: "bg-red-100 text-red-700",
  partially_paid: "bg-amber-100 text-amber-800",
  paid: "bg-green-100 text-green-800",
};

// Opens a blank tab synchronously (before anything else) so the browser
// treats it as a direct result of the click and doesn't block it as a
// popup, then navigates that tab straight to the PDF route — see
// components/AdminQuoteBuilder.tsx's downloadPdf for why this is a real
// navigation rather than a fetch()-built Blob object URL: the route's own
// "inline; filename=..." Content-Disposition is what determines the saved
// filename once Save As/download is used from that tab, and only a real
// navigation reliably honors it.
function downloadPdf(id: string, mode: string) {
  const url = `/api/admin/quotes/${id}/pdf?mode=${mode}`;
  const tab = window.open(url, "_blank");
  if (!tab) window.open(url, "_blank");
}

function daysLeft(deletedAt: string): number {
  const purgeAt = new Date(deletedAt).getTime() + DELETED_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return Math.max(0, Math.ceil((purgeAt - Date.now()) / (24 * 60 * 60 * 1000)));
}

// Lists quotes, invoices, or recently-deleted records (see the `view` prop)
// from the Quote Builder (lib/quotes-store.ts). Handles converting a quote
// to a (new, linked) invoice — see convertQuoteToInvoice; there's no
// reverse conversion — toggling an invoice's payment status, downloading
// any PDF variant, and deleting (soft, with restore/permanent-delete in the
// "deleted" view).
export default function AdminSavedQuotesList({ view, refreshToken, onEdit }: Props) {
  const [records, setRecords] = useState<QuoteRecord[]>([]);
  const [persistent, setPersistent] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkMessage, setLinkMessage] = useState<string | null>(null);
  const [paymentModalRecord, setPaymentModalRecord] = useState<QuoteRecord | null>(null);
  const [sendModalRecord, setSendModalRecord] = useState<QuoteRecord | null>(null);
  const [jobFolderModalRecord, setJobFolderModalRecord] = useState<QuoteRecord | null>(null);
  const [jobsMessage, setJobsMessage] = useState<string | null>(null);
  // Which row's "Create a copy" quote-vs-invoice picker is open, if any —
  // see handleDuplicate below.
  const [copyMenuId, setCopyMenuId] = useState<string | null>(null);
  // Which row's "⋯" actions menu (the thin ShopVox-style table row's
  // overflow menu) is open, if any. Only one at a time — opening a new one
  // implicitly closes the last, same as copyMenuId above.
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  // Where the open "⋯" menu sits on screen. It's position: fixed so the
  // table's scroll box (overflow-x-auto) can't cut it off on the last rows;
  // it opens upward when there isn't room below the button.
  const [menuPos, setMenuPos] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  // Quotes/Invoices: the to-do list (active) vs archived records.
  const [archiveView, setArchiveView] = useState<"active" | "archived">("active");
  // Delete dialog (optional reason).
  const [deleteTarget, setDeleteTarget] = useState<QuoteRecord | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  // Multi-select for bulk archive / delete (and restore in Recently deleted).
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [query, setQuery] = useState("");

  function load() {
    setLoading(true);
    const url = view === "deleted" ? "/api/admin/quotes/deleted" : "/api/admin/quotes";
    fetch(url)
      .then((r) => r.json())
      .then((data: { quotes: QuoteRecord[]; persistent: boolean }) => {
        const all = data.quotes ?? [];
        setRecords(
          view === "deleted"
            ? all
            : view === "potential"
              ? all.filter((r) => r.status === "quote" && r.potential)
              : all.filter((r) => r.status === (view === "invoices" ? "invoice" : "quote") && !r.potential)
        );
        setPersistent(data.persistent);
      })
      .catch(() => setError("Failed to load saved quotes."))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    // load() calls setLoading(true) synchronously so switching `view` (or a
    // refreshToken bump) shows the spinner immediately instead of flashing
    // the previous view's stale rows for one frame.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken, view]);

  // Which customer page each record belongs to (for the clickable name).
  const [owners, setOwners] = useState<Record<string, { id: string; name: string }>>({});
  useEffect(() => {
    let alive = true;
    fetch("/api/admin/customers/owners")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && d?.owners && setOwners(d.owners))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [refreshToken]);

  // Closes the "⋯" actions menu (and its nested "Create a copy" picker) on
  // any click outside it. stopPropagation alone isn't enough here: the App
  // Router's React root is the document itself, so a document listener still
  // sees clicks inside the menu — which used to close it the moment you
  // clicked "Create a copy", before the Quote/Invoice choice could show.
  useEffect(() => {
    if (!openMenuId) return;
    // composedPath() is recorded when the click starts, so it still works when
    // React has already swapped the clicked button out (e.g. "Create a copy"
    // turning into the Quote/Invoice choice) before this listener runs.
    const insideMenu = (e: Event) =>
      e.composedPath().some((n) => n instanceof Element && n.hasAttribute("data-row-menu"));
    const close = (e: MouseEvent) => {
      if (insideMenu(e)) return;
      setOpenMenuId(null);
      setCopyMenuId(null);
    };
    // A fixed menu would drift away from its row on scroll, so close it.
    const closeOnScroll = (e: Event) => {
      if (insideMenu(e)) return;
      setOpenMenuId(null);
      setCopyMenuId(null);
    };
    document.addEventListener("click", close);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnScroll);
    return () => {
      document.removeEventListener("click", close);
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnScroll);
    };
  }, [openMenuId]);

  // Converts a quote into a (new, linked) invoice, or reuses the existing
  // one if this quote was already converted before — either way, jumps the
  // admin straight to that invoice's page, same as clicking Edit on it.
  // Potential Quotes: accept a draft as an order. It leaves this list, gets its
  // QT number (and matching INV number) and shows up in the Orders section.
  async function handleCreateOrder(ids: string[]) {
    setError(null);
    setBulkBusy(true);
    const failed: string[] = [];
    const made: string[] = [];
    for (const id of ids) {
      try {
        const res = await fetch(`/api/admin/quotes/${id}/to-order`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setRecords((prev) => prev.filter((r) => r.id !== id));
        made.push(`#${data.record.order?.number ?? ""}`);
      } catch {
        failed.push(id);
      }
    }
    if (made.length) {
      setLinkMessage(
        made.length === 1 ? `Created order ${made[0]}. It's in Orders now.` : `Created orders ${made.join(", ")}. They're in Orders now.`
      );
    }
    setSelected(new Set(failed));
    if (failed.length) setError(`Couldn't create ${failed.length === 1 ? "the order" : `${failed.length} orders`}.`);
    setBulkBusy(false);
  }

  async function handleConvert(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/convert`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to convert");
      onEdit(data.record.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  // Copies this site's own permanent, branded pay page link
  // (app/pay/[id]/page.tsx) to the clipboard — no API call needed, since the
  // page is reached by the record's own id. The customer sees a JM Digital
  // Media-styled summary of their order and pays (in full or partially)
  // right there via Square's card form, with no redirect to a Square-hosted
  // checkout page. Works the same for a plain quote's pre-invoice deposit
  // as for a converted invoice's balance — it's always the one single link,
  // which is also what the "Deposit"/"Payment" modal's "Save deposit
  // amount" action pre-fills with a saved amount.
  function handleCopyPayPageLink(id: string) {
    const url = `${window.location.origin}/pay/${id}`;
    setLinkMessage(null);
    if (navigator.clipboard) {
      navigator.clipboard
        .writeText(url)
        .then(() => setLinkMessage("Pay page link copied to clipboard."))
        .catch(() => setLinkMessage(url));
    } else {
      setLinkMessage(url);
    }
  }

  // Creates a production job per line item not already sent (see
  // lib/jobs-store.ts's createJobsFromQuote) — safe to click more than once
  // on the same record, e.g. after adding more lines later.
  async function handleSendToJobs(id: string) {
    setBusyId(id);
    setError(null);
    setJobsMessage(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/send-to-jobs`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send to jobs");
      const createdCount = data.created?.length ?? 0;
      setJobsMessage(
        createdCount === 0
          ? "Already sent — no new line items to add."
          : `Sent ${createdCount} item${createdCount === 1 ? "" : "s"} to Jobs.${data.skipped ? ` (${data.skipped} already there.)` : ""}`
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  // Soft delete — moves the record into "Recently deleted" instead of
  // removing it outright. See handlePermanentDelete/handleRestore below for
  // the trash view's own actions.
  async function handleDelete(id: string, reason?: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason?.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete");
      setRecords((prev) => prev.filter((r) => r.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  async function handleArchive(id: string, archived: boolean) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to update");
      setRecords((prev) => prev.map((r) => (r.id === id ? data.record : r)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }



  // Creates an independent copy of this quote/invoice as a brand-new record
  // (lib/quotes-store.ts's duplicateQuote) — not a conversion, no link back
  // to this one — then jumps straight to editing the copy, same as Edit.
  // `kind` is whichever option the admin picked from the "Create a copy"
  // menu (see copyMenuId above).
  async function handleDuplicate(id: string, kind: "quote" | "invoice") {
    setCopyMenuId(null);
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/duplicate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create a copy");
      onEdit(data.record.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRestore(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/restore`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to restore");
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  // Runs one action over every selected record, one request at a time, and
  // reports any that failed instead of stopping at the first.
  async function runBulk(action: "archive" | "unarchive" | "delete" | "restore" | "purge", ids: string[], reason?: string) {
    if (!ids.length) return;
    if (action === "purge" && !confirm(`Permanently delete ${ids.length} item${ids.length > 1 ? "s" : ""}? This can't be undone.`)) return;
    setBulkBusy(true);
    setError(null);
    const failed: string[] = [];
    const failedIds: string[] = [];
    for (const id of ids) {
      try {
        let res: Response;
        if (action === "archive" || action === "unarchive") {
          res = await fetch(`/api/admin/quotes/${id}/archive`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ archived: action === "archive" }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error);
          setRecords((prev) => prev.map((r) => (r.id === id ? data.record : r)));
        } else if (action === "delete") {
          res = await fetch(`/api/admin/quotes/${id}`, {
            method: "DELETE",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: reason?.trim() || undefined }),
          });
          if (!res.ok) throw new Error((await res.json()).error);
          setRecords((prev) => prev.filter((r) => r.id !== id));
        } else if (action === "restore") {
          res = await fetch(`/api/admin/quotes/${id}/restore`, { method: "POST" });
          if (!res.ok) throw new Error((await res.json()).error);
          setRecords((prev) => prev.filter((r) => r.id !== id));
        } else {
          res = await fetch(`/api/admin/quotes/${id}/permanent-delete`, { method: "DELETE" });
          if (!res.ok) throw new Error((await res.json()).error);
          setRecords((prev) => prev.filter((r) => r.id !== id));
        }
      } catch {
        const r = records.find((x) => x.id === id);
        failed.push((r?.status === "invoice" ? r.invoiceNumber : r?.quoteNumber) ?? id);
        failedIds.push(id);
      }
    }
    setSelected(new Set(failedIds));
    if (failed.length) setError(`Couldn't update: ${failed.join(", ")}`);
    setBulkBusy(false);
  }

  async function handlePermanentDelete(id: string) {
    if (!confirm("Permanently delete this? This can't be undone.")) return;
    setBusyId(id);
    setError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${id}/permanent-delete`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to delete");
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return <p className="text-admin-ink/62 text-sm">Loading…</p>;
  }

  const archivedCount = view === "deleted" ? 0 : records.filter((r) => r.archivedAt).length;
  const activeCount = view === "deleted" ? records.length : records.length - archivedCount;
  const q = query.trim().toLowerCase();
  const shown = (
    view === "deleted" ? records : records.filter((r) => (archiveView === "archived" ? !!r.archivedAt : !r.archivedAt))
  ).filter(
    (r) =>
      !q ||
      [r.quoteNumber, r.invoiceNumber, r.computed.customerName, r.computed.customerCompany, r.computed.customerEmail]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
  );
  const shownSelected = shown.filter((r) => selected.has(r.id));
  const allShownSelected = shown.length > 0 && shownSelected.length === shown.length;
  const toggleOne = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAllShown = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (allShownSelected) shown.forEach((r) => next.delete(r.id));
      else shown.forEach((r) => next.add(r.id));
      return next;
    });

  const emptyMessage =
    view === "deleted"
      ? "Nothing in Recently deleted."
      : archiveView === "archived"
        ? "Nothing archived yet."
        : view === "potential"
        ? "No potential quotes. Drafts started from emails land here until you create an order from them."
        : view === "invoices"
        ? "No invoices yet — convert a quote, or create one directly above."
        : "No saved quotes yet — build one above and hit “Save quote.”";

  return (
    <div>
      {!persistent && (
        <p className="mb-4 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
          No durable storage is connected to this deployment yet, so saved quotes only last until the
          next cold start or redeploy. Connect a Vercel Blob store to this project (Vercel dashboard →
          Storage → Create Database → Blob → Connect to Project) to make them stick.
        </p>
      )}
      {error && <p className="mb-3 text-sm text-red-600">{error}</p>}
      {linkMessage && <p className="mb-3 text-sm text-green-700">{linkMessage}</p>}
      {jobsMessage && <p className="mb-3 text-sm text-green-700">{jobsMessage}</p>}

      {view !== "deleted" && (
        <div className="mb-3 inline-flex rounded-xl border border-admin-ink/15 bg-admin-card p-0.5 text-xs">
          {(["active", "archived"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                setArchiveView(v);
                setSelected(new Set());
              }}
              className={`px-3 py-1 rounded-lg font-medium ${
                archiveView === v ? "bg-admin-ink text-admin-card" : "text-admin-ink/70 hover:text-admin-ink"
              }`}
            >
              {v === "active" ? `Active (${activeCount})` : `Archived (${archivedCount})`}
            </button>
          ))}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search customer, company, email or #"
          className="w-full sm:w-72 rounded-xl border border-admin-ink/20 bg-admin-card px-3 py-1.5 text-sm"
        />
        {shownSelected.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-admin-ink/20 bg-admin-ink/[0.04] px-3 py-1.5 text-sm">
            <span className="font-semibold">{shownSelected.length} selected</span>
            {view === "deleted" ? (
              <>
                <button type="button" disabled={bulkBusy} onClick={() => runBulk("restore", shownSelected.map((r) => r.id))} className="rounded-lg border border-admin-ink/25 bg-admin-card px-2.5 py-1 text-xs font-semibold hover:bg-admin-ink/5 disabled:opacity-50">
                  Restore
                </button>
                <button type="button" disabled={bulkBusy} onClick={() => runBulk("purge", shownSelected.map((r) => r.id))} className="rounded-lg border border-red-300 bg-admin-card px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                  Delete forever
                </button>
              </>
            ) : (
              <>
                {view === "potential" && (
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleCreateOrder(shownSelected.map((r) => r.id))}
                    className="rounded-lg bg-admin-accent text-admin-accent-ink px-2.5 py-1 text-xs font-semibold hover:bg-admin-accent/90 disabled:opacity-50"
                  >
                    Create orders
                  </button>
                )}
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => runBulk(archiveView === "archived" ? "unarchive" : "archive", shownSelected.map((r) => r.id))}
                  className="rounded-lg border border-admin-ink/25 bg-admin-card px-2.5 py-1 text-xs font-semibold hover:bg-admin-ink/5 disabled:opacity-50"
                >
                  {archiveView === "archived" ? "Unarchive" : "Archive"}
                </button>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => {
                    setDeleteReason("");
                    setBulkDeleteOpen(true);
                  }}
                  className="rounded-lg border border-red-300 bg-admin-card px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Delete…
                </button>
              </>
            )}
            <button type="button" disabled={bulkBusy} onClick={() => setSelected(new Set())} className="text-xs text-admin-ink/60 hover:text-admin-ink">
              Clear
            </button>
            {bulkBusy && <span className="text-xs text-admin-ink/60">Working…</span>}
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="text-sm text-admin-ink/62">{q ? "Nothing matches that search." : emptyMessage}</p>
      ) : (
        <div className="border border-admin-ink/10 rounded-2xl bg-admin-card overflow-visible">
          {/* Fixed-width columns (QT#, Units, Total, Status, Date, Actions)
              add up to more than a phone-portrait viewport, so without this
              the table used to overflow the rounded card uncontrolled —
              rows' alternating backgrounds and the sticky header would spill
              past the card's border and visually overlap the page behind
              it. Scrolling the table itself (not the outer card, which
              stays overflow-visible so the "⋯" row menu below can still
              pop out past the card's edge) keeps the card's border/rounding
              intact and matches every other admin table in this codebase
              (see AdminDecorationTypesManager/AdminGarmentMarkupManager/
              AdminQuoteBuilder, all of which already wrap their <table> in
              an overflow-x-auto div). min-w-[640px] keeps columns from
              getting crushed illegibly thin before the scrollbar kicks in. */}
          <div className="overflow-x-auto rounded-2xl">
          <table className="qlist w-full min-w-[640px] text-sm border-collapse">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-admin-ink/50 border-b border-admin-ink/10">
                <th className="px-3 py-2 w-8">
                  <input type="checkbox" aria-label="Select all shown" checked={allShownSelected} onChange={toggleAllShown} />
                </th>
                <th className="font-medium px-3 py-2 w-24">{view === "invoices" ? "Inv #" : "QT #"}</th>
                <th className="font-medium px-3 py-2">Customer</th>
                <th className="font-medium px-3 py-2 w-20 text-right">Units</th>
                <th className="font-medium px-3 py-2 w-28 text-right">Total</th>
                <th className="font-medium px-3 py-2 w-40">{view === "deleted" ? "Deleted" : "Status"}</th>
                {view !== "deleted" && <th className="font-medium px-3 py-2 w-28">Date</th>}
                <th className="font-medium px-3 py-2 w-16 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => {
                const customer = r.computed.customerName || r.computed.customerCompany || "(no customer name)";
                const isBusy = busyId === r.id;
                const menuOpen = openMenuId === r.id;
                const paidInFull = (r.amountPaid ?? 0) >= r.computed.grandTotal - 0.005;
                const partiallyPaid = (r.amountPaid ?? 0) > 0 && !paidInFull;
                return (
                  <tr
                    key={r.id}
                    onClick={() => view !== "deleted" && onEdit(r.id)}
                    className={`border-b border-admin-ink/5 last:border-b-0 ${
                      i % 2 === 1 ? "bg-admin-ink/[0.025]" : ""
                    } ${view !== "deleted" ? "cursor-pointer hover:bg-admin-ink/[0.07]" : ""} ${selected.has(r.id) ? "!bg-admin-accent/10" : ""}`}
                  >
                    <td className="c-check px-3 py-2.5 align-middle" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select ${(r.status === "invoice" ? r.invoiceNumber : r.quoteNumber) ?? "record"}`}
                        checked={selected.has(r.id)}
                        onChange={() => toggleOne(r.id)}
                      />
                    </td>
                    <td className="c-num px-3 py-2.5 align-middle whitespace-nowrap">
                      {view !== "deleted" ? (
                        <DocNumberButton id={r.id} number={(r.status === "invoice" ? r.invoiceNumber : r.quoteNumber) ?? (r.potential ? "Potential" : "Open")} />
                      ) : (
                        <span className="font-medium text-admin-ink/90">
                          {r.status === "invoice" ? r.invoiceNumber : r.quoteNumber ?? "—"}
                        </span>
                      )}
                    </td>
                    <td className="c-cust px-3 py-2.5 align-middle min-w-0">
                      <CustomerNameLink name={customer} customerId={view !== "deleted" ? owners[r.id]?.id : undefined} />
                      <div className="flex items-center gap-1.5 flex-wrap mt-1 ml-[42px] empty:hidden">
                        {view === "potential" && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCreateOrder([r.id]);
                            }}
                            disabled={bulkBusy}
                            className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-admin-accent text-admin-accent-ink hover:bg-admin-accent/90 disabled:opacity-50"
                            title="Accept this draft — it becomes an order (with its quote and invoice) in Orders"
                          >
                            Create order
                          </button>
                        )}
                        {view !== "deleted" && r.status === "quote" && r.linkedInvoiceId && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onEdit(r.linkedInvoiceId!);
                            }}
                            className="px-1.5 py-0.5 rounded-full text-[11px] font-medium border border-admin-ink/20 text-admin-ink/72 hover:bg-admin-ink/5"
                            title="Open the invoice created from this quote"
                          >
                            → Invoice {r.linkedInvoiceNumber ?? ""}
                          </button>
                        )}
                        {view !== "deleted" && r.status === "invoice" && r.linkedQuoteId && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              onEdit(r.linkedQuoteId!);
                            }}
                            className="px-1.5 py-0.5 rounded-full text-[11px] font-medium border border-admin-ink/20 text-admin-ink/72 hover:bg-admin-ink/5"
                            title="Open the quote this invoice was created from"
                          >
                            from Quote {r.linkedQuoteNumber ?? ""}
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="c-units px-3 py-2.5 align-middle text-right text-admin-ink/72 whitespace-nowrap">
                      {r.computed.totalQuantity}
                    </td>
                    <td className="c-total px-3 py-2.5 align-middle text-right font-medium text-admin-ink whitespace-nowrap">
                      ${r.computed.grandTotal.toFixed(2)}
                      {partiallyPaid && (
                        <div className="text-[11px] font-normal text-admin-ink/55">
                          ${r.amountPaid!.toFixed(2)} paid
                        </div>
                      )}
                    </td>
                    <td className="c-status px-3 py-2.5 align-middle whitespace-nowrap">
                      {view === "deleted" && r.deletedAt ? (
                        <>
                          <div className="text-admin-ink/72">{new Date(r.deletedAt).toLocaleDateString()}</div>
                          <div className="text-[11px] text-admin-ink/50">
                            auto-deletes in {daysLeft(r.deletedAt)} day{daysLeft(r.deletedAt) === 1 ? "" : "s"}
                          </div>
                          {r.deleteReason && (
                            <div className="text-[11px] text-admin-ink/70 whitespace-normal max-w-[14rem]" title={r.deleteReason}>
                              Reason: {r.deleteReason}
                            </div>
                          )}
                        </>
                      ) : r.status === "invoice" && r.invoiceStatus ? (
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CLASS[r.invoiceStatus]}`}>
                          {STATUS_LABEL[r.invoiceStatus]}
                        </span>
                      ) : r.status === "quote" && paidInFull ? (
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CLASS.paid}`}>
                          Paid in full
                        </span>
                      ) : r.status === "quote" && partiallyPaid ? (
                        <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_CLASS.partially_paid}`}>
                          Partially paid
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-admin-ink/8 text-admin-ink/65">
                          Draft
                        </span>
                      )}
                    </td>
                    {view !== "deleted" && (
                      <td className="c-date px-3 py-2.5 align-middle text-admin-ink/72 whitespace-nowrap">
                        {new Date(r.updatedAt).toLocaleDateString()}
                      </td>
                    )}
                    <td className="c-act px-3 py-2.5 align-middle text-right relative">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setCopyMenuId(null);
                          if (!menuOpen) {
                            const rect = e.currentTarget.getBoundingClientRect();
                            const right = Math.max(8, window.innerWidth - rect.right);
                            const roomBelow = window.innerHeight - rect.bottom;
                            setMenuPos(
                              roomBelow < 420 && rect.top > roomBelow
                                ? { right, bottom: window.innerHeight - rect.top + 4 }
                                : { right, top: rect.bottom + 4 }
                            );
                          }
                          setOpenMenuId(menuOpen ? null : r.id);
                        }}
                        className="text-admin-ink/60 hover:text-admin-ink hover:bg-admin-ink/10 rounded-lg w-7 h-7 inline-flex items-center justify-center text-base leading-none"
                        title="Actions"
                      >
                        ⋯
                      </button>

                      {menuOpen && (
                        <div
                          data-row-menu
                          onClick={(e) => e.stopPropagation()}
                          style={menuPos ? { position: "fixed", top: "auto", bottom: "auto", marginTop: 0, ...menuPos, maxHeight: "calc(100vh - 16px)", overflowY: "auto" } : undefined}
                          className="absolute right-3 top-full mt-1 z-50 w-56 rounded-xl border border-admin-ink/15 bg-admin-card shadow-sm py-1 text-left"
                        >
                          {view === "deleted" ? (
                            <>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  handleRestore(r.id);
                                }}
                                disabled={isBusy}
                                className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10 disabled:opacity-40"
                              >
                                {isBusy ? "…" : "Restore"}
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  handlePermanentDelete(r.id);
                                }}
                                disabled={isBusy}
                                className="w-full text-left text-xs px-3 py-1.5 text-red-600 hover:bg-red-500/10 disabled:opacity-40"
                              >
                                Delete permanently
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  onEdit(r.id);
                                }}
                                className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  // Reflects what this row actually is —
                                  // "customer" mode alone always rendered a
                                  // Quote-titled PDF, even for an invoice
                                  // row; "invoice" mode is the dedicated
                                  // invoice renderer (same one the old,
                                  // now-removed "Invoice" button below used).
                                  downloadPdf(r.id, r.status === "invoice" ? "invoice" : "customer");
                                }}
                                className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                              >
                                PDF
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  downloadPdf(r.id, "internal");
                                }}
                                className="w-full text-left text-xs px-3 py-1.5 text-admin-accent hover:bg-admin-ink/10"
                              >
                                Internal (with cost)
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  downloadPdf(r.id, "work-order");
                                }}
                                className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                              >
                                Work order
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setJobFolderModalRecord(r);
                                }}
                                title="Attach a garment mock-up and print-file locations, then download a 2-page job folder PDF"
                                className="w-full text-left text-xs px-3 py-1.5 text-blue-700 hover:bg-admin-ink/10"
                              >
                                Job Folder
                              </button>

                              <div className="my-1 border-t border-admin-ink/10" />

                              {copyMenuId === r.id ? (
                                <div className="px-3 py-1.5">
                                  <div className="text-[11px] text-admin-ink/55 mb-1">Copy as:</div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      onClick={() => handleDuplicate(r.id, "quote")}
                                      disabled={isBusy}
                                      className="text-xs px-2 py-1 rounded-lg bg-admin-ink/10 hover:bg-admin-ink/20 disabled:opacity-40"
                                    >
                                      {isBusy ? "…" : "Quote"}
                                    </button>
                                    <button
                                      onClick={() => handleDuplicate(r.id, "invoice")}
                                      disabled={isBusy}
                                      className="text-xs px-2 py-1 rounded-lg bg-admin-ink/10 hover:bg-admin-ink/20 disabled:opacity-40"
                                    >
                                      {isBusy ? "…" : "Invoice"}
                                    </button>
                                    <button
                                      onClick={() => setCopyMenuId(null)}
                                      className="text-xs px-1.5 py-1 text-admin-ink/62 hover:text-admin-ink"
                                      title="Cancel"
                                    >
                                      ✕
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  onClick={() => setCopyMenuId(r.id)}
                                  title="Create an independent copy of this as a new quote or invoice"
                                  className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                                >
                                  Create a copy
                                </button>
                              )}

                              <div className="my-1 border-t border-admin-ink/10" />

                              {r.status === "quote" ? (
                                <>
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      handleConvert(r.id);
                                    }}
                                    disabled={isBusy}
                                    className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10 disabled:opacity-40"
                                  >
                                    {isBusy ? "…" : r.linkedInvoiceId ? "View invoice" : "Convert to invoice"}
                                  </button>
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setPaymentModalRecord(r);
                                    }}
                                    title="Set a deposit amount for the pay page link, or record a deposit taken another way (cash, check), before converting this to an invoice"
                                    className={`w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10 font-medium ${
                                      (r.amountPaid ?? 0) > 0 ? "text-green-700" : "text-blue-700"
                                    }`}
                                  >
                                    {paidInFull
                                      ? `Paid ($${(r.amountPaid ?? 0).toFixed(2)})`
                                      : partiallyPaid
                                        ? `Deposit ($${(r.amountPaid ?? 0).toFixed(2)})`
                                        : "Deposit"}
                                  </button>
                                  {!paidInFull && (
                                    <button
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        handleCopyPayPageLink(r.id);
                                      }}
                                      title="Copy a link to this site's own branded pay page for this quote's deposit"
                                      className="w-full text-left text-xs px-3 py-1.5 text-admin-accent hover:bg-admin-ink/10"
                                    >
                                      Copy pay page link
                                    </button>
                                  )}
                                </>
                              ) : (
                                <>
                                  {r.linkedQuoteId && (
                                    <>
                                      <button
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          onEdit(r.linkedQuoteId!);
                                        }}
                                        className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                                        title="Open the quote this invoice was created from"
                                      >
                                        View quote
                                      </button>
                                      <button
                                        onClick={() => {
                                          setOpenMenuId(null);
                                          downloadPdf(r.linkedQuoteId!, "customer");
                                        }}
                                        className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                                        title={`Download the original quote ${r.linkedQuoteNumber ?? ""} this invoice was converted from`}
                                      >
                                        Quote PDF
                                      </button>
                                    </>
                                  )}
                                  {r.invoiceStatus !== "paid" && (
                                    <button
                                      onClick={() => {
                                        setOpenMenuId(null);
                                        handleCopyPayPageLink(r.id);
                                      }}
                                      title="Copy a link to this site's own branded payment page for this invoice"
                                      className="w-full text-left text-xs px-3 py-1.5 text-admin-accent hover:bg-admin-ink/10"
                                    >
                                      Copy pay page link
                                    </button>
                                  )}
                                  <button
                                    onClick={() => {
                                      setOpenMenuId(null);
                                      setPaymentModalRecord(r);
                                    }}
                                    className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                                  >
                                    Payment
                                  </button>
                                </>
                              )}

                              <div className="my-1 border-t border-admin-ink/10" />

                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setSendModalRecord(r);
                                }}
                                className="w-full text-left text-xs px-3 py-1.5 hover:bg-admin-ink/10"
                              >
                                Send
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  handleSendToJobs(r.id);
                                }}
                                disabled={isBusy}
                                title="Create a production job per line item, assigned to each item's decoration type"
                                className="w-full text-left text-xs px-3 py-1.5 text-blue-700 hover:bg-admin-ink/10 disabled:opacity-40"
                              >
                                {isBusy ? "…" : "Send to Jobs"}
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  handleArchive(r.id, !r.archivedAt);
                                }}
                                disabled={isBusy}
                                className="w-full text-left text-xs px-3 py-1.5 text-admin-ink/88 hover:bg-admin-ink/10 disabled:opacity-40"
                              >
                                {r.archivedAt ? "Unarchive" : "Archive"}
                              </button>
                              <button
                                onClick={() => {
                                  setOpenMenuId(null);
                                  setDeleteReason("");
                                  setDeleteTarget(r);
                                }}
                                disabled={isBusy}
                                className="w-full text-left text-xs px-3 py-1.5 text-red-600 hover:bg-red-500/10 disabled:opacity-40"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={() => setDeleteTarget(null)}>
          <div className="w-full max-w-md rounded-2xl bg-admin-card p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold text-admin-ink">
              Delete {deleteTarget.status === "invoice" ? deleteTarget.invoiceNumber : deleteTarget.quoteNumber}?
            </h3>
            <p className="mt-1 text-xs text-admin-ink/70">
              {[deleteTarget.computed.customerName, deleteTarget.computed.customerCompany].filter(Boolean).join(" — ")} · $
              {deleteTarget.computed.grandTotal.toFixed(2)}. It goes to Recently deleted and is removed for good after{" "}
              {DELETED_RETENTION_DAYS} days.
            </p>
            <label className="mt-3 block text-xs text-admin-ink/80">
              Reason (optional)
              <textarea
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                rows={3}
                autoFocus
                placeholder="e.g. duplicate, customer cancelled, made by mistake"
                className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="px-3 py-1.5 rounded-xl text-sm border border-admin-ink/20">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const t = deleteTarget;
                  setDeleteTarget(null);
                  handleDelete(t.id, deleteReason);
                }}
                className="px-3 py-1.5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {bulkDeleteOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" onClick={() => setBulkDeleteOpen(false)}>
          <div className="w-full max-w-md rounded-2xl bg-admin-card p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-semibold text-admin-ink">
              Delete {shownSelected.length} {view === "invoices" ? "invoice" : "quote"}
              {shownSelected.length > 1 ? "s" : ""}?
            </h3>
            <p className="mt-1 text-xs text-admin-ink/70">
              {shownSelected.map((r) => (r.status === "invoice" ? r.invoiceNumber : r.quoteNumber)).join(", ")}. They go to Recently deleted and
              are removed for good after {DELETED_RETENTION_DAYS} days.
            </p>
            <label className="mt-3 block text-xs text-admin-ink/80">
              Reason (optional, applies to all)
              <textarea
                value={deleteReason}
                onChange={(e) => setDeleteReason(e.target.value)}
                rows={3}
                autoFocus
                placeholder="e.g. duplicate options, customer picked another quote"
                className="mt-1 w-full border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setBulkDeleteOpen(false)} className="px-3 py-1.5 rounded-xl text-sm border border-admin-ink/20">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setBulkDeleteOpen(false);
                  void runBulk("delete", shownSelected.map((r) => r.id), deleteReason);
                }}
                className="px-3 py-1.5 rounded-xl text-sm font-semibold bg-red-600 text-white hover:bg-red-700"
              >
                Delete {shownSelected.length}
              </button>
            </div>
          </div>
        </div>
      )}

      {paymentModalRecord && (
        <AdminInvoicePaymentModal
          record={paymentModalRecord}
          onClose={() => setPaymentModalRecord(null)}
          onUpdated={(updated) => {
            setPaymentModalRecord(updated);
            setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          }}
        />
      )}

      {sendModalRecord && (
        <AdminSendDocumentModal record={sendModalRecord} onClose={() => setSendModalRecord(null)} />
      )}

      {jobFolderModalRecord && (
        <AdminJobFolderModal
          record={jobFolderModalRecord}
          onClose={() => setJobFolderModalRecord(null)}
          onUpdated={(updated) => {
            setJobFolderModalRecord(updated);
            setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
          }}
        />
      )}
    </div>
  );
}
