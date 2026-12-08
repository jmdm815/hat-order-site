import type { NextConfig } from "next";
import path from "path";

// This app lives inside the hat-order-site repo; pin the root to this folder
// so Next doesn't pick up the parent's lockfile.
const nextConfig: NextConfig = {
  turbopack: { root: path.resolve(__dirname) },
  outputFileTracingRoot: path.resolve(__dirname),
};

export default nextConfig;
