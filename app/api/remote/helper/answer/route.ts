import { NextRequest, NextResponse } from "next/server";
import { helperAuthed } from "@/lib/remote/auth";
import { saveAnswer } from "@/lib/remote/data";

// The Mac helper's reply to a phone's connection request.
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { sid?: string; answer?: RTCSessionDescriptionInit; error?: string };
  if (typeof b.sid !== "string" || !/^[A-Za-z0-9_-]{16,40}$/.test(b.sid)) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  if (b.answer && b.answer.type === "answer" && typeof b.answer.sdp === "string" && b.answer.sdp.length < 100_000) {
    await saveAnswer(b.sid, { answer: { type: "answer", sdp: b.answer.sdp }, created: Date.now() });
  } else {
    await saveAnswer(b.sid, { error: typeof b.error === "string" ? b.error.slice(0, 200) : "The Mac couldn't start sharing.", created: Date.now() });
  }
  return NextResponse.json({ ok: true });
}
