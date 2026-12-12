import { dbHealthy, tursoConfigured } from "@/lib/turso";
import { MODELS } from "@/lib/models";
import { mergerBase, mergerHealthy, mergerConfigured } from "@/lib/merger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/health — حالة السيرفر: القاعدة، نقطة MCP، الموديلات، خدمة الدمج، الحماية.
 * merger.healthy = فحص GET {MERGER_API_BASE}/api/config بمهلة 4 ثوانٍ.
 */
export async function GET() {
  const database = tursoConfigured && (await dbHealthy()) ? "turso-connected" : "disconnected";
  const healthy = mergerConfigured() ? await mergerHealthy() : false;

  return Response.json({
    ok: database === "turso-connected",
    database,
    mcpEndpoint: "/mcp",
    models: MODELS.map((m) => ({
      canonical: m.canonical,
      type: m.type,
      providers: m.providers,
    })),
    merger: { base: mergerBase(), healthy },
    authRequired: Boolean(process.env.MCP_ACCESS_TOKEN),
  });
}
