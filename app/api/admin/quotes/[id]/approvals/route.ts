import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { v4 as uuid } from "uuid";
import { isAdminAuthed } from "@/lib/admin-auth";
import { cancelApproval, createApproval, getJobFolderMockups, getQuote, hashApprovalToken } from "@/lib/quotes-store";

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

  const body = (await req.json().catch(() => null)) as { mockupIds?: unknown; message?: unknown } | null;
  const wanted = Array.isArray(body?.mockupIds) ? body!.mockupIds.filter((x): x is string => typeof x === "string") : [];
  const all = getJobFolderMockups(record.jobFolder);
  const chosen = (wanted.length ? all.filter((m) => wanted.includes(m.id)) : all).filter((m) => m.blobUrl);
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
      mockups: chosen.map((m) => ({ id: m.id, blobUrl: m.blobUrl, label: m.location || (m.lineItemLabel && m.lineItemLabel !== "For reference only" ? m.lineItemLabel : undefined) })),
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
