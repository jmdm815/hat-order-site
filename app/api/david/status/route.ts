import { NextResponse } from "next/server";
import { TUMBLER_LIMIT } from "@/lib/david";
import { tumblersLeft } from "@/lib/david-store";

export const dynamic = "force-dynamic";

// How many cups are left, for the /david page.
export async function GET() {
  const left = await tumblersLeft(TUMBLER_LIMIT);
  return NextResponse.json({ left, limit: TUMBLER_LIMIT, soldOut: left <= 0 }, { headers: { "Cache-Control": "no-store" } });
}
