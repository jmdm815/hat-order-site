import { NextRequest, NextResponse } from "next/server";
import { currentSession, randomId } from "@/lib/remote/auth";
import { getDevices, getHelper, helperOnline, savePending } from "@/lib/remote/data";

// A signed-in phone asks the Mac to start sharing. The Mac picks this up on
// its waiting check-in and replies through /api/helper/answer.
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const cred = await currentSession();
  const devices = await getDevices();
  const me = cred ? devices.find((d) => d.id === cred) : undefined;
  if (!me) return NextResponse.json({ error: "Sign in again." }, { status: 401 });
  if (!helperOnline(await getHelper())) return NextResponse.json({ error: "Your Mac isn't online. Make sure it's awake and JM Remote is running." }, { status: 409 });
  const { offer } = (await req.json().catch(() => ({}))) as { offer?: RTCSessionDescriptionInit };
  if (!offer || offer.type !== "offer" || typeof offer.sdp !== "string" || offer.sdp.length > 100_000) return NextResponse.json({ error: "Bad request." }, { status: 400 });
  const sid = randomId();
  await savePending({ sid, offer: { type: "offer", sdp: offer.sdp }, device: me.name, created: Date.now() });
  return NextResponse.json({ sid });
}
