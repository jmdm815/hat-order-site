import { generateAuthenticationOptions } from "@simplewebauthn/server";
import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimited, rp, setChallenge } from "@/lib/remote/auth";
import { getDevices } from "@/lib/remote/data";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (rateLimited(`login:${clientIp(req)}`, 30)) return NextResponse.json({ error: "Too many tries. Wait 10 minutes." }, { status: 429 });
  const devices = await getDevices();
  if (!devices.length) return NextResponse.json({ error: "No phone is paired yet." }, { status: 400 });
  const options = await generateAuthenticationOptions({
    rpID: rp(req).rpID,
    userVerification: "required",
    allowCredentials: devices.map((d) => ({ id: d.id, transports: d.transports as AuthenticatorTransport[] | undefined })),
  });
  await setChallenge(options.challenge, "login");
  return NextResponse.json({ options });
}
