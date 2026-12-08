import { NextRequest, NextResponse } from "next/server";
import { analyzeTumbler, corsHeaders, isAuthed, preflight, studioError } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const maxDuration = 90;
export const OPTIONS = preflight;

// POST { photo } -> TumblerAnalysis (where the engravable wall is, finish, tone)
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  if (!isAuthed(req)) return NextResponse.json({ error: "Please sign in again." }, { status: 401, headers });
  try {
    const body = (await req.json()) as { photo?: unknown };
    if (typeof body.photo !== "string" || body.photo.length < 100) {
      return NextResponse.json({ error: "Add a tumbler photo first." }, { status: 400, headers });
    }
    return NextResponse.json(await analyzeTumbler(body.photo), { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
