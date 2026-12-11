import type { Metadata } from "next";
import SydneyClient from "./SydneyClient";
import { ART_FONT_CSS } from "@/lib/sydney-art";

export const metadata: Metadata = {
  title: "Sydney's Onederland crewnecks",
  description: "Pick your free crewneck for Sydney's first birthday, and add a gift for Sydney's future if you'd like.",
  appleWebApp: { title: "Sydney's Onederland" },
};

export default function Page() {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&display=swap" precedence="default" />
      {ART_FONT_CSS.map((href) => (
        <link key={href} rel="stylesheet" href={href} precedence="default" />
      ))}
      <SydneyClient />
    </>
  );
}
