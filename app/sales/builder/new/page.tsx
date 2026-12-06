import { redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import SalesBuilderClient from "@/components/sales/SalesBuilderClient";

export const metadata = { title: "JM Media Sales · New" };

export default async function SalesNewPage({ searchParams }: { searchParams: Promise<{ kind?: string }> }) {
  const user = await getSalesUser();
  if (!user) redirect("/sales/login");
  const { kind } = await searchParams;
  return <SalesBuilderClient createAs={kind === "invoice" ? "invoice" : "quote"} repName={user.name} />;
}
