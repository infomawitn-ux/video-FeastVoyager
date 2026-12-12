/** سجل الموديلات — الموديلان المدمجان مثبّتان كما هما مع قبول الصيغ البديلة بالنقاط */

export type ProviderId = "kie" | "cometapi";
export type TaskProvider = ProviderId | "merger";
export type MediaType = "image" | "video" | "merge";

export interface ModelDef {
  canonical: string; // الاسم كما يراه عميل MCP
  aliases: string[]; // صيغ بديلة نقبلها ونوحّدها (شرطات/نقاط)
  type: MediaType;
  providers: ProviderId[]; // من يستطيع خدمته — تُجرَّب مفاتيحه كلها بالترتيب
  providerModel: Record<ProviderId, string>; // اسم الموديل كما يُرسل لكل مزود
}

// الأسماء قابلة للتجاوز بمتغيرات البيئة
// ملاحظة: توثيق CometAPI الحقيقي يستخدم «gpt-image-2.6-flare»؛ القيمة هنا حسب
// المواصفة، ويمكن تصحيحها فورًا عبر COMETAPI_IMAGE_MODEL دون تغيير الكود.
const KIE_IMAGE_MODEL = process.env.KIE_IMAGE_MODEL || "gpt-image-2-6/flare-text-to-image";
const KIE_VIDEO_MODEL = process.env.KIE_VIDEO_MODEL || "grok-imagine-video-1-5-preview";
const COMETAPI_IMAGE_MODEL =
  process.env.COMETAPI_IMAGE_MODEL || "gpt-image-2.6-flare-text-to-image";
const COMETAPI_VIDEO_MODEL = process.env.COMETAPI_VIDEO_MODEL || "grok-imagine-video-1-5-preview";

export const MODELS: ModelDef[] = [
  {
    canonical: "gpt-image-2-6/flare-text-to-image",
    aliases: ["gpt-image-2.6/flare-text-to-image"],
    type: "image",
    providers: ["kie", "cometapi"],
    providerModel: { kie: KIE_IMAGE_MODEL, cometapi: COMETAPI_IMAGE_MODEL },
  },
  {
    canonical: "grok-imagine-video-1-5-preview",
    aliases: ["grok-imagine-video-1.5-preview"],
    type: "video",
    providers: ["kie", "cometapi"],
    providerModel: { kie: KIE_VIDEO_MODEL, cometapi: COMETAPI_VIDEO_MODEL },
  },
];

/** موديل مهمة الدمج عند التسجيل في قاعدة البيانات */
export const MERGE_MODEL = "video-merger";

/** توحيد الاسم: استبدال النقاط بشرطات ثم مقارنة غير حساسة لحالة الأحرف */
export function normalizeModelName(name: string): string {
  return name.trim().toLowerCase().replace(/\./g, "-");
}

/** يوحّد اسم الموديل عبر aliases — يعود بالتعريف أو undefined إن كان مجهولًا */
export function resolveModel(name?: string, type?: MediaType): ModelDef | undefined {
  const all = type ? MODELS.filter((m) => m.type === type) : MODELS;
  if (!name) return type ? all[0] : undefined;
  const norm = normalizeModelName(name);
  return all.find(
    (m) => normalizeModelName(m.canonical) === norm || m.aliases.some((a) => normalizeModelName(a) === norm)
  );
}

export function findModelByCanonical(canonical: string): ModelDef | undefined {
  return MODELS.find((m) => m.canonical === canonical);
}
