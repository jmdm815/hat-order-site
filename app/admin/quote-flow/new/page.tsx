import { redirect } from "next/navigation";
import { isAdminAuthed } from "@/lib/admin-auth";
import QuoteFlow from "@/components/quote-flow/QuoteFlow";

// New quote, step-by-step flow (see components/quote-flow/QuoteFlow.tsx).
// The classic builder stays at /admin/quotes/new.
export default async function NewQuoteFlowPage() {
  if (!(await isAdminAuthed())) {
    redirect("/admin");
  }
  return <QuoteFlow />;
}
