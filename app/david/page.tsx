import type { Metadata } from "next";
import DavidClient from "./DavidClient";

export const metadata: Metadata = {
  title: "David's graduation tumblers",
  description: "Celebrate David Castro, BSN, RN. Sign up for your free engraved tumbler, and add a gift if you'd like.",
  appleWebApp: { title: "David's graduation" },
};

export default function Page() {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        rel="stylesheet"
        href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&family=Dancing+Script:wght@700&family=Graduate&family=Great+Vibes&family=Pacifico&family=Playfair+Display:wght@700&family=Montserrat:wght@800&display=swap"
        precedence="default"
      />
      <DavidClient />
    </>
  );
}
