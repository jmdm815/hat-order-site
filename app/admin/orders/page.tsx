import Link from "next/link";
import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import AdminShell, { AdminPageHeader } from "@/components/AdminShell";
import AdminOrdersList from "@/components/AdminOrdersList";

export const metadata = { title: "Orders · JM Digital Media" };
export const dynamic = "force-dynamic";

export default async function OrdersPage() {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  return (
    <AdminShell active="orders">
      <AdminPageHeader
        title="Orders"
        description="Every job in one place. Print the quote or the invoice from any order."
        actions={
          <Link
            href="/admin/orders/new"
            className="inline-flex items-center gap-2 h-11 px-5 rounded-full bg-admin-accent text-admin-accent-ink font-semibold text-[15px] hover:bg-admin-accent-dim"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden>
              <path d="M12 5v14M5 12h14" />
            </svg>
            New order
          </Link>
        }
      />
      <AdminOrdersList />
    </AdminShell>
  );
}
