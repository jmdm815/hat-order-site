import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { ORDER_STAGES, OrderStage, convertRecordToOrder } from "@/lib/quotes-store";

// POST /api/admin/quotes/[id]/to-order  { stage?: "quote" | "order" | ... }
// Turns an existing quote or invoice into an order in place, so it shows in
// the Orders section. Idempotent: an order is returned unchanged.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { stage?: unknown } | null;
  const stage = body?.stage;
  if (stage !== undefined && (typeof stage !== "string" || !ORDER_STAGES.includes(stage as OrderStage))) {
    return NextResponse.json({ error: "Unknown stage" }, { status: 400 });
  }
  const { record, persisted, reason } = await convertRecordToOrder(id, stage as OrderStage | undefined);
  if (!record) {
    return reason === "deleted"
      ? NextResponse.json({ error: "That record is in Recently deleted. Restore it first." }, { status: 409 })
      : NextResponse.json({ error: "Quote or invoice not found" }, { status: reason === "not_found" ? 404 : 500 });
  }
  return NextResponse.json({ ok: true, record, persisted });
}
