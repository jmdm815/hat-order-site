import { COLORS, DESIGNS, cleanRole, roleProblem, type DesignKey } from "@/lib/sydney";
import { renderSydneyMockup } from "@/lib/sydney-mockup";

export const dynamic = "force-dynamic";

// JPEG mockup of a crewneck: /api/sydney/mockup?design=D&role=GRANDPA&color=Navy
// (same picture the confirmation email attaches).
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const design = (q.get("design") ?? "A") as DesignKey;
  const role = cleanRole(q.get("role") ?? "");
  const color = q.get("color") ?? "White";
  if (!(design in DESIGNS) || !COLORS.some((c) => c.name === color)) return new Response("Unknown design or color", { status: 400 });
  const problem = roleProblem(role);
  if (problem && !problem.startsWith("MOM and DAD")) return new Response(problem, { status: 400 });
  const jpg = await renderSydneyMockup(design, role, color);
  return new Response(new Uint8Array(jpg), {
    headers: {
      "Content-Type": "image/jpeg",
      "Content-Disposition": `inline; filename="Sydney-crewneck-${(role || "mockup").replace(/[^A-Z0-9]+/gi, "-")}.jpg"`,
      "Cache-Control": "public, max-age=3600",
    },
  });
}
