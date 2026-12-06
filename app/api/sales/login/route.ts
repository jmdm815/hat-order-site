import { NextRequest, NextResponse } from "next/server";
import { checkSalesLogin, salesLoginAvailable, setSalesCookie } from "@/lib/sales-auth";

export async function POST(req: NextRequest) {
  if (!salesLoginAvailable()) {
    return NextResponse.json({ error: "Sales login isn't set up on this site yet." }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const user =
    typeof body.userId === "string" && typeof body.password === "string"
      ? checkSalesLogin(body.userId, body.password)
      : null;
  if (!user) return NextResponse.json({ error: "Wrong user ID or password" }, { status: 401 });
  await setSalesCookie(user);
  return NextResponse.json({ ok: true });
}
