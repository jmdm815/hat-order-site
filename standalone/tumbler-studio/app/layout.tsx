import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tumbler Mockup Studio — JM Media",
  description: "See a name or logo engraved on your tumbler before it's made.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="antialiased font-sans">{children}</body>
    </html>
  );
}
