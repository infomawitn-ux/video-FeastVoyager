import type { NextConfig } from "next";

// إعدادات Next.js — المكتبات الخارجية تعمل بمكتبات Node أصلية فتُستثنى من الحزم الداخلية
// output: "standalone" — خادم إنتاجي ذاتي الاحتواء (server.js + node_modules مقتطعة) للنشر الذاتي
const nextConfig: NextConfig = {
  output: "standalone",
  eslint: { ignoreDuringBuilds: true },
  serverExternalPackages: ["@libsql/client", "@modelcontextprotocol/sdk", "mcp-handler"],
};

export default nextConfig;
