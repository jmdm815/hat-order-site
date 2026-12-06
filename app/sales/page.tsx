import Link from "next/link";
import { redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import { listTestRecords } from "@/lib/sales-test-store";
import SalesShell from "@/components/sales/SalesShell";

export const metadata = { title: "JM Media Sales" };

function money(n: number) {
  return "$" + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export default async function SalesHome({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await getSalesUser();
  if (!user) redirect("/sales/login");
  const { tab } = await searchParams;
  const invoices = tab === "invoices";
  const records = (await listTestRecords(user.repId)).filter((r) =>
    invoices ? r.status === "invoice" : r.status === "quote"
  );

  return (
    <SalesShell active={invoices ? "invoices" : "quotes"} repName={user.name}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl sm:text-[28px] font-bold text-admin-ink leading-tight">
          {invoices ? "Invoices" : "Quotes"}
        </h1>
        <Link
          href={invoices ? "/sales/builder/new?kind=invoice" : "/sales/builder/new"}
          className="px-4 py-2.5 rounded-xl text-sm font-semibold bg-admin-accent text-admin-accent-ink hover:bg-admin-accent-dim"
        >
          {invoices ? "+ New invoice" : "+ New quote"}
        </Link>
      </div>

      {records.length === 0 ? (
        <div className="bg-admin-card rounded-2xl border border-admin-ink/10 p-8 text-center text-admin-ink/70">
          No test {invoices ? "invoices" : "quotes"} yet. Tap &ldquo;{invoices ? "+ New invoice" : "+ New quote"}&rdquo; to make one.
        </div>
      ) : (
        <ul className="bg-admin-card rounded-2xl border border-admin-ink/10 divide-y divide-admin-ink/10">
          {records.map((r) => {
            const number = r.status === "invoice" ? r.invoiceNumber : r.quoteNumber;
            const pieces = r.computed.lines.reduce(
              (t, l) => t + l.sizes.reduce((s, z) => s + z.quantity, 0),
              0
            );
            return (
              <li key={r.id}>
                <Link href={`/sales/builder/${r.id}`} className="flex items-center justify-between gap-4 px-4 sm:px-5 py-4 hover:bg-admin-ink/[0.03]">
                  <div className="min-w-0">
                    <div className="font-semibold text-admin-ink truncate">
                      {number} · {r.computed.customerName || "No customer yet"}
                    </div>
                    <div className="text-sm text-admin-ink/60">
                      {r.computed.quoteDate} · {pieces} pcs
                      {r.linkedInvoiceNumber ? ` · converted to ${r.linkedInvoiceNumber}` : ""}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-semibold text-admin-ink">{money(r.computed.grandTotal)}</div>
                    {r.status === "invoice" && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-amber-50 text-amber-800">Unpaid</span>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </SalesShell>
  );
}
