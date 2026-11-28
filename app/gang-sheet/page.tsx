import type { Metadata } from "next";
import GangSheetBuilder from "@/components/GangSheetBuilder";

export const metadata: Metadata = {
  title: "DTF Gang Sheet Designer — JM Digital Media",
  description: "Build or upload a 24\"-wide DTF gang sheet, up to 192\" long.",
};

const SITES = ["https://jm-media-site.vercel.app", "https://buyjmmedia.com", "https://www.buyjmmedia.com", "http://localhost:3311"];

// ?embed=jm: opened full-screen inside the business website (Square checkout).
// ?mode=upload opens on "Upload a finished sheet". ?site= is the opener's origin.
export default async function GangSheetPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const embed = q.embed === "jm";
  const site = q.site && (SITES.includes(q.site) || /^https:\/\/jm-media-site-[a-z0-9-]+\.vercel\.app$/.test(q.site)) ? q.site : SITES[0];
  return <GangSheetBuilder embed={embed} initialMode={q.mode === "upload" ? "upload" : "build"} site={embed ? site : ""} />;
}
