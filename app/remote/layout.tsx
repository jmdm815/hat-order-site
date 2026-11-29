import type { Metadata, Viewport } from "next";
import "./remote.css";

// JM Remote: private remote access to the Mac mini from a paired phone.
export const metadata: Metadata = {
  title: "JM Remote",
  description: "Private remote access to the JM Media Mac mini.",
  robots: { index: false, follow: false },
  manifest: "/remote/manifest.webmanifest",
  icons: { apple: "/remote/apple-icon.png", icon: "/remote/icon-192.png" },
  appleWebApp: { capable: true, title: "JM Remote", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#0f1730",
};

export default function RemoteLayout({ children }: { children: React.ReactNode }) {
  return <div className="jmr">{children}</div>;
}
