import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { v4 as uuid } from "uuid";
import { isAdminAuthed } from "@/lib/admin-auth";
import {
  addManualApproval,
  APPROVAL_METHOD_LABEL,
  ApprovalMethod,
  cancelApproval,
  createApproval,
  getJobFolderMockups,
  getQuote,
  hashApprovalToken,
  setApprovalWaived,
} from "@/lib/quotes-store";

export const runtime = "nodejs";

// Admin-only: create a mock-up approval link for this order/quote from its
// mock-ups (the job folder's images), or cancel a pending one.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const record = await getQuote(id);
  if (!record) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = (await req.json().catch(() => null)) as
    | { mockupIds?: unknown; message?: unknown; manual?: unknown; method?: unknown; name?: unknown; note?: unknown }
    | null;
  const wanted = Array.isArray(body?.mockupIds) ? body!.mockupIds.filter((x): x is string => typeof x === "string") : [];
  const all = getJobFolderMockups(record.jobFolder);
  const chosen = (wanted.length ? all.filter((m) => wanted.includes(m.id)) : all).filter((m) => m.blobUrl);
  const snapshot = chosen.map((m) => ({
    id: m.id,
    blobUrl: m.blobUrl,
    label: m.location || (m.lineItemLabel && m.lineItemLabel !== "For reference only" ? m.lineItemLabel : undefined),
  }));

  // Approved some other way (text, in person…): record it by hand.
  if (body?.manual === true) {
    const method = typeof body.method === "string" && body.method in APPROVAL_METHOD_LABEL ? (body.method as ApprovalMethod) : "other";
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "";
    if (name.length < 2) return NextResponse.json({ error: "Type who approved it." }, { status: 400 });
    const { record: updated, persisted } = await addManualApproval(id, { id: uuid(), method, name, ...(note ? { note } : {}), mockups: snapshot });
    return NextResponse.json({ ok: true, record: updated, persisted });
  }

  if (!chosen.length) {
    return NextResponse.json({ error: "Add a mock-up image to this order first (Job folder › Mock-ups)." }, { status: 400 });
  }
  const message = typeof body?.message === "string" ? body.message.trim().slice(0, 1000) : "";
  const token = randomBytes(24).toString("base64url");
  try {
    const { record: updated, persisted } = await createApproval(id, {
      id: uuid(),
      token,
      tokenHash: hashApprovalToken(token),
      ...(message ? { message } : {}),
      mockups: snapshot,
    });
    return NextResponse.json({ ok: true, record: updated, persisted, link: `${req.nextUrl.origin}/approve/${token}` });
  } catch (err) {
    console.error("POST approvals failed", err);
    return NextResponse.json({ error: "Couldn't create the approval link" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const approvalId = req.nextUrl.searchParams.get("approvalId") ?? "";
  const { record, persisted } = await cancelApproval(id, approvalId);
  if (!record) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, record, persisted });
}

// Mark this order as not needing a mock-up approval (or undo that).
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdminAuthed())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const body = (await req.json().catch(() => null)) as { waived?: unknown; note?: unknown } | null;
  const note = typeof body?.note === "string" ? body.note.trim().slice(0, 500) : "";
  const { record, persisted } = await setApprovalWaived(id, body?.waived === true, note || undefined);
  if (!record) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, record, persisted });
}
