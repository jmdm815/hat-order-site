import { randomUUID } from "crypto";
import sharp from "sharp";
import { put, list, del } from "@vercel/blob";
import { AiMockupError } from "@/lib/ai-mockup";
import { isPersistent } from "@/lib/pricing-store";

// ---------------------------------------------------------------------------
// Tumbler studio library: mockups an account chose to keep (and every
// realistic render, since those cost an AI cup). Stored privately per
// account: a small index with thumbnails plus one JPEG per item.
// ---------------------------------------------------------------------------

export type LibraryItem = { id: string; name: string; kind: "preview" | "realistic"; createdAt: string; thumb: string };
export const LIBRARY_MAX = 60;

const dir = (accountId: string) => `tumbler-library/${accountId}`;
const mem = new Map<string, Buffer>(); // local development only (no blob store)

async function read(path: string): Promise<Buffer | null> {
  if (!isPersistent()) return mem.get(path) ?? null;
  const { blobs } = await list({ prefix: path, limit: 1 });
  const hit = blobs.find((b) => b.pathname === path);
  if (!hit) return null;
  const res = await fetch(hit.url, { cache: "no-store", headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } });
  return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
}
async function write(path: string, data: Buffer, contentType: string): Promise<void> {
  if (!isPersistent()) {
    mem.set(path, data);
    return;
  }
  await put(path, data, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType });
}
async function remove(path: string): Promise<void> {
  if (!isPersistent()) {
    mem.delete(path);
    return;
  }
  const { blobs } = await list({ prefix: path, limit: 1 });
  const hit = blobs.find((b) => b.pathname === path);
  if (hit) await del(hit.url);
}

export async function listLibrary(accountId: string): Promise<LibraryItem[]> {
  const raw = await read(`${dir(accountId)}/index.json`);
  if (!raw) return [];
  try {
    return JSON.parse(raw.toString("utf8")) as LibraryItem[];
  } catch {
    return [];
  }
}

export async function saveToLibrary(accountId: string, image: string, name: string, kind: LibraryItem["kind"]): Promise<LibraryItem[]> {
  const items = await listLibrary(accountId);
  if (items.length >= LIBRARY_MAX) throw new AiMockupError(`Your library is full (${LIBRARY_MAX} mockups). Delete a few to save more.`, 409);
  let jpg: Buffer, thumb: Buffer;
  try {
    const src = sharp(Buffer.from(image.replace(/^data:[^,]+,/, ""), "base64")).rotate().flatten({ background: "#ffffff" });
    jpg = await src.clone().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
    thumb = await src.clone().resize(280, 280, { fit: "inside" }).jpeg({ quality: 70 }).toBuffer();
  } catch {
    throw new AiMockupError("That picture couldn't be saved.", 400);
  }
  const item: LibraryItem = {
    id: randomUUID(),
    name: name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80) || "Mockup",
    kind: kind === "realistic" ? "realistic" : "preview",
    createdAt: new Date().toISOString(),
    thumb: `data:image/jpeg;base64,${thumb.toString("base64")}`,
  };
  await write(`${dir(accountId)}/${item.id}.jpg`, jpg, "image/jpeg");
  const next = [item, ...items];
  await write(`${dir(accountId)}/index.json`, Buffer.from(JSON.stringify(next)), "application/json");
  return next;
}

const ID = /^[0-9a-f-]{36}$/;
export async function libraryImage(accountId: string, id: string): Promise<Buffer | null> {
  if (!ID.test(id)) return null;
  return read(`${dir(accountId)}/${id}.jpg`);
}
export async function deleteFromLibrary(accountId: string, id: string): Promise<LibraryItem[]> {
  const items = await listLibrary(accountId);
  if (!ID.test(id) || !items.some((i) => i.id === id)) return items;
  const next = items.filter((i) => i.id !== id);
  await write(`${dir(accountId)}/index.json`, Buffer.from(JSON.stringify(next)), "application/json");
  await remove(`${dir(accountId)}/${id}.jpg`).catch((err) => console.error("tumbler-library: delete failed", err));
  return next;
}
