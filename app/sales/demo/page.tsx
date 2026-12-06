import Link from "next/link";
import { redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import { DEMO_QUOTES, customerTotal, money } from "@/lib/sales-demo-data";

export const metadata = { title: "JM Media Sales" };

const statusStyle: Record<string, string> = {
  Draft: "bg-slate-100 text-slate-700",
  Sent: "bg-blue-50 text-blue-800",
  Accepted: "bg-green-50 text-green-800",
  Paid: "bg-green-50 text-green-800",
  Unpaid: "bg-amber-50 text-amber-800",
};

export default async function SalesDashboard({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const user = await getSalesUser();
  if (!user) redirect("/sales/login");
  const { tab } = await searchParams;
  const kind = tab === "invoices" ? "invoice" : "quote";
  const list = DEMO_QUOTES.filter((q) => q.kind === kind);

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto p-5 sm:p-8 flex flex-col gap-5">
      <header className="flex items-start justify-between gap-4">
        <div>
          <div className="text-sm text-slate-500">JM Media Sales · {user.name} ({user.repId})</div>
          <h1 className="text-2xl font-bold">Presentation demo</h1>
        </div>
        <Link href="/sales" className="text-sm text-slate-500 underline">‹ Back to sales</Link>
      </header>
      <p className="text-sm bg-amber-50 text-amber-900 rounded-lg px-3 py-2">
        Demo account: sample customers and sample prices only. Nothing here goes to the real admin.
      </p>
      <nav className="flex gap-2">
        {[
          { href: "/sales/demo", label: "Quotes", on: kind === "quote" },
          { href: "/sales/demo?tab=invoices", label: "Invoices", on: kind === "invoice" },
        ].map((t) => (
          <Link
            key={t.label}
            href={t.href}
            className={`px-4 py-2 rounded-lg text-sm font-semibold ${
              t.on ? "bg-admin-accent text-white" : "bg-white text-slate-700 border border-slate-200"
            }`}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <ul className="flex flex-col gap-3">
        {list.map((q) => {
          const pieces = q.lines.reduce((t, l) => t + l.sizes.reduce((s, z) => s + z.qty, 0), 0);
          return (
            <li key={q.id}>
              <Link
                href={`/sales/demo/${q.id}`}
                className="bg-white rounded-xl shadow-sm p-4 flex items-center justify-between gap-4 hover:shadow"
              >
                <div className="min-w-0">
                  <div className="font-semibold">
                    {q.id} · {q.customer}
                  </div>
                  <div className="text-sm text-slate-500 truncate">
                    {q.lines.map((l) => `${l.style} ${l.color}`).join(", ")} · {pieces} pcs · {q.date}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-semibold">{money(customerTotal(q, q.startLevel))}</div>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${statusStyle[q.status]}`}>{q.status}</span>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
