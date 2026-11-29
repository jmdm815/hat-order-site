import { NextRequest, NextResponse } from "next/server";
import { currentSession } from "@/lib/remote/auth";
import { clearAnswer, getAnswer } from "@/lib/remote/data";

// The phone polls this for the Mac's reply.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await currentSession(false))) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  const sid = req.nextUrl.searchParams.get("sid") ?? "";
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(sid)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const a = await getAnswer(sid);
  if (!a) return NextResponse.json({ waiting: true }, { headers: { "Cache-Control": "no-store" } });
  await clearAnswer(sid);
  return NextResponse.json(a, { headers: { "Cache-Control": "no-store" } });
}
