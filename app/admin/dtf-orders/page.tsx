import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import AdminShell, { AdminPageHeader } from "@/components/AdminShell";
import { listSheets } from "@/lib/gang-sheet-store";
import { getSquareClient, getSquareLocationId, isSquareConfigured } from "@/lib/square-client";
import type { GangSheetRecord } from "@/lib/gang-sheet";

export const metadata = { title: "DTF Orders · JM Digital Media" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Gang sheets saved from the website's DTF designer, newest first, with their
// 300 dpi print files. "Paid" comes from the Square order the checkout made.

type Paid = "paid" | "unpaid" | "unknown";

async function paidStatus(recs: GangSheetRecord[]): Promise<Map<string, Paid>> {
  const out = new Map<string, Paid>();
  const ids = [...new Set(recs.map((r) => r.checkout?.squareOrderId).filter((x): x is string => !!x))];
  if (!ids.length || !isSquareConfigured()) return out;
  try {
    const client = getSquareClient();
    for (let i = 0; i < ids.length; i += 100) {
      const res = await client.orders.batchGet({ locationId: getSquareLocationId(), orderIds: ids.slice(i, i + 100) });
      for (const o of res.orders ?? []) {
        if (!o.id) continue;
        const due = o.netAmountDueMoney?.amount;
        out.set(o.id, (o.tenders?.length ?? 0) > 0 && (due === undefined || due === BigInt(0)) ? "paid" : "unpaid");
      }
    }
  } catch (err) {
    console.error("dtf-orders: Square order lookup failed", err);
  }
  return out;
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default async function Page({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  const showAll = (await searchParams).all === "1";
  const recs = (await listSheets(showAll ? 150 : 100)).filter((r) => r.source === "jm" && (showAll || r.checkout));
  const paid = await paidStatus(recs);

  return (
    <AdminShell active="dtf-orders">
      <AdminPageHeader
        title="DTF Orders"
        description="Gang sheets from the website designer. Download the 300 dpi print file for each order."
      />
      <div className="mb-4 flex items-center gap-3 text-sm">
        <a href="/admin/dtf-orders" className={`rounded-lg px-3 py-1.5 font-semibold ${!showAll ? "bg-admin-ink text-white" : "border border-admin-ink/15"}`}>Sent to checkout</a>
        <a href="/admin/dtf-orders?all=1" className={`rounded-lg px-3 py-1.5 font-semibold ${showAll ? "bg-admin-ink text-white" : "border border-admin-ink/15"}`}>All saved sheets</a>
      </div>
      {recs.length === 0 ? (
        <p className="rounded-xl border border-admin-ink/10 bg-white p-6 text-sm text-admin-ink/70">No gang sheets yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-admin-bg text-left text-xs uppercase tracking-wide text-admin-ink/60">
              <tr>
                <th className="px-3 py-2">Sheet</th>
                <th className="px-3 py-2">Saved</th>
                <th className="px-3 py-2">Size × copies</th>
                <th className="px-3 py-2">Order</th>
                <th className="px-3 py-2">Payment</th>
                <th className="px-3 py-2">Print file</th>
              </tr>
            </thead>
            <tbody>
              {recs.map((r) => {
                const p: Paid = r.checkout?.squareOrderId ? paid.get(r.checkout.squareOrderId) ?? "unknown" : "unknown";
                const copies = r.checkout?.copies ?? r.quantity;
                return (
                  <tr key={r.id} className="border-t border-admin-ink/10 align-top">
                    <td className="px-3 py-2">
                      <a href={`/gang-sheet/${r.id}`} target="_blank" rel="noopener" className="font-bold underline-offset-2 hover:underline">{r.number}</a>
                      <div className="text-xs text-admin-ink/60">{r.mode === "upload" ? "Uploaded sheet" : `${r.items.length} designs`}</div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(r.createdAt)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">24 × {r.lengthIn} in × {copies}</td>
                    <td className="px-3 py-2">
                      {r.checkout ? (
                        <>
                          <div className="font-semibold">{r.checkout.ref}</div>
                          <div className="text-xs text-admin-ink/60">{r.checkout.fulfillment === "pickup" ? "Pickup" : "Ship"} · {fmtDate(r.checkout.at)}</div>
                        </>
                      ) : (
                        <span className="text-admin-ink/50">Not sent to checkout</span>
                      )}
                      {(r.customer.name || r.customer.email) && <div className="text-xs text-admin-ink/60">{[r.customer.name, r.customer.email].filter(Boolean).join(" · ")}</div>}
                      {r.customer.notes && <div className="mt-1 text-xs italic text-admin-ink/70">“{r.customer.notes}”</div>}
                    </td>
                    <td className="px-3 py-2">
                      {p === "paid" ? (
                        <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">Paid</span>
                      ) : p === "unpaid" ? (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">Not paid</span>
                      ) : (
                        <span className="text-xs text-admin-ink/50">{r.checkout ? "Check Square" : "—"}</span>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {r.status === "ready" ? (
                        <div className="flex flex-wrap gap-2">
                          <a href={`/api/gang-sheet/${r.id}/file?kind=png&download=1`} className="rounded-lg bg-admin-ink px-3 py-1.5 text-xs font-bold text-white">Download PNG</a>
                          <a href={`/api/gang-sheet/${r.id}/file?kind=preview`} target="_blank" rel="noopener" className="rounded-lg border border-admin-ink/15 px-3 py-1.5 text-xs font-semibold">Preview</a>
                        </div>
                      ) : r.status === "failed" ? (
                        <span className="text-xs font-semibold text-red-700">Render failed: {r.error ?? "unknown"}</span>
                      ) : (
                        <span className="text-xs text-admin-ink/60">Rendering…</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </AdminShell>
  );
}
