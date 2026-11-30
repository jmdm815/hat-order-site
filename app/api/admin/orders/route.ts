import { NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { approvalState, displayStage, getOrders } from "@/lib/quotes-store";
import { isPersistent } from "@/lib/pricing-store";

// Admin-only: the Orders list. Orders are saved through the regular
// quotes API (POST /api/admin/quotes with kind "order"); this just lists them.
export async function GET() {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const orders = (await getOrders()).map((r) => {
    const total = r.computed.grandTotal;
    const paid = r.amountPaid ?? 0;
    return {
      id: r.id,
      number: r.order!.number,
      stage: displayStage(r),
      customerName: r.computed.customerName || "",
      customerCompany: r.computed.customerCompany || "",
      customerEmail: r.computed.customerEmail || "",
      total,
      paid,
      balance: Math.max(0, Math.round((total - paid) * 100) / 100),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      approval: approvalState(r),
    };
  });
  return NextResponse.json({ orders, persistent: isPersistent() });
}
