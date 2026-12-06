import { redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import SalesBuilderClient from "@/components/sales/SalesBuilderClient";

export const metadata = { title: "JM Media Sales · Edit" };

export default async function SalesEditPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSalesUser();
  if (!user) redirect("/sales/login");
  const { id } = await params;
  return <SalesBuilderClient quoteId={id} repName={user.name} />;
}
