import { createHmac, timingSafeEqual } from "crypto";

// Short-lived signed links to an "AI drawn" flat of a catalog blank, handed
// out by the JM Admin connector's draw_garment tool. Opening the link draws
// the garment (or serves the cached drawing) and returns the PNG. The link
// carries the style, colour, view and options plus an expiry, signed with a
// key derived from AGENT_API_KEY; nothing else is unlocked.

export const DRAW_LINK_TTL_MS = 15 * 60 * 1000;
export type DrawLinkArgs = { style: string; color: string; view: "front" | "back" | "left" | "right"; source: string; quality: "medium" | "high"; notes: string; redraw: boolean };

function key(): string | null {
  const k = process.env.AGENT_API_KEY;
  return k ? `draw-link:${k}` : null;
}

const payload = (a: DrawLinkArgs, exp: number) => JSON.stringify([a.style, a.color, a.view, a.source, a.quality, a.notes, a.redraw, exp]);

export function signDrawLink(origin: string, a: DrawLinkArgs): { url: string; expiresAt: string } | null {
  const k = key();
  if (!k) return null;
  const exp = Date.now() + DRAW_LINK_TTL_MS;
  const sig = createHmac("sha256", k).update(payload(a, exp)).digest("base64url");
  const q = new URLSearchParams({ style: a.style, color: a.color, view: a.view, source: a.source, quality: a.quality, notes: a.notes, redraw: a.redraw ? "1" : "0", exp: String(exp), sig });
  return { url: `${origin}/api/ai-drawn?${q}`, expiresAt: new Date(exp).toISOString() };
}

export function verifyDrawLink(sp: URLSearchParams): DrawLinkArgs | null {
  const k = key();
  if (!k) return null;
  const exp = Number(sp.get("exp"));
  if (!Number.isFinite(exp) || exp < Date.now() || exp > Date.now() + DRAW_LINK_TTL_MS + 60_000) return null;
  const a: DrawLinkArgs = {
    style: sp.get("style") ?? "",
    color: sp.get("color") ?? "",
    view: (["back", "left", "right"].includes(sp.get("view") ?? "") ? sp.get("view") : "front") as DrawLinkArgs["view"],
    source: sp.get("source") ?? "auto",
    quality: sp.get("quality") === "high" ? "high" : "medium",
    notes: sp.get("notes") ?? "",
    redraw: sp.get("redraw") === "1",
  };
  const want = createHmac("sha256", k).update(payload(a, exp)).digest();
  let got: Buffer;
  try {
    got = Buffer.from(sp.get("sig") ?? "", "base64url");
  } catch {
    return null;
  }
  return got.length === want.length && timingSafeEqual(got, want) ? a : null;
}
