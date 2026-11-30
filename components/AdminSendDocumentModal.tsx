"use client";

import { useState } from "react";
import { QuoteRecord } from "@/lib/quotes-store";

type Props = {
  record: QuoteRecord;
  onClose: () => void;
  onSent?: () => void;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// "Send to customer" — opened from the "Send" button next to the PDF
// download buttons (components/AdminQuoteBuilder.tsx and
// AdminSavedQuotesList.tsx). Emails the quote/invoice PDF via
// app/api/admin/quotes/[id]/send/route.ts to one or more addresses: the
// customer's profile email is pre-filled as a removable starting point, and
// the admin can add/remove as many additional addresses as needed. Email is
// the only channel wired up right now — the "Email / SMS" toggle below is
// there so adding SMS later is just enabling the second option, not
// redesigning this modal.
export default function AdminSendDocumentModal({ record, onClose, onSent }: Props) {
  // Orders can email either printout; pick the invoice once it's past a quote.
  const [doc, setDoc] = useState<"quote" | "invoice">(
    record.order ? (record.order.stage === "quote" ? "quote" : "invoice") : record.status === "invoice" ? "invoice" : "quote"
  );
  const docLabel = doc === "invoice" ? `Invoice ${record.invoiceNumber ?? ""}`.trim() : `Quote ${record.quoteNumber ?? ""}`.trim();

  const [emails, setEmails] = useState<string[]>(
    record.computed.customerEmail ? [record.computed.customerEmail.trim().toLowerCase()] : []
  );
  const [newEmail, setNewEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string[] | null>(null);

  function addEmail() {
    const value = newEmail.trim().toLowerCase();
    if (!value) return;
    if (!EMAIL_RE.test(value)) {
      setEmailError("That doesn't look like a valid email address.");
      return;
    }
    if (emails.includes(value)) {
      setEmailError("That address is already in the list.");
      return;
    }
    setEmails((prev) => [...prev, value]);
    setNewEmail("");
    setEmailError(null);
    setSentTo(null);
  }

  function removeEmail(value: string) {
    setEmails((prev) => prev.filter((e) => e !== value));
    setSentTo(null);
  }

  async function handleSend() {
    if (emails.length === 0) {
      setSendError("Add at least one email address.");
      return;
    }
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(`/api/admin/quotes/${record.id}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(record.order ? { emails, doc } : { emails }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to send");
      setSentTo(data.sentTo ?? emails);
      onSent?.();
    } catch (e) {
      setSendError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-admin-bg/40 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-admin-card rounded-2xl shadow-xl max-w-md w-full max-h-[85vh] overflow-y-auto p-5 border border-admin-ink/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-admin-ink">Send to customer</h2>
            <p className="text-xs text-admin-ink/72">{docLabel || "This quote"}</p>
          </div>
          <button onClick={onClose} className="text-admin-ink/62 hover:text-admin-ink text-sm px-1">
            ✕
          </button>
        </div>

        {record.order && (
          <div className="mt-4" role="radiogroup" aria-label="Which document">
            <p className="text-xs font-medium text-admin-ink/80 mb-1.5">Which document</p>
            <div className="flex gap-2">
              {(["quote", "invoice"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={doc === d}
                  onClick={() => {
                    setDoc(d);
                    setSentTo(null);
                  }}
                  className={`flex-1 text-sm font-semibold px-3 py-2.5 rounded-xl border ${
                    doc === d ? "bg-admin-accent text-admin-accent-ink border-admin-accent" : "border-admin-ink/20 text-admin-ink hover:bg-admin-ink/5"
                  }`}
                >
                  {d === "invoice" ? `Invoice ${record.invoiceNumber}` : `Quote ${record.quoteNumber}`}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            className="flex-1 text-sm font-semibold px-3 py-2 rounded-xl bg-admin-accent text-admin-accent-ink"
          >
            Email
          </button>
          <button
            type="button"
            disabled
            title="SMS is coming soon"
            className="flex-1 text-sm font-medium px-3 py-2 rounded-xl border border-admin-ink/15 text-admin-ink/50 cursor-not-allowed"
          >
            SMS (coming soon)
          </button>
        </div>

        <div className="mt-4">
          <p className="text-xs font-medium text-admin-ink/80 uppercase tracking-wide mb-1.5">Send to</p>
          {emails.length === 0 ? (
            <p className="text-xs text-admin-ink/62 mb-2">
              No email on this customer&apos;s profile yet — add one below.
            </p>
          ) : (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {emails.map((e) => (
                <span
                  key={e}
                  className="flex items-center gap-1.5 text-xs bg-admin-ink/5 border border-admin-ink/10 rounded-full pl-3 pr-1.5 py-1 text-admin-ink/94"
                >
                  {e}
                  <button
                    type="button"
                    onClick={() => removeEmail(e)}
                    aria-label={`Remove ${e}`}
                    className="w-4 h-4 flex items-center justify-center rounded-full hover:bg-admin-ink/10 text-admin-ink/72 hover:text-admin-ink"
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                setEmailError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addEmail();
                }
              }}
              placeholder="Add an email address…"
              className="flex-1 bg-admin-card border border-admin-ink/20 rounded-xl px-2 py-1.5 text-sm outline-none focus:border-admin-accent focus:ring-2 focus:ring-admin-accent/20"
            />
            <button
              type="button"
              onClick={addEmail}
              className="shrink-0 text-sm px-3 py-1.5 rounded-xl border border-admin-ink/20 hover:bg-admin-ink/5"
            >
              + Add
            </button>
          </div>
          {emailError && <p className="mt-1.5 text-xs text-admin-accent">{emailError}</p>}
        </div>

        {sendError && <p className="mt-3 text-sm text-admin-accent font-medium">{sendError}</p>}
        {sentTo && (
          <p className="mt-3 text-sm font-medium text-green-700 bg-green-50 border border-green-200 rounded-xl px-3 py-2">
            Sent to {sentTo.join(", ")}.
          </p>
        )}

        <button
          onClick={handleSend}
          disabled={sending || emails.length === 0}
          className="mt-4 w-full py-2 rounded-xl bg-admin-accent text-admin-accent-ink text-sm font-semibold hover:bg-admin-accent/90 disabled:opacity-40"
        >
          {sending ? "Sending…" : `Send ${record.status === "invoice" ? "invoice" : "quote"} PDF`}
        </button>
        <p className="mt-2 text-xs text-admin-ink/62">
          Emails the same PDF as &quot;Download customer PDF&quot; to every address above.
        </p>
      </div>
    </div>
  );
}
