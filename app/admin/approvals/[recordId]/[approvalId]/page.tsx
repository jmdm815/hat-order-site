import { notFound } from "next/navigation";
import { isAdminAuthed } from "@/lib/admin-auth";
import AdminLoginScreen from "@/components/AdminLoginScreen";
import PrintButton from "@/components/PrintButton";
import { APPROVAL_CHECKS, APPROVAL_METHOD_LABEL, getQuote } from "@/lib/quotes-store";
import { mockupSrc } from "@/lib/mockup-src";

export const metadata = { title: "Mock-up sign-off record · JM Digital Media" };
export const dynamic = "force-dynamic";

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
    timeZone: "America/Chicago", timeZoneName: "short",
  });

// Admin-only, printable: what the customer saw and exactly how they signed off.
export default async function ApprovalRecordPage({ params }: { params: Promise<{ recordId: string; approvalId: string }> }) {
  if (!(await isAdminAuthed())) return <AdminLoginScreen />;
  const { recordId, approvalId } = await params;
  const record = await getQuote(recordId);
  const a = record?.approvals?.find((x) => x.id === approvalId);
  if (!record || !a) notFound();
  const ref = record.order ? `Order #${record.order.number}` : record.quoteNumber ?? record.invoiceNumber ?? "";
  const r = a.response;

  return (
    <main className="max-w-3xl mx-auto px-6 py-8 text-[#172038] bg-white print:p-0">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-[#5b6478]">JM Digital Media · Mock-up sign-off record</p>
          <h1 className="text-2xl font-bold mt-1">{ref}</h1>
          <p className="text-[15px] text-[#3a4357]">
            {[record.computed.customerCompany, record.computed.customerName, record.computed.customerEmail].filter(Boolean).join(" · ")}
          </p>
        </div>
        <PrintButton />
      </div>

      <section className="mt-6 rounded-xl border border-black/15 p-4">
        <h2 className="font-bold text-lg">
          {a.status === "approved" ? "Approved" : a.status === "changes" ? "Changes requested" : a.status === "cancelled" ? "Link cancelled" : "Waiting on customer"}
        </h2>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px]">
          {a.manual ? (
            <>
              <dt className="font-semibold">Recorded by</dt>
              <dd>The shop, by hand (no approval link)</dd>
              <dt className="font-semibold">How they approved</dt>
              <dd>{APPROVAL_METHOD_LABEL[a.manual.method]}</dd>
            </>
          ) : (
            <>
              <dt className="font-semibold">Link sent</dt>
              <dd>{fmt(a.createdAt)}</dd>
            </>
          )}
          {r && (
            <>
              <dt className="font-semibold">{a.manual ? "Recorded" : "Answered"}</dt>
              <dd>{fmt(r.at)}</dd>
              <dt className="font-semibold">{a.manual ? "Approved by" : "Name typed"}</dt>
              <dd>{r.name}</dd>
              {r.initials && (
                <>
                  <dt className="font-semibold">Initials typed</dt>
                  <dd className="font-bold tracking-widest">{r.initials}</dd>
                </>
              )}
              {r.note && (
                <>
                  <dt className="font-semibold">{a.manual ? "Note" : "Changes asked"}</dt>
                  <dd>{r.note}</dd>
                </>
              )}
              {!a.manual && (
                <>
                  <dt className="font-semibold">IP address</dt>
                  <dd>{r.ip ?? "—"}</dd>
                  <dt className="font-semibold">Device</dt>
                  <dd className="break-all text-[13px]">{r.userAgent ?? "—"}</dd>
                </>
              )}
            </>
          )}
        </dl>
      </section>

      {a.status === "approved" && r?.checks && (
        <section className="mt-4 rounded-xl border border-black/15 p-4">
          <h2 className="font-bold text-lg">The customer confirmed each of these</h2>
          <ul className="mt-2 space-y-1.5 text-[15px]">
            {APPROVAL_CHECKS.filter((c) => r.checks!.includes(c.id)).map((c) => (
              <li key={c.id} className="flex gap-2">
                <span aria-hidden>☑</span>
                <span>{c.text}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-[#5b6478]">They also confirmed a final “Last check” screen before the approval was saved.</p>
        </section>
      )}

      {a.message && (
        <section className="mt-4 rounded-xl border border-black/15 p-4">
          <h2 className="font-bold text-lg">Note sent with the link</h2>
          <p className="mt-1 whitespace-pre-line text-[15px]">{a.message}</p>
        </section>
      )}

      <section className="mt-4">
        <h2 className="font-bold text-lg">{a.manual ? "Mock-ups on file when this was recorded" : "Mock-ups the customer reviewed"}</h2>
        {a.mockups.length === 0 && <p className="mt-1 text-[15px] text-[#5b6478]">None attached.</p>}
        <div className="mt-2 grid grid-cols-2 gap-3">
          {a.mockups.map((m, i) => (
            <figure key={m.id} className="rounded-xl border border-black/15 p-2 break-inside-avoid">
              {/* eslint-disable-next-line @next/next/no-img-element -- private mock-up served through the proxy */}
              <img src={mockupSrc(m.blobUrl)} alt={m.label || `Mock-up ${i + 1}`} className="w-full h-auto" />
              <figcaption className="mt-1 text-[13px] text-[#3a4357]">{m.label || `Mock-up ${i + 1}`}</figcaption>
            </figure>
          ))}
        </div>
      </section>
    </main>
  );
}
