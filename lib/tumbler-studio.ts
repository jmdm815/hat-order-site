import { createHash, createHmac, timingSafeEqual } from "crypto";
import sharp from "sharp";
import { traceWall } from "./tumbler-outline";
import { put, list } from "@vercel/blob";
import { NextRequest, NextResponse } from "next/server";
import { AiMockupError, API, apiError, key } from "@/lib/ai-mockup";
import { isPersistent } from "@/lib/pricing-store";

// ---------------------------------------------------------------------------
// Tumbler Mockup Studio (engraving only) — backend for the standalone app in
// standalone/tumbler-studio, which calls these routes cross-origin.
//
// Access: each customer account has its own password (see "accounts" below).
// A correct password returns a signed, expiring token the app sends as
// `Authorization: Bearer <token>`. There is NO fallback password: with no
// accounts configured, sign-in is disabled.
//
// Cost control: every AI call (realistic render, laser clean-up) counts
// against the account's daily allowance and TUMBLER_STUDIO_DAILY_LIMIT
// (default 150 per day across everyone).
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
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
export function preflight(req: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

// ---------------------------------------------------------------- accounts
// TUMBLER_STUDIO_ACCOUNTS (sensitive env var) is a JSON list, one entry per
// customer. The password alone identifies the account — no user name to type:
//   [{ "id": "og-design", "name": "OG Design Services", "password": "…",
//      "plan": "trial", "trialEnds": "2026-12-15" }]
// plan "trial": 5 AI images a day until the end of trialEnds (Central time). The app shows no plan or upgrade wording;
//               people only hear about the limit once they reach it.
// plan "paid":  50 AI cups a day ($10 a month, switched on by hand for now).
// plan "owner": JM Media's own sign-in, only held back by the overall cap.
// "dailyLimit" overrides the plan's number for one account.
export type Plan = "trial" | "paid" | "owner";
export type Account = { id: string; name: string; password: string; plan: Plan; trialEnds?: string; dailyLimit?: number };
export const PLAN_LIMIT: Record<Plan, number> = { trial: 5, paid: 50, owner: 100000 };
export const PAID_PRICE = "$10 a month";

function accounts(): Account[] {
  const raw = process.env.TUMBLER_STUDIO_ACCOUNTS;
  if (raw) {
    try {
      const list = JSON.parse(raw) as Account[];
      return list.filter((a) => a && a.id && a.name && typeof a.password === "string" && a.password.length > 0 && a.plan in PLAN_LIMIT);
    } catch {
      console.error("tumbler-studio: TUMBLER_STUDIO_ACCOUNTS isn't valid JSON");
      return [];
    }
  }
  // Older single-password setup.
  const p = process.env.TUMBLER_STUDIO_PASSWORD;
  return p ? [{ id: "main", name: "JM Media", password: p, plan: "owner" }] : [];
}
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
export const accountLimit = (a: Account) => (Number.isFinite(a.dailyLimit) && (a.dailyLimit as number) > 0 ? Math.floor(a.dailyLimit as number) : PLAN_LIMIT[a.plan]);
export const trialOver = (a: Account) => a.plan === "trial" && !!a.trialEnds && today() > a.trialEnds;
const TRIAL_OVER = "Your access to the studio has ended. To keep going, text JM Media at 281-344-1772 or email purchasing@buyjmmedia.com.";

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());
}
// Signed with the account's own password, so changing it signs that account out.
const keyFor = (a: Account) => `${process.env.TUMBLER_STUDIO_SECRET ?? ""}tumbler-session:${a.id}:${a.password}`;
const sign = (payload: string, k: string) => createHmac("sha256", k).update(payload).digest("base64url");

export function studioConfigured(): boolean {
  return accounts().length > 0;
}
export function checkPassword(candidate: string): { token: string; expiresAt: number; account: Account } | null {
  let found: Account | null = null;
  for (const a of accounts()) if (safeEqual(candidate, a.password) && !found) found = a; // no early exit
  if (!found) return null;
  const expiresAt = Date.now() + SESSION_MS;
  const payload = `${expiresAt}.${found.id}`;
  return { token: `${payload}.${sign(payload, keyFor(found))}`, expiresAt, account: found };
}
/** The signed-in account, or null. */
export function auth(req: NextRequest): Account | null {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const m = /^(\d+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!m || Number(m[1]) < Date.now()) return null;
  const a = accounts().find((x) => x.id === m[2]);
  if (!a) return null;
  return safeEqual(m[3], sign(`${m[1]}.${m[2]}`, keyFor(a))) ? a : null;
}
/** Signed in and allowed to use the studio; otherwise a ready-made reply. */
export function requireAccount(req: NextRequest, headers: Record<string, string>): { account: Account } | { reply: NextResponse } {
  const account = auth(req);
  if (!account) return { reply: NextResponse.json({ error: "Please sign in again." }, { status: 401, headers }) };
  if (trialOver(account)) return { reply: NextResponse.json({ error: TRIAL_OVER, trialOver: true }, { status: 403, headers }) };
  return { account };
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

// ---------------------------------------------------------------- daily allowance
// One AI image (realistic render or laser redraw) = one cup. Counted per
// account per day, with an overall cap across everyone as a safety net.
const USAGE_PATH = "tumbler-studio-usage-2.json"; // renamed 2026-12-08 to start every count over
type Usage = { day: string; total: number; by: Record<string, number> };
let memUsage: Usage = { day: "", total: 0, by: {} };
export const dailyLimit = () => {
  const n = Number(process.env.TUMBLER_STUDIO_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 150;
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
  return u.day === today() && u.by ? u : { day: today(), total: 0, by: {} };
}
const leftFor = (u: Usage, a: Account) => Math.max(0, Math.min(accountLimit(a) - (u.by[a.id] ?? 0), dailyLimit() - (u.total ?? 0)));
export async function usageLeft(a: Account): Promise<number> {
  return leftFor(await readUsage(), a);
}
/** Counts one AI image for this account; throws when today's allowance is used up. */
export async function spendOne(a: Account): Promise<number> {
  const u = await readUsage();
  if ((u.by[a.id] ?? 0) >= accountLimit(a)) {
    throw new AiMockupError(`You've reached today's limit of ${accountLimit(a)} AI images. Instant previews still work, and the limit resets tomorrow.`, 429);
  }
  if (u.total >= dailyLimit()) throw new AiMockupError("The studio's AI renders are used up for today. Instant previews still work; renders are back tomorrow.", 429);
  const next: Usage = { day: u.day, total: u.total + 1, by: { ...u.by, [a.id]: (u.by[a.id] ?? 0) + 1 } };
  memUsage = next;
  if (isPersistent()) {
    try {
      await put(USAGE_PATH, JSON.stringify(next), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
    } catch (err) {
      console.error("tumbler-studio: usage write failed", err);
    }
  }
  return leftFor(next, a);
}
/** What the app shows about the signed-in account (never the password). */
export async function accountView(a: Account) {
  return { name: a.name, plan: a.plan, trialEnds: a.plan === "trial" ? (a.trialEnds ?? null) : null, dailyLimit: accountLimit(a), rendersLeft: await usageLeft(a), paidLimit: PLAN_LIMIT.paid, paidPrice: PAID_PRICE };
}
export const trialOverMessage = TRIAL_OVER;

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
  /** Where engraving is allowed: inside the body, clear of grooves, rims and the curved edges. */
  safe: { x: number; y: number; w: number; h: number };
  /** The same area as four corners that follow the cup's own side edges (it leans and tapers with the cup). Absent when unusable. */
  outline?: { tl: Pt; tr: Pt; br: Pt; bl: Pt };
  tiltDeg: number;
  finish: "powder-coat" | "brushed-stainless" | "polished-stainless" | "frosted-glass" | "anodized" | "other";
  tone: "dark" | "light";
  colorName: string;
  note: string;
};

type Pt = { x: number; y: number };
const PT_SCHEMA = { type: "object", additionalProperties: false, required: ["x", "y"], properties: { x: { type: "number" }, y: { type: "number" } } };

const ANALYSIS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["found", "body", "safe", "outline", "tiltDeg", "finish", "tone", "colorName", "note"],
  properties: {
    found: { type: "boolean" },
    body: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "w", "h"],
      properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
    },
    safe: {
      type: "object",
      additionalProperties: false,
      required: ["x", "y", "w", "h"],
      properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
    },
    outline: { type: "object", additionalProperties: false, required: ["tl", "tr", "br", "bl"], properties: { tl: PT_SCHEMA, tr: PT_SCHEMA, br: PT_SCHEMA, bl: PT_SCHEMA } },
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
    "tapered base), as fractions of the image width/height with x,y at the top-left corner. " +
    "Return `safe`: the rectangle inside that wall where an engraving may go, same units. It must sit only on the smooth, plain, " +
    "single-color wall: stay completely clear of any grooves, ribs, rings, ridges, steps, textured or grip bands (often near the " +
    "bottom), the metal rim, the lid, the base, a handle and anything covering the cup such as fingers. Leave a margin of about " +
    "6% of the wall height above and below, and keep it to roughly the middle 72% of the cup's width at that height (on a tapered " +
    "cup use the narrower end), centered on the cup, because the sides curve away. " +
    "Return `outline`: that same engravable area as four corner points (tl, tr, br, bl; x,y as fractions of the image) that FOLLOW " +
    "THE CUP'S OWN SHAPE in the photo instead of a straight box: the left side of the outline runs parallel to the cup's visible left " +
    "edge and the right side parallel to its visible right edge, so the outline leans when the cup leans and narrows where the cup " +
    "tapers. At every height each side sits inside the cup, inset from the cup's visible edge by about 14% of the cup's width at " +
    "that height. The top and bottom follow the same limits as `safe` (clear of the rim, lid, base and any grooves or bands). " +
    "Every point of the outline must be on the cup's plain wall, never on the background. `tiltDeg`: how many degrees the " +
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
  // Keep the safe area inside the body; fall back to a centered inset if it came back unusable.
  const b = a.body;
  const sx = Math.max(b.x, clamp(a.safe?.x)), sy = Math.max(b.y, clamp(a.safe?.y));
  const ex = Math.min(b.x + b.w, clamp((a.safe?.x ?? 0) + (a.safe?.w ?? 0))), ey = Math.min(b.y + b.h, clamp((a.safe?.y ?? 0) + (a.safe?.h ?? 0)));
  a.safe = ex - sx > b.w * 0.25 && ey - sy > b.h * 0.2 ? { x: sx, y: sy, w: ex - sx, h: ey - sy } : { x: b.x + b.w * 0.14, y: b.y + b.h * 0.08, w: b.w * 0.72, h: b.h * 0.84 };
  a.outline = usableOutline(a.outline, b);
  // Measure the wall from the pixels themselves; that is far more exact than the vision pass's estimate. The estimate
  // is only kept for cups the measuring can't follow (patterned, or the same color as what's behind them).
  if (a.found) {
    try {
      const t = await traceWall(jpg, { x: b.x + b.w / 2, y: b.y + b.h / 2 }, a.safe);
      if (t) {
        const xs = [t.wall.tl.x, t.wall.tr.x, t.wall.br.x, t.wall.bl.x], ys = [t.wall.tl.y, t.wall.bl.y];
        a.outline = t.outline;
        a.tiltDeg = t.tiltDeg;
        a.body = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      }
    } catch {
      // keep the estimate
    }
  }
  return a;
}

/** Keep the four-corner outline only when it is a sensible convex shape on the cup; otherwise the plain rectangle is used. */
function usableOutline(o: TumblerAnalysis["outline"], b: TumblerAnalysis["body"]): TumblerAnalysis["outline"] {
  if (!o?.tl || !o.tr || !o.br || !o.bl) return undefined;
  const c = (p: Pt): Pt => ({ x: Math.min(1, Math.max(0, Number(p?.x) || 0)), y: Math.min(1, Math.max(0, Number(p?.y) || 0)) });
  const q = [c(o.tl), c(o.tr), c(o.br), c(o.bl)];
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = q[i], p1 = q[(i + 1) % 4], p2 = q[(i + 2) % 4];
    if ((p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x) <= 0) return undefined; // not convex / wrong order
    area += p0.x * p1.y - p1.x * p0.y;
  }
  area = Math.abs(area) / 2;
  const pad = 0.04;
  const near = q.every((p) => p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad);
  if (!near || area < b.w * b.h * 0.15) return undefined;
  return { tl: q[0], tr: q[1], br: q[2], bl: q[3] };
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

// ---------------------------------------------------------------- 4. clean graphic of the cup
/** Redraw a rough cup photo as a clean product graphic to put the engraving on. */
/** Returns a JPEG (field is named png for consistency with the other calls). */
export async function redrawCup(photo: string, notes?: string): Promise<{ png: Buffer; model: string }> {
  const src = await sharp(b64(photo)).rotate().flatten({ background: "#ffffff" }).resize(1024, 1536, { fit: "contain", background: "#ffffff" }).png().toBuffer();
  const prompt = [
    "Redraw the ONE main drink tumbler / cup / bottle in this photo as a clean product graphic for a mockup.",
    "Style: a clean, flat, vector-like product illustration: smooth even color, crisp edges, simple soft shading that shows it is round, a few clean highlights on metal parts. Not a photo, not a sketch, not a cartoon.",
    "Keep the product itself exactly the same: same shape and proportions, same body color, same lid, straw, handle, rim and base, same finish (matte coating stays matte, stainless steel stays steel).",
    "Show it standing perfectly upright, seen straight on from the front, centered, filling about 80% of the height.",
    "Background: plain flat white, edge to edge. No table, no box, no hands, no other cups, no props, no floor shadow beyond a very faint contact shadow.",
    "The cup must be blank: remove any logo, sticker, label, text or engraving. Do not add any text, logo, pattern or decoration.",
    notes ? `Extra instructions: ${notes.slice(0, 300)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const out = await imageEdit(prompt, [{ buf: src, name: "cup.png" }], "1024x1536", "Cup redraw");
  // JPEG keeps the reply (and later render requests) well under the request size limit.
  return { png: await sharp(out.png).flatten({ background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer(), model: out.model };
}
