import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/admin-auth";
import { getSanmarHealth, healthProblems } from "@/lib/sanmar-health-store";
import { runSanmarHealthCheck } from "@/lib/sanmar-health";

export const runtime = "nodejs";
export const maxDuration = 300;

// GET: stored SanMar status + plain-language problems (admin banner).
// POST: run the check now. ?quick=1 skips the price refresh and the bot.
export async function GET() {
  if (!(await isAdminAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const health = await getSanmarHealth();
  return NextResponse.json({ health, problems: healthProblems(health) });
}

export async function POST(req: NextRequest) {
  if (!(await isAdminAuthed())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const quick = req.nextUrl.searchParams.get("quick") === "1";
  const health = await runSanmarHealthCheck(quick ? { refresh: false, web: false } : { budgetMs: 230_000 });
  return NextResponse.json({ health, problems: healthProblems(health) });
}
