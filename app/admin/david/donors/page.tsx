import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import { listSignups } from "@/lib/david-store";
import { DAVID } from "@/lib/david";
import PrintButton from "./PrintButton";

export const metadata = { title: "Donations for David · JM Digital Media" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const money = (n: number) => `$${n.toFixed(2)}`;
const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });

// Printable list of everyone who donated, to hand to David with the money.
export default async function Page() {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  const donors = (await listSignups()).filter((r) => r.donation.method !== "none" && r.donation.amount > 0);
  const card = donors.filter((r) => r.donation.method === "card" && !r.donation.demo);
  const zelle = donors.filter((r) => r.donation.method === "zelle");
  const test = donors.filter((r) => r.donation.demo);
  const sum = (rs: typeof donors) => rs.reduce((t, r) => t + r.donation.amount, 0);
  const rows = [...card, ...zelle];

  return (
    <main className="mx-auto max-w-3xl bg-white p-8 text-[#1d2b3a] print:p-0">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold">Donations for {DAVID.grad}</h1>
          <p className="mt-1 text-sm text-[#5a6b7a]">Graduation celebration · {DAVID.celebration}, 2026 · {rows.length} donation{rows.length === 1 ? "" : "s"}</p>
        </div>
        <div className="flex gap-2 print:hidden">
          <a href="/admin/david" className="rounded-lg border border-[#d5dde6] px-3 py-1.5 text-sm font-bold">Back</a>
          <PrintButton />
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-xl border border-[#d5dde6] p-6 text-sm">No donations yet.</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-[#1d2b3a] text-left">
              <th className="py-2 pr-3">#</th><th className="py-2 pr-3">Name</th><th className="py-2 pr-3 text-right">Amount</th><th className="py-2 pr-3">How</th><th className="py-2 pr-3">Date</th><th className="py-2">Received</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.id} className="border-b border-[#d5dde6]">
                <td className="py-2 pr-3 text-[#5a6b7a]">{i + 1}</td>
                <td className="py-2 pr-3 font-semibold">{r.name}</td>
                <td className="py-2 pr-3 text-right font-bold tabular-nums">{money(r.donation.amount)}</td>
                <td className="py-2 pr-3">{r.donation.method === "card" ? (r.donation.wallet === "apple_pay" ? "Apple Pay" : "Card") : "Zelle"}</td>
                <td className="py-2 pr-3 whitespace-nowrap">{fmt(r.createdAt)}</td>
                <td className="py-2">{r.donation.method === "card" ? "Paid" : "☐"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td colSpan={2} className="pt-3 pr-3 text-right">Card / Apple Pay (paid)</td><td className="pt-3 pr-3 text-right font-bold tabular-nums">{money(sum(card))}</td><td colSpan={3} /></tr>
            <tr><td colSpan={2} className="pr-3 text-right">Zelle (check each one came in)</td><td className="pr-3 text-right font-bold tabular-nums">{money(sum(zelle))}</td><td colSpan={3} /></tr>
            <tr className="text-base"><td colSpan={2} className="pt-2 pr-3 text-right font-extrabold">Total</td><td className="pt-2 pr-3 text-right font-extrabold tabular-nums">{money(sum(rows))}</td><td colSpan={3} /></tr>
          </tfoot>
        </table>
      )}
      {test.length > 0 && <p className="mt-4 text-xs text-[#5a6b7a] print:hidden">{test.length} test card donation(s) not counted.</p>}
      <p className="mt-8 text-xs text-[#5a6b7a]">All donations go to David. Collected through the tumbler sign-up sponsored by JM Digital Media.</p>
    </main>
  );
}
