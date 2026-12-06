import { notFound, redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import { DEMO_QUOTES } from "@/lib/sales-demo-data";
import SalesQuoteScreen from "@/components/sales/SalesQuoteScreen";

export const metadata = { title: "JM Media Sales · Quote" };

export default async function SalesQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSalesUser();
  if (!user) redirect("/sales/login");
  const { id } = await params;
  const quote = DEMO_QUOTES.find((q) => q.id === id);
  if (!quote) notFound();
  return <SalesQuoteScreen quote={quote} repName={user.name} />;
}
