import { del, get, put } from "@vercel/blob";

// ---------------------------------------------------------------------------
// Small JSON documents in a PRIVATE Vercel Blob store (remote/<key>.json).
// Reads skip the CDN cache so the connection handshake always sees the
// latest offer/answer. Without BLOB_READ_WRITE_TOKEN (local dev) everything
// lives in memory.
// ---------------------------------------------------------------------------

const memory = new Map<string, string>();
const persistent = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const path = (key: string) => `remote/${key}.json`;

export async function readJson<T>(key: string): Promise<T | null> {
  if (!persistent()) {
    const v = memory.get(key);
    return v ? (JSON.parse(v) as T) : null;
  }
  try {
    const res = await get(path(key), { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return null;
    return (await new Response(res.stream).json()) as T;
  } catch {
    return null;
  }
}

export async function writeJson(key: string, value: unknown): Promise<void> {
  const body = JSON.stringify(value);
  if (!persistent()) {
    memory.set(key, body);
    return;
  }
  await put(path(key), body, {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 60,
  });
}

export async function removeJson(key: string): Promise<void> {
  if (!persistent()) {
    memory.delete(key);
    return;
  }
  try {
    await del(path(key));
  } catch {
    /* already gone */
  }
}
