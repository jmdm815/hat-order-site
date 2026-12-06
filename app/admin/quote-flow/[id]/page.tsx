import { redirect } from "next/navigation";
import { isAdminAuthed } from "@/lib/admin-auth";
import QuoteFlow from "@/components/quote-flow/QuoteFlow";

// An existing quote in the step-by-step flow. ?add=1 (set right after the
// "New quote" pop-up saves) opens a blank line item straight away.
export default async function QuoteFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ add?: string }>;
}) {
  if (!(await isAdminAuthed())) {
    redirect("/admin");
  }
  const { id } = await params;
  const { add } = await searchParams;
  return <QuoteFlow key={id} quoteId={id} startAdding={add === "1"} />;
}
