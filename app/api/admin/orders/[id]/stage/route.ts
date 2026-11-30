import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { ORDER_STAGES, OrderStage, setOrderStage } from "@/lib/quotes-store";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { stage?: unknown } | null;
  const stage = body?.stage;
  if (typeof stage !== "string" || !ORDER_STAGES.includes(stage as OrderStage)) {
    return NextResponse.json({ error: "Unknown stage" }, { status: 400 });
  }
  const { record, persisted } = await setOrderStage(id, stage as OrderStage);
  if (!record) return NextResponse.json({ error: "Order not found" }, { status: 404 });
  if (!record.order) return NextResponse.json({ error: "That record isn't an order" }, { status: 400 });
  return NextResponse.json({ ok: true, record, persisted });
}
