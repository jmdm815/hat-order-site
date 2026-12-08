import { NextRequest, NextResponse } from "next/server";
import { accountView, checkPassword, corsHeaders, loginLimited, preflight, requireAccount, studioConfigured, trialOver, trialOverMessage } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const OPTIONS = preflight;

// GET (with token) -> { account } — lets the app check a saved sign-in.
export async function GET(req: NextRequest) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  return NextResponse.json({ ok: true, account: await accountView(who.account) }, { headers });
}

// POST { password } -> { token, expiresAt, account }. The password alone picks the account.
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  if (!studioConfigured()) {
    return NextResponse.json({ error: "The studio hasn't been set up yet." }, { status: 503, headers });
  }
  if (loginLimited(req)) {
    return NextResponse.json({ error: "Too many attempts. Please wait 15 minutes and try again." }, { status: 429, headers });
  }
  const body = (await req.json().catch(() => ({}))) as { password?: unknown };
  const session = typeof body.password === "string" ? checkPassword(body.password) : null;
  if (!session) return NextResponse.json({ error: "That password isn't right." }, { status: 401, headers });
  if (trialOver(session.account)) return NextResponse.json({ error: trialOverMessage, trialOver: true }, { status: 403, headers });
  return NextResponse.json({ token: session.token, expiresAt: session.expiresAt, account: await accountView(session.account) }, { headers });
}
