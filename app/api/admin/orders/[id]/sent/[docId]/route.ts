import { NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { isTrustedBlobUrl } from "@/lib/item-photo";
import { getQuote } from "@/lib/quotes-store";

export const runtime = "nodejs";

// Admin-only: the saved copy of a PDF exactly as it was emailed.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; docId: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id, docId } = await params;
  const record = await getQuote(id);
  const entry = record?.order?.sent?.find((d) => d.id === docId);
  if (!record || !entry?.blobUrl || !isTrustedBlobUrl(entry.blobUrl)) {
    return NextResponse.json({ error: "No saved copy" }, { status: 404 });
  }
  const res = await fetch(entry.blobUrl, {
    headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
    cache: "no-store",
  });
  if (!res.ok) return NextResponse.json({ error: "No saved copy" }, { status: 404 });
  const label = entry.doc === "invoice" ? record.invoiceNumber : record.quoteNumber;
  return new NextResponse(new Uint8Array(await res.arrayBuffer()), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${label ?? entry.doc}-sent-${entry.sentAt.slice(0, 10)}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
