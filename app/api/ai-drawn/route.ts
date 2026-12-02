import { NextRequest, NextResponse } from "next/server";
import { verifyDrawLink } from "@/lib/draw-link";
import { drawGarment } from "@/lib/ai-draw-garment";
import { garmentPhoto, loadProduct, pickColor } from "@/lib/auto-mockup";

// Serves an "AI drawn" flat of a catalog blank for a signed, 15-minute link
// made by the JM Admin connector's draw_garment tool (lib/draw-link.ts).
// Drawings are cached, so opening the same link again is free.

export const runtime = "nodejs";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const a = verifyDrawLink(req.nextUrl.searchParams);
  if (!a) return NextResponse.json({ error: "This drawing link has expired or isn't valid." }, { status: 403 });
  try {
    const product = await loadProduct(a.style, a.source);
    if (!product) return NextResponse.json({ error: `Style ${a.style} not found at SanMar or S&S.` }, { status: 404 });
    const color = pickColor(product, a.color);
    if (!color) return NextResponse.json({ error: `No color "${a.color}" for ${a.style}.`, colors: product.colors.map((c) => c.colorName) }, { status: 404 });
    // No back photo at the supplier: draw the back from the front photo.
    let fromFront = false;
    const photo = await garmentPhoto(color, a.view === "back" ? "back" : "front").catch(async (e) => {
      if (a.view !== "back") throw e;
      fromFront = true;
      return garmentPhoto(color, "front");
    });
    const notes = [
      fromFront ? "Image 1 shows the FRONT of the garment because no back photo exists. Draw the BACK of this same garment: same outline, sleeves, cuffs and hem band, the back of the hood or collar, and no front pocket, drawstrings, placket, buttons or zipper." : "",
      a.notes,
    ].filter(Boolean).join(" ");
    const r = await drawGarment(
      { photo: photo.buf, garment: `${product.brandName} ${product.productName} in ${color.colorName}`, view: a.view, notes: notes || undefined, quality: a.quality },
      { skipCache: a.redraw },
    );
    return new NextResponse(new Uint8Array(r.png), {
      headers: { "Content-Type": "image/png", "X-AI-Cached": r.cached ? "1" : "0", "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    const status = (err as { status?: number })?.status ?? 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "AI drawing failed" }, { status });
  }
}
