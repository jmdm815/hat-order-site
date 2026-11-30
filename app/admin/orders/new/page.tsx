import { redirect } from "next/navigation";
import { isAdminAuthed } from "@/lib/admin-auth";
import AdminQuotePageClient from "@/components/AdminQuotePageClient";

export default async function NewOrderPage({ searchParams }: { searchParams: Promise<{ customerId?: string; contactId?: string }> }) {
  if (!(await isAdminAuthed())) redirect("/admin");
  const { customerId, contactId } = await searchParams;
  return <AdminQuotePageClient createAs="order" initialCustomerId={customerId} initialContactId={contactId} />;
}
