import { put, list } from "@vercel/blob";
import { isPersistent } from "./pricing-store";

// ---------------------------------------------------------------------------
// Stored status of the SanMar connections the quotes depend on: the account
// pricing service, the inventory service and the sanmar.com robot sign-in.
// Written by the daily health check (lib/sanmar-health.ts) and whenever a
// live price lookup fails, read by the admin banner and the connector.
// ---------------------------------------------------------------------------

export type CheckResult = { ok: boolean; detail: string; at: string };

export type SanmarHealth = {
  checkedAt: string | null; // last full health check
  pricing: CheckResult | null; // account pricing service
  inventory: CheckResult | null; // inventory service
  webSignIn: CheckResult | null; // sanmar.com robot sign-in
  refresh: { at: string; styles: number; refreshed: number; failed: string[] } | null;
  boxAudit: {
    at: string;
    lines: number;
    checked: number;
    mismatches: { style: string; color: string; size: string; boxPrice: number; accountPrice: number }[];
  } | null;
  // Last time any live price lookup failed during normal use (not the check).
  lastLiveFailure: { at: string; style: string } | null;
  lastAlertAt: string | null;
};

const PATH = "sanmar-health.json";
const EMPTY: SanmarHealth = {
  checkedAt: null, pricing: null, inventory: null, webSignIn: null, refresh: null, boxAudit: null, lastLiveFailure: null, lastAlertAt: null,
};

export async function getSanmarHealth(): Promise<SanmarHealth> {
  if (!isPersistent()) return { ...EMPTY };
  try {
    const { blobs } = await list({ prefix: PATH, limit: 1 });
    const match = blobs.find((b) => b.pathname === PATH);
    if (!match) return { ...EMPTY };
    const res = await fetch(match.url, { cache: "no-store", headers: { Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}` } });
    if (!res.ok) return { ...EMPTY };
    return { ...EMPTY, ...((await res.json()) as Partial<SanmarHealth>) };
  } catch (err) {
    console.error("sanmar-health-store: read failed", err);
    return { ...EMPTY };
  }
}

export async function saveSanmarHealth(h: SanmarHealth): Promise<void> {
  if (!isPersistent()) return;
  try {
    await put(PATH, JSON.stringify(h), { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json" });
  } catch (err) {
    console.error("sanmar-health-store: write failed", err);
  }
}

// Throttled: at most one write per instance every 10 minutes.
let lastFailureWrite = 0;
export async function recordLiveFailure(style: string): Promise<void> {
  if (Date.now() - lastFailureWrite < 10 * 60 * 1000) return;
  lastFailureWrite = Date.now();
  const h = await getSanmarHealth();
  await saveSanmarHealth({ ...h, lastLiveFailure: { at: new Date().toISOString(), style } });
}

/** Plain-language problems right now; empty when everything is working. */
export function healthProblems(h: SanmarHealth): string[] {
  const out: string[] = [];
  if (h.pricing && !h.pricing.ok) out.push(`SanMar account pricing isn't answering: ${h.pricing.detail}`);
  if (h.webSignIn && !h.webSignIn.ok) out.push(`The SanMar bot can't sign in to sanmar.com: ${h.webSignIn.detail}`);
  if (h.inventory && !h.inventory.ok) out.push(`SanMar stock isn't answering: ${h.inventory.detail}`);
  if (h.boxAudit?.mismatches.length) out.push(`${h.boxAudit.mismatches.length} item(s) in your SanMar box are priced differently than quotes use.`);
  if (h.checkedAt && Date.now() - new Date(h.checkedAt).getTime() > 2 * 86_400_000) out.push("The daily SanMar check hasn't run in over 2 days.");
  return out;
}
