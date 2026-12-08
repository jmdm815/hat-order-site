import { NextRequest, NextResponse } from "next/server";
import { corsHeaders, isAuthed, preflight, renderTumbler, spendOne, studioError, type RenderRequest } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const maxDuration = 300;
export const OPTIONS = preflight;

// POST RenderRequest -> { png (base64), rendersLeft }. One paid image per call.
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  if (!isAuthed(req)) return NextResponse.json({ error: "Please sign in again." }, { status: 401, headers });
  try {
    const body = (await req.json()) as Partial<RenderRequest>;
    for (const k of ["photo", "preview", "artwork"] as const) {
      if (typeof body[k] !== "string" || (body[k] as string).length < 100) {
        return NextResponse.json({ error: "Add a tumbler photo and your artwork first." }, { status: 400, headers });
      }
    }
    const rendersLeft = await spendOne();
    const out = await renderTumbler(body as RenderRequest);
    return NextResponse.json({ png: out.png.toString("base64"), rendersLeft }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
