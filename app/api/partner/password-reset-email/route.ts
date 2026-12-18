import { NextRequest, NextResponse } from "next/server";
import { isPartnerAuthed } from "@/lib/partner-auth";
import { isAllowedResetRecipient, isAllowedResetUrl } from "@/lib/partner-reset";
import { isReceiptEmailConfigured, sendPartnerPasswordResetEmail } from "@/lib/email";

export const maxDuration = 30;

// At most one reset email a minute per server instance (the partner site
// also waits two minutes between links).
let lastSentAt = 0;

// POST /api/partner/password-reset-email  { resetUrl, to, minutes? }
// Emails the partner site's one-time reset link to the partner's own address.
// Both the address and the link are checked against lib/partner-reset.ts.
export async function POST(req: NextRequest) {
  if (!(await isPartnerAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { resetUrl?: unknown; to?: unknown; minutes?: unknown };
  const resetUrl = typeof body.resetUrl === "string" ? body.resetUrl : "";
  const to = typeof body.to === "string" ? body.to.trim().toLowerCase() : "";
  const minutes = Math.min(120, Math.max(5, Number(body.minutes) || 30));
  if (!isAllowedResetRecipient(to)) return NextResponse.json({ error: "That address can't receive reset links" }, { status: 403 });
  if (!isAllowedResetUrl(resetUrl)) return NextResponse.json({ error: "That link isn't allowed" }, { status: 400 });
  if (!isReceiptEmailConfigured()) return NextResponse.json({ error: "Email isn't configured" }, { status: 503 });
  if (Date.now() - lastSentAt < 60_000) return NextResponse.json({ error: "Please wait a minute" }, { status: 429 });
  lastSentAt = Date.now();
  try {
    await sendPartnerPasswordResetEmail({ to, resetUrl, minutes });
    return NextResponse.json({ ok: true });
  } catch (err) {
    lastSentAt = 0;
    console.error("partner password-reset-email: failed", err);
    return NextResponse.json({ error: "Couldn't send the email" }, { status: 502 });
  }
}
