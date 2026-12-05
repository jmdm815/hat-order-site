import { NextRequest, NextResponse } from "next/server";
import { runSanmarHealthCheck } from "@/lib/sanmar-health";

export const runtime = "nodejs";
export const maxDuration = 300;

// Daily (vercel.json crons). Vercel signs cron requests with
// `Authorization: Bearer $CRON_SECRET`. See lib/sanmar-health.ts.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const health = await runSanmarHealthCheck({ budgetMs: 230_000 });
  return NextResponse.json({ ok: true, health });
}
