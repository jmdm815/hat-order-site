import { NextResponse } from "next/server";
import { currentSession, iceServers } from "@/lib/remote/auth";
import { getDevices, getHelper, helperOnline } from "@/lib/remote/data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const cred = await currentSession();
  const [devices, helper] = await Promise.all([getDevices(), getHelper()]);
  const me = cred ? devices.find((d) => d.id === cred) : undefined;
  const signedIn = Boolean(me);
  return NextResponse.json(
    {
      paired: devices.length > 0,
      signedIn,
      device: me?.name ?? null,
      mac: signedIn ? { online: helperOnline(helper), screen: helper?.screen ?? null } : null,
      iceServers: signedIn ? iceServers() : null,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
