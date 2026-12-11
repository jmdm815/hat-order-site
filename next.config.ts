import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The sanmar.com shopping-box robot (lib/sanmar-web.ts) runs headless
  // Chromium; its compressed binary lives outside the JS bundle.
  serverExternalPackages: ["@sparticuz/chromium", "puppeteer-core", "pdfjs-dist", "@napi-rs/canvas"],
  outputFileTracingIncludes: {
    "/api/admin/sanmar-web/**": ["./node_modules/@sparticuz/chromium/bin/**/*"],
    "/api/admin/sanmar-order/send-to-box": ["./node_modules/@sparticuz/chromium/bin/**/*"],
    "/api/admin/sanmar-order/box": ["./node_modules/@sparticuz/chromium/bin/**/*"],
    // The daily SanMar check signs the bot in to audit the shopping box.
    "/api/cron/sanmar-health": ["./node_modules/@sparticuz/chromium/bin/**/*"],
    "/api/admin/sanmar-health": ["./node_modules/@sparticuz/chromium/bin/**/*"],
    // Sydney sign-up: fonts + crewneck photos for the emailed mockup.
    "/api/sydney/signup": ["./lib/sydney-fonts/**/*", "./public/sydney/**/*"],
    "/api/sydney/mockup": ["./lib/sydney-fonts/**/*", "./public/sydney/**/*"],
    // PDF gang sheets / designs: pdf.js (worker, fonts, cmaps) + native canvas
    "/api/gang-sheet/**": [
      "./node_modules/pdfjs-dist/legacy/build/**/*",
      "./node_modules/pdfjs-dist/standard_fonts/**/*",
      "./node_modules/pdfjs-dist/cmaps/**/*",
      "./node_modules/pdfjs-dist/wasm/**/*",
      "./node_modules/@napi-rs/canvas*/**/*",
    ],
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "cdnm.sanmar.com",
      },
    ],
  },
};

export default nextConfig;
