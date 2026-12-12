import { insertKey, keyExists, listKeys } from "@/lib/db";
import { maskKey } from "@/lib/keys";
import { ensureSchema, tursoConfigured } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROVIDERS = new Set(["kie", "cometapi"]);

/** إخفاء المفتاح — لا يُعاد المفتاح الكامل في أي استجابة إطلاقًا */
function masked(key: Awaited<ReturnType<typeof listKeys>>[number]) {
  return {
    id: key.id,
    provider: key.provider,
    label: key.label,
    maskedKey: maskKey(key.apiKey),
    status: key.status,
    usageCount: key.usageCount,
    successCount: key.successCount,
    failCount: key.failCount,
    lastUsedAt: key.lastUsedAt,
    lastCheckedAt: key.lastCheckedAt,
    lastError: key.lastError,
    createdAt: key.createdAt,
  };
}

/** GET /api/keys — القائمة كاملة مع إخفاء المفاتيح دائمًا */
export async function GET() {
  if (!tursoConfigured) {
    return Response.json({ ok: false, error: "متغيرات Turso غير مضبوطة" }, { status: 503 });
  }
  const keys = await listKeys();
  return Response.json({ ok: true, keys: keys.map(masked) });
}

/** POST /api/keys {provider, api_key, label?} — مع رفض التكرار لنفس المزود */
export async function POST(req: Request) {
  if (!tursoConfigured) {
    return Response.json({ ok: false, error: "متغيرات Turso غير مضبوطة" }, { status: 503 });
  }
  await ensureSchema();
  let body: { provider?: string; api_key?: string; label?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, error: "جسم الطلب ليس JSON صالحًا" }, { status: 400 });
  }
  const provider = (body.provider ?? "").trim().toLowerCase();
  const apiKey = (body.api_key ?? "").trim();
  const label = (body.label ?? "").trim();

  if (!PROVIDERS.has(provider)) {
    return Response.json({ ok: false, error: "المزود غير مدعوم — الاختيارات: kie أو cometapi" }, { status: 400 });
  }
  if (!apiKey) {
    return Response.json({ ok: false, error: "مفتاح API مطلوب" }, { status: 400 });
  }
  if (await keyExists(provider, apiKey)) {
    return Response.json({ ok: false, error: "هذا المفتاح مضاف مسبقًا لنفس المزود — رفض التكرار" }, { status: 409 });
  }
  const created = await insertKey({ provider, apiKey, label });
  return Response.json({ ok: true, key: masked(created) }, { status: 201 });
}
