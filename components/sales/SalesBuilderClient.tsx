"use client";

// Must come first: redirects the builder's /api/admin calls to the test sandbox.
import "./salesFetchSandbox";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AdminQuoteBuilder from "@/components/AdminQuoteBuilder";
import SalesShell from "@/components/sales/SalesShell";
import type { QuoteRecord } from "@/lib/quotes-store";

export default function SalesBuilderClient({
  quoteId,
  createAs = "quote",
  repName,
}: {
  quoteId?: string;
  createAs?: "quote" | "invoice";
  repName: string;
}) {
  const router = useRouter();
  const [record, setRecord] = useState<QuoteRecord | null>(null);
  const [loading, setLoading] = useState(Boolean(quoteId));
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    if (!quoteId) return;
    let cancelled = false;
    fetch(`/api/sales/admin/quotes/${quoteId}`)
      .then(async (r) => {
        if (!r.ok) {
          if (!cancelled) setNotFound(true);
          return;
        }
        const data = await r.json();
        if (!cancelled) setRecord(data.record as QuoteRecord);
      })
      .catch(() => !cancelled && setNotFound(true))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [quoteId]);

  const isInvoice = record ? record.status === "invoice" : createAs === "invoice";
  const title = !quoteId
    ? isInvoice
      ? "New invoice"
      : "New quote"
    : record
      ? isInvoice
        ? `Editing invoice ${record.invoiceNumber}`
        : `Editing quote ${record.quoteNumber ?? ""}`
      : "Quote";

  return (
    <SalesShell active={isInvoice ? "invoices" : "quotes"} repName={repName}>
      <Link
        href={isInvoice ? "/sales?tab=invoices" : "/sales"}
        className="inline-block mb-3 text-sm text-admin-ink/60 hover:text-admin-ink"
      >
        {isInvoice ? "← All invoices" : "← All quotes"}
      </Link>
      <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight mb-6">{title}</h1>
      {loading && <p className="text-admin-ink/72 text-sm">Loading…</p>}
      {notFound && (
        <p className="text-sm text-red-500">
          That test quote couldn&apos;t be found.{" "}
          <Link href="/sales" className="underline">
            Back to the list
          </Link>
        </p>
      )}
      {!loading && !notFound && (
        <AdminQuoteBuilder
          key={record?.id ?? "new"}
          initialRecord={record}
          createAs={createAs}
          apiBase="/api/sales/admin"
          recordHref={(id) => `/sales/builder/${id}`}
          onSaved={(saved) => {
            setRecord(saved);
            if (!quoteId) router.replace(`/sales/builder/${saved.id}`);
          }}
        />
      )}
    </SalesShell>
  );
}
