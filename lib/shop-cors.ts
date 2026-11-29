import type { NextRequest } from "next/server";

// CORS and rate limiting for the business website (standalone/jm-site, its
// own origin) calling the shop endpoints on this app.

const FIXED_ORIGINS = ["https://buyjmmedia.com", "https://www.buyjmmedia.com", "https://jm-media-site.vercel.app", "http://localhost:3311"];

export function shopOriginAllowed(origin: string): boolean {
  if (!origin) return false;
  const extra = (process.env.INQUIRY_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (FIXED_ORIGINS.includes(origin) || extra.includes(origin)) return true;
  return /^https:\/\/jm-media-site-[a-z0-9-]+\.vercel\.app$/.test(origin);
}

export function shopCors(req: NextRequest, methods = "POST,OPTIONS"): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  if (!shopOriginAllowed(origin)) return { Vary: "Origin" };
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

const hits = new Map<string, number[]>();
/** True when this IP has made `max` requests in the last 10 minutes. */
export function shopRateLimited(req: NextRequest, max = 20): boolean {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < 600_000);
  if (arr.length >= max) return true;
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return false;
}
