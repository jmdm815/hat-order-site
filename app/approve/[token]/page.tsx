import type { Metadata } from "next";
import StepHeader from "@/components/StepHeader";
import ApprovalClient from "@/components/ApprovalClient";
import { getBrandSettings, publicLogoUrl } from "@/lib/pricing-store";

export const metadata: Metadata = { title: "Approve your mock-up · JM Media", robots: { index: false, follow: false } };

// Public: the page a customer opens from a mock-up approval link.
export default async function ApprovePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const brand = await getBrandSettings();
  return (
    <>
      <StepHeader logoUrl={publicLogoUrl(brand)} />
      <main className="flex-1 max-w-2xl mx-auto px-4 py-8 w-full">
        <ApprovalClient token={token} />
      </main>
    </>
  );
}
