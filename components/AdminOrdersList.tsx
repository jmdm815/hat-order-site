"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { OrderStage } from "@/lib/quotes-store";

type Row = {
  id: string;
  number: string;
  stage: OrderStage;
  customerName: string;
  customerCompany: string;
  customerEmail: string;
  total: number;
  paid: number;
  balance: number;
  createdAt: string;
  updatedAt: string;
  approval: "pending" | "approved" | "changes" | "waived" | "none";
};

export const STAGE_LABEL: Record<OrderStage, string> = { quote: "Quote", order: "Order", invoiced: "Invoiced", paid: "Paid", done: "Done" };
export const STAGE_CHIP: Record<OrderStage, string> = {
  quote: "bg-[#eef1f6] text-[#3a4357]",
  order: "bg-[#e4ebff] text-[#1f3a8a]",
  invoiced: "bg-[#fff1d6] text-[#7a4b00]",
  paid: "bg-[#dcf5e4] text-[#166534]",
  done: "bg-[#e9e3f7] text-[#4c2c8a]",
};
const TABS: { id: OrderStage | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "quote", label: "Quotes" },
  { id: "order", label: "Orders" },
  { id: "invoiced", label: "Invoiced" },
  { id: "paid", label: "Paid" },
  { id: "done", label: "Done" },
];
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// Orders past the quote stage with no approval get a gentle reminder.
function ApprovalBadge({ a, stage }: { a: Row["approval"]; stage: OrderStage }) {
  if (a === "waived" || (a === "none" && (stage === "quote" || stage === "done"))) return null;
  const map = {
    none: ["No mock-up approval yet", "bg-admin-ink/[0.06] text-admin-ink/70"],
    pending: ["Mock-up sent", "bg-[#fff1d6] text-[#7a4b00]"],
    approved: ["Mock-up approved", "bg-[#dcf5e4] text-[#166534]"],
    changes: ["Changes asked", "bg-[#fde2e2] text-[#991b1b]"],
  } as const;
  const [label, cls] = map[a];
  return <span className={`inline-block px-2 py-0.5 rounded-full text-[12px] font-semibold ${cls}`}>{label}</span>;
}

export default function AdminOrdersList() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [persistent, setPersistent] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<OrderStage | "all">("all");
  const [q, setQ] = useState("");

  useEffect(() => {
    fetch("/api/admin/orders", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d.error) throw new Error(d.error);
        setRows(d.orders);
        setPersistent(d.persistent !== false);
      })
      .catch(() => setError("Couldn't load orders. Refresh to try again."));
  }, []);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: rows?.length ?? 0 };
    for (const r of rows ?? []) c[r.stage] = (c[r.stage] ?? 0) + 1;
    return c;
  }, [rows]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/^#/, "");
    return (rows ?? []).filter(
      (r) =>
        (tab === "all" || r.stage === tab) &&
        (!needle || [r.number, r.customerName, r.customerCompany, r.customerEmail].some((v) => v.toLowerCase().includes(needle)))
    );
  }, [rows, tab, q]);

  return (
    <div className="space-y-4">
      {!persistent && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          No durable storage is connected to this deployment, so orders only last until the next cold start or redeploy.
        </p>
      )}
      <div role="tablist" aria-label="Stage" className="flex gap-1 overflow-x-auto bg-admin-card border border-admin-ink/10 rounded-2xl p-1 w-fit max-w-full">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`shrink-0 h-10 px-3.5 rounded-xl text-[15px] font-semibold ${tab === t.id ? "bg-admin-accent text-admin-accent-ink" : "text-admin-ink/75 hover:bg-admin-ink/5"}`}
          >
            {t.label} <span className="font-normal opacity-70">{counts[t.id] ?? 0}</span>
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-1 max-w-md">
        <span className="text-[13px] text-admin-ink/65">Search</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Customer, company or number"
          className="h-11 rounded-xl border border-admin-ink/20 bg-admin-card px-3 text-[15px]"
        />
      </label>

      {error && <p className="text-sm text-red-600">{error}</p>}
      {!rows && !error && <p className="text-sm text-admin-ink/65">Loading…</p>}
      {rows && shown.length === 0 && (
        <div className="rounded-2xl border border-admin-ink/10 bg-admin-card p-6 text-[15px] text-admin-ink/75">
          {rows.length === 0 ? (
            <>
              No orders yet.{" "}
              <Link href="/admin/orders/new" className="font-semibold underline">
                Start the first one
              </Link>
              . Your current quotes and invoices stay where they are.
            </>
          ) : (
            "Nothing matches that search."
          )}
        </div>
      )}

      {shown.length > 0 && (
        <>
          {/* Folded phone: cards */}
          <ul className="min-[600px]:hidden space-y-2">
            {shown.map((r) => (
              <li key={r.id}>
                <Link href={`/admin/orders/${r.id}`} className="block rounded-2xl border border-admin-ink/10 bg-admin-card p-3.5 active:bg-admin-ink/[0.04]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-admin-ink">#{r.number}</span>
                    <span className={`px-2.5 py-0.5 rounded-full text-[13px] font-semibold ${STAGE_CHIP[r.stage]}`}>{STAGE_LABEL[r.stage]}</span>
                  </div>
                  <div className="mt-1 font-semibold text-[15px] text-admin-ink truncate">{r.customerCompany || r.customerName || "No customer yet"}</div>
                  {r.customerCompany && r.customerName && <div className="text-[13px] text-admin-ink/65 truncate">{r.customerName}</div>}
                  <div className="mt-2 flex items-center justify-between gap-2 text-[14px]">
                    <span className="font-semibold">{money(r.total)}</span>
                    <span className="text-admin-ink/65">{r.balance > 0 && r.stage !== "quote" ? `${money(r.balance)} due` : day(r.updatedAt)}</span>
                  </div>
                  <div className="mt-2 empty:hidden"><ApprovalBadge a={r.approval} stage={r.stage} /></div>
                </Link>
              </li>
            ))}
          </ul>

          {/* Unfolded phone and computer: table */}
          <div className="hidden min-[600px]:block rounded-2xl border border-admin-ink/10 bg-admin-card overflow-x-auto">
            <table className="w-full min-w-[640px] text-[15px] border-collapse">
              <thead>
                <tr className="text-left text-[13px] text-admin-ink/60 border-b border-admin-ink/10">
                  <th className="px-4 py-3 font-semibold">Order</th>
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Stage</th>
                  <th className="px-4 py-3 font-semibold text-right">Total</th>
                  <th className="px-4 py-3 font-semibold text-right">Balance</th>
                  <th className="px-4 py-3 font-semibold">Updated</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-b border-admin-ink/5 last:border-b-0 hover:bg-admin-ink/[0.03]">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Link href={`/admin/orders/${r.id}`} className="font-bold text-admin-accent hover:underline">
                        #{r.number}
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <Link href={`/admin/orders/${r.id}`} className="block">
                        <span className="block font-semibold text-admin-ink">{r.customerCompany || r.customerName || "No customer yet"}</span>
                        {r.customerCompany && r.customerName && <span className="block text-[13px] text-admin-ink/65">{r.customerName}</span>}
                      </Link>
                      <div className="mt-1 empty:hidden"><ApprovalBadge a={r.approval} stage={r.stage} /></div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2.5 py-0.5 rounded-full text-[13px] font-semibold ${STAGE_CHIP[r.stage]}`}>{STAGE_LABEL[r.stage]}</span>
                    </td>
                    <td className="px-4 py-3 text-right font-semibold whitespace-nowrap">{money(r.total)}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap text-admin-ink/80">{r.stage === "quote" ? "—" : money(r.balance)}</td>
                    <td className="px-4 py-3 whitespace-nowrap text-admin-ink/65">{day(r.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
