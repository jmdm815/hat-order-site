import { NextRequest, NextResponse } from "next/server";
import { LIBRARY_MAX, listLibrary, saveToLibrary } from "@/lib/tumbler-library";
import { corsHeaders, preflight, requireAccount, studioError } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const OPTIONS = preflight;

// GET -> { items, max } — this account's saved mockups (newest first, with thumbnails).
export async function GET(req: NextRequest) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    return NextResponse.json({ items: await listLibrary(who.account.id), max: LIBRARY_MAX }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}

// POST { image, name, kind } -> { items, max }. Free: saving never uses an AI cup.
export async function POST(req: NextRequest) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    const body = (await req.json()) as { image?: unknown; name?: unknown; kind?: unknown };
    if (typeof body.image !== "string" || body.image.length < 100) {
      return NextResponse.json({ error: "There's nothing to save yet." }, { status: 400, headers });
    }
    const items = await saveToLibrary(who.account.id, body.image, typeof body.name === "string" ? body.name : "", body.kind === "realistic" ? "realistic" : "preview");
    return NextResponse.json({ items, max: LIBRARY_MAX }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
