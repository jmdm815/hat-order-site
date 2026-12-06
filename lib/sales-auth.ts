import { createHash, createHmac, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";

// ---------------------------------------------------------------------------
// Sales team auth — DEMO ONLY
// ---------------------------------------------------------------------------
// One sample rep account so the sales screens can be tried out. It only ever
// sees the sample quotes in lib/sales-demo-data.ts: no real customers, no
// real garment costs, nothing written to the admin. Replace DEMO_USERS with
// real per-rep accounts (hashed passwords, stored server-side) before any
// real data is shown here.
// ---------------------------------------------------------------------------

const DEMO_USERS: Record<string, { password: string; name: string; repId: string }> = {
  test: { password: "1234", name: "Test Rep", repId: "REP-TEST" },
};

const COOKIE_NAME = "jm-sales-auth";
const SESSION_MS = 12 * 60 * 60 * 1000;

export type SalesUser = { userId: string; name: string; repId: string };

function signingKey(): string | null {
  const base =
    process.env.SALES_SESSION_SECRET || process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD;
  return base ? `sales:${base}` : null;
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function sign(payload: string, key: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function salesLoginAvailable(): boolean {
  return signingKey() !== null;
}

export function checkSalesLogin(userId: string, password: string): SalesUser | null {
  const id = userId.trim().toLowerCase();
  const user = DEMO_USERS[id];
  if (!user || !safeEqual(password, user.password)) return null;
  return { userId: id, name: user.name, repId: user.repId };
}

export async function setSalesCookie(user: SalesUser): Promise<void> {
  const key = signingKey();
  if (!key) throw new Error("No session secret configured");
  const payload = `${Date.now() + SESSION_MS}.${user.userId}`;
  const store = await cookies();
  store.set(COOKIE_NAME, `${payload}.${sign(payload, key)}`, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: SESSION_MS / 1000,
    path: "/",
  });
}

export async function clearSalesCookie(): Promise<void> {
  (await cookies()).delete(COOKIE_NAME);
}

export async function getSalesUser(): Promise<SalesUser | null> {
  const key = signingKey();
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  if (!key || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [exp, userId, sig] = parts;
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return null;
  if (!safeEqual(sig, sign(`${exp}.${userId}`, key))) return null;
  const user = DEMO_USERS[userId];
  return user ? { userId, name: user.name, repId: user.repId } : null;
}
