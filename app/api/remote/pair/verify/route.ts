import { verifyRegistrationResponse, type RegistrationResponseJSON } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { rp, startSession, takeChallenge } from "@/lib/remote/auth";
import { clearPairing, getDevices, saveDevices } from "@/lib/remote/data";

// Step 2 of pairing: save the phone's new passkey and sign it in.
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => ({}))) as { response?: RegistrationResponseJSON; name?: string };
  const challenge = await takeChallenge("pair");
  if (!challenge || !b.response) return NextResponse.json({ error: "Pairing timed out. Enter the code again." }, { status: 400 });
  const { rpID, origin } = rp(req);
  let info;
  try {
    const v = await verifyRegistrationResponse({ response: b.response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
    if (!v.verified || !v.registrationInfo) throw new Error("not verified");
    info = v.registrationInfo;
  } catch {
    return NextResponse.json({ error: "The passkey couldn't be verified. Try again." }, { status: 400 });
  }
  const devices = await getDevices();
  const now = new Date().toISOString();
  devices.push({
    id: info.credential.id,
    publicKey: Buffer.from(info.credential.publicKey).toString("base64url"),
    counter: info.credential.counter,
    transports: info.credential.transports,
    name: (typeof b.name === "string" && b.name.trim().slice(0, 40)) || "Phone",
    createdAt: now,
    lastUsed: now,
  });
  await saveDevices(devices);
  await clearPairing();
  await startSession(info.credential.id);
  return NextResponse.json({ ok: true });
}
