import { redirect } from "next/navigation";
import { isAdminAuthed } from "@/lib/admin-auth";
import QuoteFlow from "@/components/quote-flow/QuoteFlow";

// New quote or invoice, step-by-step flow (see components/quote-flow/QuoteFlow.tsx).
// This is the default for "+ New quote" / "+ New invoice"; the classic
// builder stays at /admin/quotes/new.
// ?kind=invoice starts an invoice; ?customerId= pre-picks a saved customer.
export default async function NewQuoteFlowPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; customerId?: string }>;
}) {
  if (!(await isAdminAuthed())) {
    redirect("/admin");
  }
  const { kind, customerId } = await searchParams;
  return <QuoteFlow createAs={kind === "invoice" ? "invoice" : "quote"} initialCustomerId={customerId} />;
}
