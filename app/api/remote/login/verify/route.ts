import { verifyAuthenticationResponse, type AuthenticationResponseJSON } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { rp, startSession, takeChallenge } from "@/lib/remote/auth";
import { getDevices, saveDevices } from "@/lib/remote/data";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => ({}))) as { response?: AuthenticationResponseJSON };
  const challenge = await takeChallenge("login");
  if (!challenge || !b.response) return NextResponse.json({ error: "Sign-in timed out. Try again." }, { status: 400 });
  const devices = await getDevices();
  const d = devices.find((x) => x.id === b.response!.id);
  if (!d) return NextResponse.json({ error: "This passkey isn't paired with your Mac anymore." }, { status: 400 });
  const { rpID, origin } = rp(req);
  try {
    const v = await verifyAuthenticationResponse({
      response: b.response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: { id: d.id, publicKey: new Uint8Array(Buffer.from(d.publicKey, "base64url")), counter: d.counter, transports: d.transports as AuthenticatorTransport[] | undefined },
    });
    if (!v.verified) throw new Error("not verified");
    d.counter = v.authenticationInfo.newCounter;
  } catch {
    return NextResponse.json({ error: "Sign-in didn't go through. Try again." }, { status: 400 });
  }
  d.lastUsed = new Date().toISOString();
  await saveDevices(devices);
  await startSession(d.id);
  return NextResponse.json({ ok: true });
}
