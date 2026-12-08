import { createHash, createHmac, timingSafeEqual } from "crypto";
import sharp from "sharp";
import { put, list } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { AiMockupError, API, apiError, key } from "@/lib/ai-mockup";
import { isPersistent } from "@/lib/pricing-store";

// ---------------------------------------------------------------------------
// Tumbler Mockup Studio (engraving only) — backend for the standalone app in
// standalone/tumbler-studio, which calls these routes cross-origin.
//
// Access: one shared password (TUMBLER_STUDIO_PASSWORD) that Jhairson hands
// to authorized users. A correct password returns a signed, expiring token
// the app sends as `Authorization: Bearer <token>`. There is NO fallback
// password: if the env var isn't set, sign-in is disabled.
//
// Cost control: every AI call (realistic render, laser clean-up) counts
// against TUMBLER_STUDIO_DAILY_LIMIT (default 40 per day, all users).
// ---------------------------------------------------------------------------

const SESSION_MS = 12 * 60 * 60 * 1000;

// ---------------------------------------------------------------- CORS
function allowedOrigins(): string[] {
  return (process.env.TUMBLER_STUDIO_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .concat(["https://jm-tumbler-studio.vercel.app"]);
}
export function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  if (!origin || !allowedOrigins().includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
export function preflight(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

// ---------------------------------------------------------------- auth
function password(): string | null {
  const p = process.env.TUMBLER_STUDIO_PASSWORD;
  return p && p.length > 0 ? p : null;
}
function signingKey(): string | null {
  const explicit = process.env.TUMBLER_STUDIO_SECRET;
  if (explicit) return explicit;
  const p = password();
  return p ? `tumbler-session:${p}` : null; // changing the password signs everyone out
}
function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
const sign = (payload: string, k: string) => createHmac("sha256", k).update(payload).digest("base64url");

export function studioConfigured(): boolean {
  return password() !== null;
}
export function checkPassword(candidate: string): { token: string; expiresAt: number } | null {
  const p = password();
  const k = signingKey();
  if (!p || !k || !safeEqual(candidate, p)) return null;
  const expiresAt = Date.now() + SESSION_MS;
  return { token: `${expiresAt}.${sign(String(expiresAt), k)}`, expiresAt };
}
export function isAuthed(req: NextRequest): boolean {
  const k = signingKey();
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!k || !token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  return safeEqual(token.slice(dot + 1), sign(exp, k));
}

// Sign-in attempts: 10 per 15 minutes per address (per instance).
const tries = new Map<string, number[]>();
export function loginLimited(req: NextRequest): boolean {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const now = Date.now();
  const arr = (tries.get(ip) ?? []).filter((t) => now - t < 15 * 60_000);
  arr.push(now);
  tries.set(ip, arr);
  if (tries.size > 5000) tries.clear();
  return arr.length > 10;
}

// ---------------------------------------------------------------- daily cap
const USAGE_PATH = "tumbler-studio-usage.json";
type Usage = { day: string; count: number };
let memUsage: Usage = { day: "", count: 0 };
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
export const dailyLimit = () => {
  const n = Number(process.env.TUMBLER_STUDIO_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 40;
};

async function readUsage(): Promise<Usage> {
  let u = memUsage;
  if (isPersistent()) {
    try {
      const { blobs } = await list({ prefix: USAGE_PATH, limit: 1 });
      const match = blobs.find((b) => b.pathname === USAGE_PATH);
      if (match) {
        const res = await fetch(match.url, { cache: "no-store", headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } });
        if (res.ok) u = (await res.json()) as Usage;
      }
    } catch (err) {
      console.error("tumbler-studio: usage read failed", err);
    }
  }
  return u.day === today() ? u : { day: today(), count: 0 };
}
export async function usageLeft(): Promise<number> {
  return Math.max(0, dailyLimit() - (await readUsage()).count);
}
/** Counts one AI call; throws when today's allowance is used up. */
export async function spendOne(): Promise<number> {
  const u = await readUsage();
  if (u.count >= dailyLimit()) {
    throw new AiMockupError("Today's AI render allowance is used up. Instant previews still work; AI renders are back tomorrow.", 429);
  }
  const next = { day: u.day, count: u.count + 1 };
  memUsage = next;
  if (isPersistent()) {
    try {
      await put(USAGE_PATH, JSON.stringify(next), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    } catch (err) {
      console.error("tumbler-studio: usage write failed", err);
    }
  }
  return dailyLimit() - next.count;
}

// ---------------------------------------------------------------- helpers
const b64 = (s: string) => Buffer.from(s.replace(/^data:[^,]+,/, ""), "base64");
const MODELS = () => [
  ...new Set(
    [process.env.TUMBLER_STUDIO_MODEL, "gpt-image-2.6-sunburst", "gpt-image-2.5-sunburst", "gpt-image-2"].filter((m): m is string => !!m),
  ),
];

export function studioError(err: unknown, headers: Record<string, string>) {
  if (err instanceof AiMockupError) return NextResponse.json({ error: err.message }, { status: err.status, headers });
  console.error("tumbler-studio:", err);
  return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500, headers });
}

async function imageEdit(prompt: string, images: { buf: Buffer; name: string }[], size: string, what: string): Promise<{ png: Buffer; model: string }> {
  let lastErr: AiMockupError | null = null;
  for (const model of MODELS()) {
    for (const fidelity of [true, false]) {
      const form = new FormData();
      form.append("model", model);
      form.append("prompt", prompt);
      form.append("size", size);
      form.append("quality", "high");
      if (fidelity) form.append("input_fidelity", "high");
      form.append("output_format", "png");
      form.append("n", "1");
      for (const i of images) form.append("image[]", new Blob([new Uint8Array(i.buf)], { type: "image/png" }), i.name);
      const res = await fetch(`${API}/images/edits`, { method: "POST", headers: { Authorization: `Bearer ${key()}` }, body: form, signal: AbortSignal.timeout(280000) });
      if (res.ok) {
        const out = (await res.json()).data?.[0]?.b64_json;
        if (!out) throw new AiMockupError("OpenAI didn't return an image.", 502);
        return { png: Buffer.from(out, "base64"), model };
      }
      lastErr = await apiError(res, what);
      // input_fidelity isn't accepted by every model — retry once without it.
      if (!(fidelity && lastErr.status === 400 && /input_fidelity/i.test(lastErr.message))) break;
    }
    if (!lastErr || ![400, 403, 404].includes(lastErr.status) || /content|safety|moderation/i.test(lastErr.message)) break;
  }
  throw lastErr ?? new AiMockupError(`${what} failed.`, 502);
}

// ---------------------------------------------------------------- 1. analyze
export type TumblerAnalysis = {
  found: boolean;
  /** Printable body of the tumbler, as fractions of the photo (0–1). */
  body: { x: number; y: number; w: number; h: number };
  tiltDeg: number;
  finish: "powder-coat" | "brushed-stainless" | "polished-stainless" | "frosted-glass" | "anodized" | "other";
  tone: "dark" | "light";
  colorName: string;
  note: string;
};

const ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["found", "body", "tiltDeg", "finish", "tone", "colorName", "note"],
  properties: {
    found: { type: "boolean" },
    body: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "w", "h"],
      properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
    },
    tiltDeg: { type: "number" },
    finish: { type: "string", enum: ["powder-coat", "brushed-stainless", "polished-stainless", "frosted-glass", "anodized", "other"] },
    tone: { type: "string", enum: ["dark", "light"] },
    colorName: { type: "string" },
    note: { type: "string" },
  },
};

export async function analyzeTumbler(photo: string): Promise<TumblerAnalysis> {
  const jpg = await sharp(b64(photo)).rotate().resize(1280, 1280, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
  const prompt =
    "This is a photo of a drink tumbler / cup / bottle that will be laser engraved. Find the ONE main tumbler. " +
    "Return `body`: the bounding box of the smooth engravable wall of that tumbler (exclude the lid, straw, handle and the " +
    "tapered base), as fractions of the image width/height with x,y at the top-left corner. `tiltDeg`: how many degrees the " +
    "tumbler leans clockwise from vertical (0 if upright). `finish`: its surface. `tone`: whether the surface is dark or light. " +
    "`colorName`: a short plain color name. `note`: one short sentence about anything that could make a mockup hard " +
    "(strong glare, hand covering it, existing logo), or an empty string. If there is no tumbler, set found=false.";
  const res = await fetch(`${API}/responses`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_VISION_MODEL || "gpt-4.1",
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: prompt },
            { type: "input_image", image_url: `data:image/jpeg;base64,${jpg.toString("base64")}`, detail: "high" },
          ],
        },
      ],
      text: { format: { type: "json_schema", name: "tumbler_analysis", schema: ANALYSIS_SCHEMA, strict: true } },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw await apiError(res, "Tumbler analysis");
  const data = await res.json();
  const text: string | undefined =
    data.output_text ??
    data.output?.flatMap((o: { content?: { type: string; text?: string }[] }) => o.content ?? []).find((c: { type: string }) => c.type === "output_text")?.text;
  if (!text) throw new AiMockupError("The analysis returned nothing.", 502);
  const a = JSON.parse(text) as TumblerAnalysis;
  const clamp = (n: number) => Math.min(1, Math.max(0, Number(n) || 0));
  a.body = { x: clamp(a.body.x), y: clamp(a.body.y), w: clamp(a.body.w), h: clamp(a.body.h) };
  return a;
}

// ---------------------------------------------------------------- 2. realistic render
export type RenderRequest = {
  photo: string; // the customer's tumbler photo
  preview: string; // the same photo with the engraving already placed (from the app)
  artwork: string; // the engraving artwork alone, black on white
  finish?: string;
  look?: string; // how the engraving shows: e.g. "bare stainless steel showing through the coating"
  notes?: string;
};

export async function renderTumbler(r: RenderRequest): Promise<{ png: Buffer; model: string }> {
  const meta = await sharp(b64(r.photo)).rotate().metadata();
  const portrait = (meta.height ?? 1) >= (meta.width ?? 1) * 1.15;
  const landscape = (meta.width ?? 1) >= (meta.height ?? 1) * 1.15;
  const size = portrait ? "1024x1536" : landscape ? "1536x1024" : "1024x1024";
  const [w, h] = size.split("x").map(Number);
  const fit = (s: string) => sharp(b64(s)).rotate().resize(w, h, { fit: "contain", background: "#ffffff" }).png().toBuffer();
  const [photo, preview] = await Promise.all([fit(r.photo), fit(r.preview)]);
  const artwork = await sharp(b64(r.artwork)).flatten({ background: "#ffffff" }).resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).png().toBuffer();

  const prompt = [
    "Image 1 is a customer's photo of a blank drink tumbler. Image 2 is the same photo with a flat placement guide of a laser engraving drawn on it. Image 3 is the engraving artwork by itself (black = engraved area).",
    "Edit Image 1 so the tumbler is laser engraved with the artwork from Image 3, in exactly the position, size and rotation shown in Image 2.",
    `Engraving look: ${r.look || "the coating is removed so bare stainless steel shows through"}${r.finish ? `; tumbler surface: ${r.finish}` : ""}. It is a real laser engraving: one flat tone, slightly matte, very shallow, following the curve of the cup, picking up the photo's lighting, reflections and grain. No color, no ink, no sticker, no outline, no glow, no drop shadow.`,
    "The engraving must be an exact copy of Image 3: identical shapes and proportions, every letter spelled, capitalized and spaced exactly as in Image 3. Do not redraw, restyle, re-letter, add or remove anything. Do not add any other text, logo or decoration.",
    "Keep everything else in Image 1 exactly the same: the tumbler's shape and color, lid, straw, handle, hands, background, framing, lighting. Do not crop or zoom.",
    r.notes ? `Extra instructions: ${r.notes.slice(0, 400)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const out = await imageEdit(
    prompt,
    [
      { buf: photo, name: "tumbler.png" },
      { buf: preview, name: "placement.png" },
      { buf: artwork, name: "artwork.png" },
    ],
    size,
    "Realistic render",
  );
  // The photo was padded to the model's canvas; cut the padding back off.
  const mw = meta.width ?? w;
  const mh = meta.height ?? h;
  const k = Math.min(w / mw, h / mh);
  const rw = Math.min(w, Math.round(mw * k));
  const rh = Math.min(h, Math.round(mh * k));
  const om = await sharp(out.png).metadata();
  if (om.width === w && om.height === h && (rw < w || rh < h)) {
    out.png = await sharp(out.png).extract({ left: Math.floor((w - rw) / 2), top: Math.floor((h - rh) / 2), width: rw, height: rh }).png().toBuffer();
  }
  return out;
}

// ---------------------------------------------------------------- 3. laser clean-up
/** Redraw a photo / complex image as solid black-on-white laser artwork. */
export async function laserize(image: string, notes?: string): Promise<{ png: Buffer; model: string }> {
  const src = await sharp(b64(image)).rotate().flatten({ background: "#ffffff" }).resize(1024, 1024, { fit: "contain", background: "#ffffff" }).png().toBuffer();
  const prompt = [
    "Redraw this image as laser-engraving artwork: pure solid black shapes and clean outlines on a pure white background.",
    "Black is what the laser will engrave. Two tones only: no gray, no gradients, no shading, no halftone dots, no texture, no color.",
    "Keep the same subject, composition, proportions and every word of text exactly as in the original (same spelling and capitalization). Simplify fine detail into bold, clean, vector-friendly lines thick enough to engrave on a cup.",
    "Do not add a border, frame, background shape, watermark or any new element. Center it with a small white margin.",
    notes ? `Extra instructions: ${notes.slice(0, 300)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await imageEdit(prompt, [{ buf: src, name: "source.png" }], "1024x1024", "Laser clean-up");
  // Force true black / transparent so the app can place it straight away.
  const { data, info } = await sharp(out.png).flatten({ background: "#ffffff" }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const rgba = Buffer.alloc(info.width * info.height * 4);
  for (let i = 0; i < info.width * info.height; i++) {
    const v = data[i * info.channels];
    rgba[i * 4 + 3] = v < 110 ? 255 : v > 190 ? 0 : Math.round(((190 - v) / 80) * 255);
  }
  const png = await sharp(rgba, { raw: { width: info.width, height: info.height, channels: 4 } }).trim().png().toBuffer();
  return { png, model: out.model };
}
