import { NextRequest, NextResponse } from "next/server";
import { checkPassword, corsHeaders, isAuthed, loginLimited, preflight, studioConfigured, usageLeft } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const OPTIONS = preflight;

// GET (with token) -> { ok, rendersLeft } — lets the app check a saved sign-in.
export async function GET(req: NextRequest) {
  const headers = corsHeaders(req);
  if (!isAuthed(req)) return NextResponse.json({ error: "Please sign in again." }, { status: 401, headers });
  return NextResponse.json({ ok: true, rendersLeft: await usageLeft() }, { headers });
}

// POST { password } -> { token, expiresAt, rendersLeft }
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  if (!studioConfigured()) {
    return NextResponse.json({ error: "The studio password hasn't been set up yet." }, { status: 503, headers });
  }
  if (loginLimited(req)) {
    return NextResponse.json({ error: "Too many attempts. Please wait 15 minutes and try again." }, { status: 429, headers });
  }
  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  const session = typeof body.password === "string" ? checkPassword(body.password) : null;
  if (!session) return NextResponse.json({ error: "That password isn't right." }, { status: 401, headers });
  return NextResponse.json({ ...session, rendersLeft: await usageLeft() }, { headers });
}
