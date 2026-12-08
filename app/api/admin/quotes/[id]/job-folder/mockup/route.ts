import { NextRequest, NextResponse } from "next/server";
import { put, del } from "@vercel/blob";
import sharp from "sharp";
import { isAdminAuthed } from "@/lib/admin-auth";
import { v4 as uuid } from "uuid";
import {
  addJobFolderMockup,
  getJobFolderMockups,
  getQuote,
  MAX_JOB_FOLDER_MOCKUPS,
  removeJobFolderMockup,
} from "@/lib/quotes-store";
import { itemPhotoUrl } from "@/lib/item-photo";

export const runtime = "nodejs";

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12MB
const MAX_DIMENSION = 1600; // plenty for a page-width PDF image; keeps the blob/PDF small

// Admin-only: uploads (or replaces) the garment mock-up image shown on page
// 2 of this quote/invoice's job-folder PDF (see
// lib/quote-pdf.ts's renderJobFolderPdf, AdminJobFolderModal.tsx). Mirrors
// app/api/admin/item-image/route.ts's upload pattern: processed with sharp,
// stored in the private Blob store, served back through the existing
// /api/item-photo proxy (it's content-agnostic — just streams back whatever
// private blob URL it's given after an admin auth check at upload time, so
// reusing it here needs no new proxy route).
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  // Local testing only (no Blob store, not on Vercel): keep the image inline.
  const inlineImages = !process.env.BLOB_READ_WRITE_TOKEN && !process.env.VERCEL;
  if (!process.env.BLOB_READ_WRITE_TOKEN && !inlineImages) {
    return NextResponse.json(
      {
        error:
          "Blob storage isn't connected on this Vercel project yet (Storage -> Create Database -> Blob -> Connect to Project), so an uploaded mock-up can't be saved.",
      },
      { status: 501 }
    );
  }
  const { id } = await params;
  const record = await getQuote(id);
  if (!record) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Expected multipart/form-data" }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "Image is too large (12MB max)" }, { status: 400 });
  }
  // Which line item this mock-up is for — AdminJobFolderModal.tsx always
  // prompts for this before uploading (a picker of the order's current line
  // items, plus "For reference only"), so a missing/blank value here should
  // only happen from some other caller; default rather than hard-reject so
  // the upload itself never fails over it.
  const rawLineItemLabel = form.get("lineItemLabel");
  const lineItemLabel =
    typeof rawLineItemLabel === "string" && rawLineItemLabel.trim()
      ? rawLineItemLabel.trim().slice(0, 200)
      : "For reference only";
  // Print location shown as this image's label on the production sheet
  // (e.g. "Front — Left Chest"). Optional; editable later from the modal.
  const rawLocation = form.get("location");
  const location = typeof rawLocation === "string" ? rawLocation.trim().slice(0, 60) : "";
  // Decoration type, e.g. "Embroidery" (optional).
  const rawMethod = form.get("method");
  const method = typeof rawMethod === "string" ? rawMethod.trim().slice(0, 40) : "";
  // Linked quote lines (JSON array of lineIds / "idx:N" tokens), saved in
  // this same write so a link can't be lost to a second back-to-back save.
  let lineTokens: string[] = [];
  try {
    const raw = form.get("lines");
    const parsed = typeof raw === "string" && raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) lineTokens = parsed.filter((x): x is string => typeof x === "string").slice(0, 50);
  } catch {
    lineTokens = [];
  }
  const showOnQuote = form.get("showOnQuote") !== "false";

  if (getJobFolderMockups(record.jobFolder).length >= MAX_JOB_FOLDER_MOCKUPS) {
    return NextResponse.json(
      { error: `A job folder can hold up to ${MAX_JOB_FOLDER_MOCKUPS} mock-ups — remove one first.` },
      { status: 400 }
    );
  }

  try {
    const inputBuffer = Buffer.from(await file.arrayBuffer());
    const processed = await sharp(inputBuffer)
      .rotate() // respect EXIF orientation from phone cameras
      .flatten({ background: "#ffffff" })
      .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();

    const pathname = `job-folder-mockups/${id}/${Date.now()}.jpg`;
    const blob = inlineImages
      ? { url: `data:image/jpeg;base64,${processed.toString("base64")}` }
      : await put(pathname, processed, {
          access: "private",
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "image/jpeg",
        });

    const mockupId = uuid();
    const { record: updated, persisted } = await addJobFolderMockup(id, {
      id: mockupId,
      blobUrl: blob.url,
      lineItemLabel,
      ...(location ? { location } : {}),
      ...(method ? { method } : {}),
      ...(lineTokens.length ? { lineIds: lineTokens, showOnQuote } : {}),
    });
    if (!updated) {
      return NextResponse.json({ error: "Quote not found" }, { status: 404 });
    }
    return NextResponse.json({
      ok: true,
      record: updated,
      mockupImageUrl: inlineImages ? blob.url : itemPhotoUrl(blob.url),
      persisted,
    });
  } catch (err) {
    console.error(`POST /api/admin/quotes/${id}/job-folder/mockup failed`, err);
    return NextResponse.json({ error: "Couldn't process that image" }, { status: 500 });
  }
}

// Removes one mock-up image (?mockupId=...) from this record. Without a
// mockupId, removes the only/first one (older single-image callers).
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const record = await getQuote(id);
  if (!record) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }
  const mockups = getJobFolderMockups(record.jobFolder);
  const wanted = req.nextUrl.searchParams.get("mockupId");
  const target = wanted ? mockups.find((m) => m.id === wanted) : mockups[0];
  if (!target) {
    return NextResponse.json({ error: "Mock-up not found" }, { status: 404 });
  }
  del(target.blobUrl).catch(() => {}); // best-effort; an orphaned blob is harmless
  const { record: updated, persisted } = await removeJobFolderMockup(id, target.id);
  if (!updated) {
    return NextResponse.json({ error: "Quote not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, record: updated, persisted });
}
