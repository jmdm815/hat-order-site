import { NextRequest, NextResponse } from "next/server";
import { corsHeaders, preflight, redrawCup, requireAccount, spendOne, studioError } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const maxDuration = 300;
export const OPTIONS = preflight;

// POST { photo } -> { jpg (base64), rendersLeft }.
// Redraws a rough cup photo as a clean product graphic. One paid image per call.
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    const body = (await req.json()) as { photo?: unknown };
    if (typeof body.photo !== "string" || body.photo.length < 100) {
      return NextResponse.json({ error: "Add a cup photo first." }, { status: 400, headers });
    }
    const rendersLeft = await spendOne(who.account);
    const out = await redrawCup(body.photo);
    return NextResponse.json({ jpg: out.png.toString("base64"), rendersLeft }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
