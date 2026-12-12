import type { NextConfig } from "next";

// إعدادات Next.js — المكتبات الخارجية تعمل بمكتبات Node أصلية فتُستثنى من الحزم الداخلية
const nextConfig: NextConfig = {
  eslint: { ignoreDuringBuilds: true },
  serverExternalPackages: ["@libsql/client", "@modelcontextprotocol/sdk", "mcp-handler"],
};

export default nextConfig;
