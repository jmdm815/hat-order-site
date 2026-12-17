import { isAdminAuthed } from "@/lib/admin-auth";
import { listSignups } from "@/lib/david-store";
import { fontLabel } from "@/lib/david";

export const dynamic = "force-dynamic";

// CSV of every /david sign-up (admin only). Used to lay out the engraving files.
export async function GET() {
  if (!(await isAdminAuthed())) return new Response("Not signed in", { status: 401 });
  const rows = await listSignups();
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; // keep spreadsheet formulas from running
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const head = ["Type", "Name on back", "Font", "Name", "Email", "Donation method", "Donation amount", "Square payment", "Signed up"];
  const body = rows.map((r) =>
    [r.kind === "donation" ? "Donation only" : "Tumbler", r.engrave, r.kind === "donation" ? "" : fontLabel(r.font ?? "script"), r.name, r.email, r.donation.method, r.donation.amount || "", r.donation.squarePaymentId ?? "", r.createdAt].map(cell).join(","),
  );
  return new Response([head.map(cell).join(","), ...body].join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="david-tumblers.csv"',
    },
  });
}
