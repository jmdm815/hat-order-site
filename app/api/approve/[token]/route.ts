import { NextRequest, NextResponse } from "next/server";
import { APPROVAL_CHECKS, ApprovalCheckId, findApprovalByToken, respondToApproval } from "@/lib/quotes-store";
import { mockupSrc } from "@/lib/mockup-src";

export const runtime = "nodejs";

// Public: the customer's mock-up approval page reads and answers through
// here. The link token is the only key, so nothing else about the order is
// returned beyond what the customer needs to review the mock-ups.

const hits = new Map<string, number[]>();
function limited(key: string, max = 20, windowMs = 10 * 60_000) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > max;
}
const ipOf = (req: NextRequest) => (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";

function publicView(found: NonNullable<Awaited<ReturnType<typeof findApprovalByToken>>>) {
  const { record, approval } = found;
  return {
    status: approval.status,
    reference: record.order ? `Order #${record.order.number}` : record.quoteNumber ?? record.invoiceNumber ?? "",
    customer: record.computed.customerCompany || record.computed.customerName || "",
    message: approval.message ?? "",
    createdAt: approval.createdAt,
    mockups: approval.mockups.map((m) => ({ id: m.id, label: m.label ?? "", src: mockupSrc(m.blobUrl) })),
    checks: APPROVAL_CHECKS,
    response: approval.response
      ? { at: approval.response.at, name: approval.response.name, initials: approval.response.initials ?? "", note: approval.response.note ?? "" }
      : null,
  };
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  if (limited(`g:${ipOf(req)}`, 120)) return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const { token } = await params;
  const found = await findApprovalByToken(token);
  if (!found || found.approval.status === "cancelled") {
    return NextResponse.json({ error: "This approval link isn't valid anymore. Ask us for a new one." }, { status: 404 });
  }
  return NextResponse.json(publicView(found), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const ip = ipOf(req);
  if (limited(`p:${ip}`)) return NextResponse.json({ error: "Too many tries. Wait a few minutes and try again." }, { status: 429 });
  const { token } = await params;
  const found = await findApprovalByToken(token);
  if (!found || found.approval.status === "cancelled") {
    return NextResponse.json({ error: "This approval link isn't valid anymore. Ask us for a new one." }, { status: 404 });
  }
  if (found.approval.status !== "pending") {
    return NextResponse.json({ error: "This mock-up was already answered.", view: publicView(found) }, { status: 409 });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const action = body?.action;
  const name = typeof body?.name === "string" ? body.name.trim().replace(/\s+/g, " ").slice(0, 80) : "";
  if (name.length < 2) return NextResponse.json({ error: "Type your full name." }, { status: 400 });
  const userAgent = (req.headers.get("user-agent") ?? "").slice(0, 300);
  const at = new Date().toISOString();

  if (action === "approve") {
    const initials = typeof body?.initials === "string" ? body.initials.trim().toUpperCase() : "";
    if (!/^[A-Z]{1,4}$/.test(initials)) return NextResponse.json({ error: "Type your initials (letters only)." }, { status: 400 });
    const checks = Array.isArray(body?.checks) ? (body!.checks as unknown[]).filter((c): c is ApprovalCheckId => typeof c === "string") : [];
    const missing = APPROVAL_CHECKS.filter((c) => !checks.includes(c.id));
    if (missing.length) return NextResponse.json({ error: "Check every box before approving." }, { status: 400 });
    if (body?.confirmed !== true) return NextResponse.json({ error: "Confirm the approval to continue." }, { status: 400 });
    const { record } = await respondToApproval(found.record.id, found.approval.id, "approved", {
      at, name, initials, checks: APPROVAL_CHECKS.map((c) => c.id), ip, userAgent,
    });
    const again = record ? await findApprovalByToken(token) : null;
    return NextResponse.json({ ok: true, view: again ? publicView(again) : null });
  }

  if (action === "changes") {
    const note = typeof body?.note === "string" ? body.note.trim().slice(0, 2000) : "";
    if (note.length < 3) return NextResponse.json({ error: "Tell us what needs to change." }, { status: 400 });
    await respondToApproval(found.record.id, found.approval.id, "changes", { at, name, note, ip, userAgent });
    const again = await findApprovalByToken(token);
    return NextResponse.json({ ok: true, view: again ? publicView(again) : null });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}
