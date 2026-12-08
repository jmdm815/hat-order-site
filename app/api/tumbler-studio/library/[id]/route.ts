import { NextRequest, NextResponse } from "next/server";
import { deleteFromLibrary, libraryImage, LIBRARY_MAX } from "@/lib/tumbler-library";
import { corsHeaders, preflight, requireAccount, studioError } from "@/lib/tumbler-studio";

export const runtime = "nodejs";
export const OPTIONS = preflight;

// GET -> the saved mockup (JPEG). Only the account that saved it can read it.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    const jpg = await libraryImage(who.account.id, (await params).id);
    if (!jpg) return NextResponse.json({ error: "That mockup isn't in your library any more." }, { status: 404, headers });
    return new NextResponse(new Uint8Array(jpg), { headers: { ...headers, "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" } });
  } catch (err) {
    return studioError(err, headers);
  }
}

// DELETE -> { items, max }
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const headers = corsHeaders(req);
  const who = requireAccount(req, headers);
  if ("reply" in who) return who.reply;
  try {
    return NextResponse.json({ items: await deleteFromLibrary(who.account.id, (await params).id), max: LIBRARY_MAX }, { headers });
  } catch (err) {
    return studioError(err, headers);
  }
}
