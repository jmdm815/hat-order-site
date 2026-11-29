import { randomInt } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { helperAuthed, sha256 } from "@/lib/remote/auth";
import { clearPairing, savePairing } from "@/lib/remote/data";

// "Pair a new phone" on the Mac: makes a one-time 6-digit code, good for 10
// minutes and 5 tries, that the Mac shows on its own screen.
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expires = Date.now() + 10 * 60_000;
  await savePairing({ hash: sha256(code), expires, attempts: 0 });
  return NextResponse.json({ code, expires });
}

export async function DELETE(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  await clearPairing();
  return NextResponse.json({ ok: true });
}
