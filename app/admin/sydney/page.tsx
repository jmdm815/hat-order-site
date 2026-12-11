import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import AdminShell, { AdminPageHeader } from "@/components/AdminShell";
import { listSignups } from "@/lib/sydney-store";
import { COLORS, DESIGNS, SIZES, designName } from "@/lib/sydney";

export const metadata = { title: "Sydney crewnecks · JM Digital Media" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const money = (n: number) => `$${n.toFixed(2)}`;

export default async function Page() {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  const all = await listSignups();
  const rows = all.filter((r) => r.kind !== "donation");
  const gifts = all.filter((r) => r.kind === "donation");
  const card = all.filter((r) => r.donation.method === "card").reduce((t, r) => t + r.donation.amount, 0);
  const zelle = all.filter((r) => r.donation.method === "zelle").reduce((t, r) => t + r.donation.amount, 0);
  const colorsUsed = COLORS.map((c) => c.name).filter((c) => rows.some((r) => r.color === c));
  const sizesUsed = SIZES.filter((z) => rows.some((r) => r.size === z));

  return (
    <AdminShell>
      <AdminPageHeader
        title="Sydney crewnecks"
        description={<>Sign-ups from the public page <a className="underline" href="/sydney" target="_blank" rel="noopener">/sydney</a>. Card donations go to Square; Zelle donations are pledges to check.</>}
        actions={<a href="/api/sydney/export" className="rounded-lg bg-admin-ink px-3 py-1.5 text-sm font-bold text-white">Download CSV</a>}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {[["Crewnecks", String(rows.length)], ["Card donations (paid)", money(card)], ["Zelle pledges", money(zelle)]].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-admin-ink/10 bg-white p-4">
            <div className="text-sm text-admin-ink/60">{k}</div>
            <div className="text-2xl font-extrabold">{v}</div>
          </div>
        ))}
      </div>

      {gifts.length > 0 && (
        <div className="mb-4 overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
          <div className="px-3 pt-3 text-sm font-bold">Donations only (no crewneck)</div>
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-left text-xs text-admin-ink/60">
              <tr><th className="px-3 py-2">Name / email</th><th className="px-3 py-2">Donation</th><th className="px-3 py-2">Given</th></tr>
            </thead>
            <tbody>
              {gifts.map((r) => (
                <tr key={r.id} className="border-t border-admin-ink/10">
                  <td className="px-3 py-2">{r.name}<div className="text-xs text-admin-ink/60">{r.email}</div></td>
                  <td className="px-3 py-2 whitespace-nowrap">{money(r.donation.amount)} {r.donation.method === "card" ? (r.donation.demo ? "card (test)" : r.donation.wallet === "apple_pay" ? "Apple Pay" : "card") : "Zelle (check)"}</td>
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
        <>
          <div className="mb-4 overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
            <table className="w-full text-sm">
              <thead className="bg-admin-bg text-left text-xs text-admin-ink/60">
                <tr><th className="px-3 py-2">Color</th>{sizesUsed.map((z) => <th key={z} className="px-3 py-2">{z}</th>)}<th className="px-3 py-2">Total</th></tr>
              </thead>
              <tbody>
                {colorsUsed.map((c) => {
                  const r = rows.filter((x) => x.color === c);
                  return (
                    <tr key={c} className="border-t border-admin-ink/10">
                      <td className="px-3 py-2 font-semibold">{c}</td>
                      {sizesUsed.map((z) => <td key={z} className="px-3 py-2">{r.filter((x) => x.size === z).length || ""}</td>)}
                      <td className="px-3 py-2 font-bold">{r.length}</td>
                    </tr>
                  );
                })}
                <tr className="border-t border-admin-ink/10 bg-admin-bg/50">
                  <td className="px-3 py-2 text-admin-ink/60" colSpan={sizesUsed.length + 2}>
                    Designs: {Object.entries(DESIGNS).map(([k, n]) => `${n} ${rows.filter((r) => r.design === k).length}`).join(" · ")}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto rounded-xl border border-admin-ink/10 bg-white">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="bg-admin-bg text-left text-xs text-admin-ink/60">
                <tr>
                  <th className="px-3 py-2">Crewneck text</th><th className="px-3 py-2">Name / email</th><th className="px-3 py-2">Design</th>
                  <th className="px-3 py-2">Color (backup)</th><th className="px-3 py-2">Size</th><th className="px-3 py-2">Donation</th><th className="px-3 py-2">Signed up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-admin-ink/10 align-top">
                    <td className="px-3 py-2 font-extrabold">{r.role}</td>
                    <td className="px-3 py-2">{r.name}<div className="text-xs text-admin-ink/60">{r.email}</div></td>
                    <td className="px-3 py-2">{designName(r.design)}</td>
                    <td className="px-3 py-2">{r.color}<div className="text-xs text-admin-ink/60">{r.backupColor}</div></td>
                    <td className="px-3 py-2">{r.size}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {r.donation.method === "none" ? "—" : `${money(r.donation.amount)} ${r.donation.method === "card" ? (r.donation.demo ? "card (test)" : r.donation.wallet === "apple_pay" ? "Apple Pay" : "card") : "Zelle (check)"}`}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmt(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </AdminShell>
  );
}
