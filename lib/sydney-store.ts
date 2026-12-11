import { createHash } from "node:crypto";
import { del, list, put } from "@vercel/blob";
import type { SydneySignup } from "./sydney";

// Storage for /sydney sign-ups (Vercel Blob, private). Falls back to memory
// when BLOB_READ_WRITE_TOKEN isn't set (local dev).
//
// Uniqueness: one sign-up per email and one MOM / one DAD. Each is claimed by
// creating a small "claim" blob with allowOverwrite: false, so two people
// pressing submit at the same moment can't both get it.

const PREFIX = "sydney/";
const persistent = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const mem = new Map<string, string>();

const emailKey = (email: string) =>
  `${PREFIX}claims/email-${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32)}.json`;
const roleKey = (key: string) => `${PREFIX}claims/role-${key}.json`;
const signupKey = (id: string) => `${PREFIX}signups/${id}.json`;

async function readJson<T>(pathname: string): Promise<T | null> {
  if (!persistent()) {
    const v = mem.get(pathname);
    return v ? (JSON.parse(v) as T) : null;
  }
  const { blobs } = await list({ prefix: pathname, limit: 1 });
  const hit = blobs.find((b) => b.pathname === pathname);
  if (!hit) return null;
  const res = await fetch(hit.url, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` },
  });
  return res.ok ? ((await res.json()) as T) : null;
}

/** Create a blob only if it doesn't exist yet. Returns false when it was already there. */
async function claim(pathname: string, value: unknown): Promise<boolean> {
  const body = JSON.stringify(value);
  if (!persistent()) {
    if (mem.has(pathname)) return false;
    mem.set(pathname, body);
    return true;
  }
  try {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: "application/json",
    });
    return true;
  } catch (err) {
    if (await readJson(pathname)) return false; // already claimed
    throw err;
  }
}

async function release(pathname: string): Promise<void> {
  if (!persistent()) {
    mem.delete(pathname);
    return;
  }
  try {
    await del(pathname);
  } catch (err) {
    console.error("sydney-store: release failed", pathname, err);
  }
}

export const claimEmail = (email: string, id: string) => claim(emailKey(email), { id });
export const releaseEmail = (email: string) => release(emailKey(email));
export const claimRole = (key: string, id: string) => claim(roleKey(key), { id });
export const releaseRole = (key: string) => release(roleKey(key));

export async function takenRoles(): Promise<string[]> {
  const out: string[] = [];
  for (const k of ["mom", "dad"]) if (await readJson(roleKey(k))) out.push(k);
  return out;
}

export async function saveSignup(s: SydneySignup): Promise<void> {
  const body = JSON.stringify(s);
  if (!persistent()) {
    mem.set(signupKey(s.id), body);
    return;
  }
  await put(signupKey(s.id), body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}

export async function listSignups(): Promise<SydneySignup[]> {
  const out: SydneySignup[] = [];
  if (!persistent()) {
    for (const [k, v] of mem) if (k.startsWith(`${PREFIX}signups/`)) out.push(JSON.parse(v));
  } else {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: `${PREFIX}signups/`, cursor, limit: 1000 });
      for (const b of page.blobs) {
        const rec = await readJson<SydneySignup>(b.pathname);
        if (rec) out.push(rec);
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
