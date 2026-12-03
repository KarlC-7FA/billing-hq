import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  outputFileTracingIncludes: { "/api/sync/airtable": ["./data/**"] },};
export default nextConfig;
