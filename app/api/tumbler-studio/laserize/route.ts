import { NextRequest, NextResponse } from "next/server";
import { corsHeaders, laserize, preflight, requireAccount, spendOne, studioError } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const maxDuration = 300;
export const OPTIONS = preflight;

// POST { image, notes? } -> { png (base64, black on transparent), rendersLeft }.
// Redraws a photo or complex image as clean black laser artwork. One paid image per call.
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    const body = (await req.json()) as { image?: unknown; notes?: unknown };
    if (typeof body.image !== "string" || body.image.length < 100) {
      return NextResponse.json({ error: "Add an image first." }, { status: 400, headers });
    }
    const rendersLeft = await spendOne(who.account);
    const out = await laserize(body.image, typeof body.notes === "string" ? body.notes : undefined);
    return NextResponse.json({ png: out.png.toString("base64"), rendersLeft }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
