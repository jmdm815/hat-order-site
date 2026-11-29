import { generateRegistrationOptions } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimited, rp, safeEqual, setChallenge, sha256 } from "@/lib/remote/auth";
import { getDevices, getPairing, savePairing } from "@/lib/remote/data";

// Step 1 of pairing a phone: the code shown on the Mac's screen. A correct
// code returns the options for creating this phone's passkey.
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (rateLimited(`pair:${clientIp(req)}`, 10)) return NextResponse.json({ error: "Too many tries. Wait 10 minutes." }, { status: 429 });
  const { code } = (await req.json().catch(() => ({}))) as { code?: string };
  const p = await getPairing();
  if (!p || p.expires < Date.now()) return NextResponse.json({ error: "No pairing code is active. On the Mac, click Pair a phone to get a new one." }, { status: 400 });
  if (p.attempts >= 5) return NextResponse.json({ error: "Too many wrong codes. Get a new code on the Mac." }, { status: 400 });
  if (typeof code !== "string" || !/^\d{6}$/.test(code) || !safeEqual(sha256(code), p.hash)) {
    await savePairing({ ...p, attempts: p.attempts + 1 });
    return NextResponse.json({ error: "That code doesn't match the one on the Mac." }, { status: 400 });
  }
  const { rpID, rpName } = rp(req);
  const devices = await getDevices();
  const options = await generateRegistrationOptions({
    rpName,
    rpID,
    userName: "owner",
    userDisplayName: "JM Remote owner",
    userID: new TextEncoder().encode("jm-remote-owner"),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: devices.map((d) => ({ id: d.id, transports: d.transports as AuthenticatorTransport[] | undefined })),
  });
  await setChallenge(options.challenge, "pair");
  return NextResponse.json({ options });
}
