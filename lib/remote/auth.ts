import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

// ---------------------------------------------------------------------------
// Who may use JM Remote
//
// - The Mac helper proves itself with REMOTE_HELPER_TOKEN (a long random secret in
//   its config file and in this project's environment).
// - A phone is allowed only after it is PAIRED: the Mac helper shows a
//   one-time 6-digit code on the Mac's screen (so pairing needs someone at the
//   Mac), the phone enters it and creates a passkey (Face ID / Touch ID).
// - Signing in = that passkey. The session cookie is signed, httpOnly, and
//   expires after 30 minutes without use or 8 hours at most.
// ---------------------------------------------------------------------------

const SESSION_COOKIE = "jm-remote-session";
const CHALLENGE_COOKIE = "jm-remote-challenge";
const IDLE_MS = 30 * 60 * 1000;
const MAX_MS = 8 * 60 * 60 * 1000;

function secret(): string {
  const s = process.env.REMOTE_SESSION_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.VERCEL) throw new Error("REMOTE_SESSION_SECRET is not set");
  return "local-dev-only-session-secret-change-me-0000";
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

function encode(obj: object): string {
  const p = Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${p}.${sign(p)}`;
}
function decode<T>(token: string | undefined): T | null {
  if (!token) return null;
  const [p, s] = token.split(".");
  if (!p || !s || !safeEqual(s, sign(p))) return null;
  try {
    return JSON.parse(Buffer.from(p, "base64url").toString()) as T;
  } catch {
    return null;
  }
}

const cookieBase = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict" as const, path: "/" };

// ---- phone session
type Session = { cred: string; started: number; seen: number };

export async function startSession(credId: string) {
  const now = Date.now();
  (await cookies()).set(SESSION_COOKIE, encode({ cred: credId, started: now, seen: now }), { ...cookieBase, maxAge: MAX_MS / 1000 });
}

/** The signed-in phone's credential id, refreshing the idle timer; null when signed out. */
export async function currentSession(touch = true): Promise<string | null> {
  const jar = await cookies();
  const s = decode<Session>(jar.get(SESSION_COOKIE)?.value);
  const now = Date.now();
  if (!s || now - s.started > MAX_MS || now - s.seen > IDLE_MS) return null;
  if (touch && now - s.seen > 60_000) {
    try {
      jar.set(SESSION_COOKIE, encode({ ...s, seen: now }), { ...cookieBase, maxAge: Math.max(60, (s.started + MAX_MS - now) / 1000) });
    } catch {
      /* read-only context */
    }
  }
  return s.cred;
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

// ---- WebAuthn challenge (5 minutes)
type Challenge = { c: string; kind: "pair" | "login"; exp: number };
export async function setChallenge(c: string, kind: Challenge["kind"]) {
  (await cookies()).set(CHALLENGE_COOKIE, encode({ c, kind, exp: Date.now() + 5 * 60_000 }), { ...cookieBase, maxAge: 300 });
}
export async function takeChallenge(kind: Challenge["kind"]): Promise<string | null> {
  const jar = await cookies();
  const ch = decode<Challenge>(jar.get(CHALLENGE_COOKIE)?.value);
  jar.delete(CHALLENGE_COOKIE);
  return ch && ch.kind === kind && ch.exp > Date.now() ? ch.c : null;
}

// ---- Mac helper
export function helperAuthed(req: NextRequest): boolean {
  const token = process.env.REMOTE_HELPER_TOKEN;
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  return Boolean(token && token.length >= 32 && got && safeEqual(got, token));
}

// ---- helpers
export const randomId = (bytes = 16) => randomBytes(bytes).toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const hits = new Map<string, number[]>();
/** True when `key` has been used `max` times in the last `windowMs`. */
export function rateLimited(key: string, max: number, windowMs = 10 * 60_000): boolean {
  const now = Date.now();
  const arr = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) return true;
  arr.push(now);
  hits.set(key, arr);
  if (hits.size > 5000) hits.clear();
  return false;
}
export const clientIp = (req: NextRequest) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";

/** WebAuthn relying party: this site's host. */
export function rp(req: NextRequest) {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "localhost";
  const proto = req.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return { rpID: host.split(":")[0], origin: `${proto}://${host}`, rpName: "JM Remote" };
}

/** STUN always; TURN when configured (helps when both sides are behind strict NAT). */
export function iceServers(): RTCIceServer[] {
  const list: RTCIceServer[] = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];
  const turn = process.env.REMOTE_TURN_URLS;
  if (turn) list.push({ urls: turn.split(",").map((s) => s.trim()), username: process.env.REMOTE_TURN_USERNAME, credential: process.env.REMOTE_TURN_CREDENTIAL });
  return list;
}
