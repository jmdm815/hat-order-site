import { NextRequest, NextResponse } from "next/server";
import { helperAuthed, iceServers } from "@/lib/remote/auth";
import { clearPending, getPending, saveHelper } from "@/lib/remote/data";

// The Mac helper keeps one of these open at a time (long poll, up to ~25 s).
// It doubles as the helper's "I'm online" check-in. When a signed-in phone
// asks to connect, the waiting call returns that phone's WebRTC offer.
export const runtime = "nodejs";
export const maxDuration = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { screen?: { w: number; h: number }; version?: string };
  const screen = body.screen && Number.isFinite(body.screen.w) && Number.isFinite(body.screen.h) ? { w: Math.round(body.screen.w), h: Math.round(body.screen.h) } : undefined;
  await saveHelper({ lastSeen: Date.now(), screen, version: typeof body.version === "string" ? body.version.slice(0, 20) : undefined });

  const until = Date.now() + 25_000;
  while (Date.now() < until) {
    const p = await getPending();
    if (p) {
      await clearPending();
      if (Date.now() - p.created < 60_000) {
        return NextResponse.json({ request: { sid: p.sid, offer: p.offer, device: p.device }, iceServers: iceServers() });
      }
    }
    if (req.signal.aborted) break;
    await sleep(1200);
  }
  return NextResponse.json({ request: null });
}
