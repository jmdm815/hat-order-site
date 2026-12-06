import { redirect } from "next/navigation";
import { getSalesUser } from "@/lib/sales-auth";
import SalesLoginForm from "@/components/sales/SalesLoginForm";

export const metadata = { title: "JM Media Sales · Sign in" };

export default async function SalesLoginPage() {
  if (await getSalesUser()) redirect("/sales");
  return (
    <main className="flex-1 flex items-center justify-center p-6">
      <SalesLoginForm />
    </main>
  );
}
