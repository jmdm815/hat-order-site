import { NextResponse } from "next/server";
import { takenRoles } from "@/lib/sydney-store";

export const dynamic = "force-dynamic";

// Which one-only crewneck names (MOM, DAD) are already claimed, so the form can say so as people type.
export async function GET() {
  try {
    return NextResponse.json({ taken: await takenRoles() });
  } catch {
    return NextResponse.json({ taken: [] });
  }
}
