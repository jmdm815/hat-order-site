import { createHash } from "node:crypto";
import { del, list, put } from "@vercel/blob";
import type { DavidSignup } from "./david";

// Storage for /david sign-ups (Vercel Blob, private). Falls back to memory
// when BLOB_READ_WRITE_TOKEN isn't set (local dev).
//
// Uniqueness: one sign-up per email, claimed by creating a small "claim" blob with allowOverwrite: false, so two people
// pressing submit at the same moment can't both get it.

const PREFIX = "david/";
const persistent = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const mem = new Map<string, string>();

const emailKey = (email: string) =>
  `${PREFIX}claims/email-${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32)}.json`;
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
    console.error("david-store: release failed", pathname, err);
  }
}

// Cup limit: each tumbler sign-up claims a numbered "slot" blob (1..limit) with allowOverwrite: false,
// so the limit holds even when people submit at the same moment. Sign-ups saved before the limit
// existed have no slot; they count first, and new ones take the slots after them.
const slotKey = (n: number) => `${PREFIX}slots/${n}.json`;

async function countPrefix(prefix: string): Promise<number> {
  if (!persistent()) return [...mem.keys()].filter((k) => k.startsWith(prefix)).length;
  let n = 0;
  let cursor: string | undefined;
  do {
    const page = await list({ prefix, cursor, limit: 1000 });
    n += page.blobs.length;
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return n;
}

async function legacyTumblers(): Promise<number> {
  return (await listSignups()).filter((s) => s.kind === "tumbler" && !s.slot).length;
}

/** Claims the next free cup. Returns its number, or 0 when all cups are taken. */
export async function claimTumbler(id: string, limit: number): Promise<number> {
  for (let n = (await legacyTumblers()) + 1; n <= limit; n++) {
    if (await claim(slotKey(n), { id })) return n;
  }
  return 0;
}
export const releaseTumbler = (n: number) => release(slotKey(n));

/** Cups still available. */
export async function tumblersLeft(limit: number): Promise<number> {
  const [legacy, slots] = await Promise.all([legacyTumblers(), countPrefix(`${PREFIX}slots/`)]);
  return Math.max(0, limit - legacy - slots);
}

export const claimEmail = (email: string, id: string) => claim(emailKey(email), { id });
export const releaseEmail = (email: string) => release(emailKey(email));

export async function saveSignup(s: DavidSignup): Promise<void> {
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

export async function listSignups(): Promise<DavidSignup[]> {
  const out: DavidSignup[] = [];
  if (!persistent()) {
    for (const [k, v] of mem) if (k.startsWith(`${PREFIX}signups/`)) out.push(JSON.parse(v));
  } else {
    let cursor: string | undefined;
    do {
      const page = await list({ prefix: `${PREFIX}signups/`, cursor, limit: 1000 });
      for (const b of page.blobs) {
        const rec = await readJson<DavidSignup>(b.pathname);
        if (rec) out.push(rec);
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
