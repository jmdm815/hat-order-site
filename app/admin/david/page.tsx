import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import AdminShell, { AdminPageHeader } from "@/components/AdminShell";
import { listSignups } from "@/lib/david-store";
import { fontLabel } from "@/lib/david";

export const metadata = { title: "David graduation tumblers · JM Digital Media" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const money = (n: number) => `$${n.toFixed(2)}`;
const how = (d: { method: string; amount: number; demo?: boolean; wallet?: string }) =>
  d.method === "none" ? "—" : `${money(d.amount)} ${d.method === "card" ? (d.demo ? "card (test)" : d.wallet === "apple_pay" ? "Apple Pay" : "card") : "Zelle (check)"}`;

export default async function Page() {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  const all = await listSignups();
  const rows = all.filter((r) => r.kind !== "donation");
  const gifts = all.filter((r) => r.kind === "donation");
  const card = all.filter((r) => r.donation.method === "card").reduce((t, r) => t + r.donation.amount, 0);
  const zelle = all.filter((r) => r.donation.method === "zelle").reduce((t, r) => t + r.donation.amount, 0);

  return (
    <AdminShell>
      <AdminPageHeader
        title="David graduation tumblers"
        description={<>Sign-ups from the public page <a className="underline" href="/david" target="_blank" rel="noopener">/david</a>. Card donations go to Square; Zelle donations are pledges to check.</>}
        actions={<div className="flex gap-2"><a href="/admin/david/donors" className="rounded-lg border border-admin-ink/20 px-3 py-1.5 text-sm font-bold">Donor list for David</a><a href="/api/david/export" className="rounded-lg bg-admin-ink px-3 py-1.5 text-sm font-bold text-white">Download CSV</a></div>}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {[["Tumblers", String(rows.length)], ["Card donations (paid)", money(card)], ["Zelle pledges", money(zelle)]].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-admin-ink/10 bg-white p-4">
            <div className="text-sm text-admin-ink/60">{k}</div>
            <div className="text-2xl font-extrabold">{v}</div>
          </div>
        ))}
      </div>

      {gifts.length > 0 && (
        <div className="mb-4 overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
          <div className="px-3 pt-3 text-sm font-bold">Donations only (no tumbler)</div>
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-admin-ink/60">
              <tr><th className="px-3 py-2">Name / email</th><th className="px-3 py-2">Donation</th><th className="px-3 py-2">Given</th></tr>
            </thead>
            <tbody>
              {gifts.map((r) => (
                <tr key={r.id} className="border-t border-admin-ink/10">
                  <td className="px-3 py-2">{r.name}<div className="text-xs text-admin-ink/60">{r.email}</div></td>
                  <td className="px-3 py-2 whitespace-nowrap">{how(r.donation)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{fmt(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="rounded-xl border border-admin-ink/10 bg-white p-6 text-sm text-admin-ink/70">No sign-ups yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-admin-bg text-left text-xs text-admin-ink/60">
              <tr><th className="px-3 py-2">Name on back</th><th className="px-3 py-2">Font</th><th className="px-3 py-2">Name / email</th><th className="px-3 py-2">Donation</th><th className="px-3 py-2">Signed up</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-admin-ink/10 align-top">
                  <td className="px-3 py-2 font-extrabold">{r.engrave}</td>
                  <td className="px-3 py-2">{fontLabel(r.font ?? "script")}</td>
                  <td className="px-3 py-2">{r.name}<div className="text-xs text-admin-ink/60">{r.email}</div></td>
                  <td className="px-3 py-2 whitespace-nowrap">{how(r.donation)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{fmt(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AdminShell>
  );
}
