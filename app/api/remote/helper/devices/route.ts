import { NextRequest, NextResponse } from "next/server";
import { helperAuthed } from "@/lib/remote/auth";
import { getDevices, saveDevices } from "@/lib/remote/data";

// The Mac helper lists paired phones and can remove them (one, or all).
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const devices = (await getDevices()).map(({ id, name, createdAt, lastUsed }) => ({ id, name, createdAt, lastUsed }));
  return NextResponse.json({ devices });
}

export async function DELETE(req: NextRequest) {
  if (!helperAuthed(req)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const id = req.nextUrl.searchParams.get("id");
  const devices = await getDevices();
  await saveDevices(id ? devices.filter((d) => d.id !== id) : []);
  return NextResponse.json({ ok: true });
}
