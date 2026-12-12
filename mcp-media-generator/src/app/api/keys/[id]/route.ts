import { deleteKey, getKey, updateKey } from "@/lib/db";
import { maskKey } from "@/lib/keys";
import { ensureSchema, tursoConfigured } from "@/lib/turso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PATCH /api/keys/{id} — تعطيل/تنشيط يدوي {status: "active"|"disabled"} */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!tursoConfigured) {
    return Response.json({ ok: false, error: "متغيرات Turso غير مضبوطة" }, { status: 503 });
  }
  await ensureSchema();
  const { id } = await ctx.params;
  let body: { status?: string; label?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, error: "جسم الطلب ليس JSON صالحًا" }, { status: 400 });
  }
  const existing = await getKey(id);
  if (!existing) {
    return Response.json({ ok: false, error: "المفتاح غير موجود" }, { status: 404 });
  }
  if (body.status !== undefined && !["active", "disabled"].includes(body.status)) {
    return Response.json(
      { ok: false, error: "الحالة المسموحة يدويًا: active أو disabled (exhausted تُدار تلقائيًا)" },
      { status: 400 }
    );
  }
  const updated = await updateKey(id, {
    status: body.status as "active" | "disabled" | undefined,
    label: body.label,
  });
  return Response.json({
    ok: true,
    key: updated ? { id: updated.id, provider: updated.provider, maskedKey: maskKey(updated.apiKey), status: updated.status, label: updated.label } : null,
  });
}

/** DELETE /api/keys/{id} — حذف المفتاح */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!tursoConfigured) {
    return Response.json({ ok: false, error: "متغيرات Turso غير مضبوطة" }, { status: 503 });
  }
  await ensureSchema();
  const { id } = await ctx.params;
  const existing = await getKey(id);
  if (!existing) {
    return Response.json({ ok: false, error: "المفتاح غير موجود" }, { status: 404 });
  }
  await deleteKey(id);
  return Response.json({ ok: true });
}
