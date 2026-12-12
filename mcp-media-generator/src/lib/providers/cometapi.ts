import {
  ProviderError,
  fetchWithTimeout,
  MAX_INLINE_RESULT_CHARS,
  type CheckResult,
  type CreateTaskResult,
  type GenerateInput,
  type ProviderAdapter,
  type ProviderKey,
} from "./types";

/**
 * مزود CometAPI — بناءً على التوثيق الرسمي المقاس (apidoc.cometapi.com):
 * - الصور: POST /v1/images/generations مع async:true → {code:"success",data:{task_id,status}}
 *   ثم GET /v1/images/generations/{task_id} حتى success/failure (data[] تحمل الروابط).
 * - الفيديو: POST /v1/videos (multipart/form-data: model,prompt,seconds,size,input_reference)
 *   → {id, status: queued|in_progress|completed|failed|error, progress}
 *   ثم GET /v1/videos/{id} حتى completed.
 * ملاحظة: GET /v1/videos/{id} غير موثّق حقل رابط النتيجة فيه صراحةً — نستخرج دفاعيًا
 * من الحقول الشائعة (video_url/url/data[].url/output[]) دون اختراع حقول جديدة.
 */
const BASE = "https://api.cometapi.com/v1";

const DONE_STATES = new Set(["completed", "complete", "success", "succeeded", "finished", "done"]);
const FAILED_STATES = new Set(["failed", "failure", "error", "cancelled", "canceled"]);

async function cometJson(
  key: ProviderKey,
  url: string,
  init: RequestInit & { timeoutMs?: number }
): Promise<Record<string, unknown>> {
  const res = await fetchWithTimeout(
    url,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${key.apiKey}`,
        ...(init.headers ?? {}),
      },
    },
    "cometapi"
  );
  const text = await res.text();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ProviderError(res.ok ? undefined : res.status, text.slice(0, 300));
  }
  if (!res.ok) {
    const msg =
      (typeof json.error === "string" ? json.error : undefined) ??
      (typeof json.message === "string" ? json.message : undefined) ??
      (typeof json.msg === "string" ? json.msg : undefined) ??
      text.slice(0, 300);
    throw new ProviderError(res.status, msg);
  }
  // بعض نقاط CometAPI تعيد {code:"success"|error_code, message} مع HTTP 200
  const code = json.code;
  if (typeof code === "string" && code !== "success") {
    throw new ProviderError(undefined, String(json.message ?? code));
  }
  if (typeof code === "number" && code !== 200 && code !== 0) {
    throw new ProviderError(code, String(json.message ?? json.msg ?? code));
  }
  return json;
}

/** استخراج دفاعي للروابط من أي شكل استجابة معروف (تفضيل الحقل الأوضح أولًا) */
function extractUrls(json: Record<string, unknown>): string[] {
  const out: string[] = [];
  const push = (v: unknown) => {
    if (typeof v === "string" && /^https?:\/\//i.test(v)) out.push(v);
    else if (typeof v === "string" && v.startsWith("data:")) out.push(v); // data URI نصي — لا تنزيل
  };
  const scan = (obj: unknown, depth = 0) => {
    if (depth > 4 || obj == null) return;
    if (Array.isArray(obj)) {
      obj.forEach((o) => scan(o, depth + 1));
      return;
    }
    if (typeof obj === "object") {
      const rec = obj as Record<string, unknown>;
      for (const k of ["video_url", "videoUrl", "url", "result_url", "output_url"]) {
        if (typeof rec[k] === "string") push(rec[k]);
      }
      for (const k of ["data", "output", "results", "result"]) scan(rec[k], depth + 1);
    }
  };
  scan(json);
  return [...new Set(out)];
}

/** تحويل resolution+aspect_ratio إلى حجم WxH قياسي لنقطة /v1/videos */
function sizeForVideo(resolution?: string, aspectRatio?: string): string | undefined {
  if (!resolution || resolution === "auto") return undefined;
  const base: Record<string, [number, number]> = {
    "480p": [854, 480],
    "720p": [1280, 720],
    "1080p": [1920, 1080],
  };
  let [w, h] = base[resolution] ?? [1280, 720];
  if (aspectRatio === "9:16" || aspectRatio === "2:3") [w, h] = [h, w];
  else if (aspectRatio === "1:1") [w, h] = [Math.min(w, h), Math.min(w, h)];
  return `${w}x${h}`;
}

/** تحويل أبعاد الصور إلى size مناسب لنقطة images (نقترب من الأبعاد القياسية) */
function sizeForImage(aspectRatio?: string): string {
  switch (aspectRatio) {
    case "1:1": return "1024x1024";
    case "16:9": return "1536x1024";
    case "9:16": return "1024x1536";
    case "4:3": return "1024x1024";
    case "3:4": return "1024x1024";
    default: return "1024x1024";
  }
}

export const cometApiAdapter: ProviderAdapter = {
  // نستخدم المسار غير المتزامن الموحّد حتى مع الصور (التوثيق يدعم async:true) —
  // أفضل لبيئة serverless ويحافظ على بث التقدم الحي.
  async createTask(
    key: ProviderKey,
    providerModel: string,
    input: GenerateInput
  ): Promise<CreateTaskResult> {
    const isImage = providerModel.toLowerCase().includes("image");

    if (isImage) {
      const body: Record<string, unknown> = {
        model: providerModel,
        prompt: input.prompt,
        n: 1,
        size: sizeForImage(input.aspectRatio),
        output_format: input.outputFormat ?? "png",
        async: true,
      };
      if (input.background && input.background !== "auto") body.background = input.background;
      const json = await cometJson(key, `${BASE}/images/generations`, {
        method: "POST",
        timeoutMs: 30_000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (json.data ?? {}) as Record<string, unknown>;
      const taskId = String(data.task_id ?? json.task_id ?? "");
      if (!taskId) throw new ProviderError(undefined, "cometapi: create image بدون task_id");
      return { providerTaskId: taskId };
    }

    // فيديو — multipart/form-data حسب التوثيق
    const form = new FormData();
    form.append("model", providerModel);
    form.append("prompt", input.prompt);
    if (input.duration) form.append("seconds", String(input.duration));
    const size = sizeForVideo(input.resolution, input.aspectRatio);
    if (size) form.append("size", size);
    if (input.imageUrl) form.append("input_reference", input.imageUrl);
    const json = await cometJson(key, `${BASE}/videos`, {
      method: "POST",
      timeoutMs: 40_000,
      body: form,
    });
    const taskId = String(json.id ?? json.task_id ?? "");
    if (!taskId) throw new ProviderError(undefined, "cometapi: create video بدون task id");
    return { providerTaskId: taskId };
  },

  // صور متزامنة (تُترك متاحة وفق الواجهة — المنسّق يستخدم المسار غير المتزامن)
  async createImageSync(
    key: ProviderKey,
    providerModel: string,
    input: GenerateInput
  ): Promise<{ urls: string[] }> {
    const body: Record<string, unknown> = {
      model: providerModel,
      prompt: input.prompt,
      n: 1,
      size: sizeForImage(input.aspectRatio),
      output_format: input.outputFormat ?? "png",
    };
    if (input.background && input.background !== "auto") body.background = input.background;
    const json = await cometJson(key, `${BASE}/images/generations`, {
      method: "POST",
      timeoutMs: 120_000,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const urls = extractUrls(json);
    if (urls.length === 0) {
      const dataArr = (json.data as unknown[] | undefined) ?? [];
      const first = dataArr[0] as Record<string, unknown> | undefined;
      const b64 = typeof first?.b64_json === "string" ? (first.b64_json as string) : undefined;
      if (b64) {
        // لا ننزّل أي وسائط — نحوّل النتيجة inline إلى data URI نصي فقط
        if (b64.length > MAX_INLINE_RESULT_CHARS) {
          throw new ProviderError(500, "cometapi: نتيجة inline أكبر من الحد الآمن للتخزين");
        }
        const mime = input.outputFormat === "jpeg" ? "image/jpeg" : input.outputFormat === "gif" ? "image/gif" : input.outputFormat === "webp" ? "image/webp" : "image/png";
        return { urls: [`data:${mime};base64,${b64}`] };
      }
      throw new ProviderError(500, "cometapi: استجابة صور بلا روابط قابلة للقراءة");
    }
    return { urls };
  },

  async checkTask(key: ProviderKey, providerTaskId: string): Promise<CheckResult> {
    // الصور والفيديو نقاط استعلام مختلفة — نجرب الأولى ثم الثانية بحسب السجل
    // (نحدد النقطة من معرّف المهمة فقط: المستدعي يمرر نفس المعرّف؛ نجرب /videos أولًا
    // ثم /images/generations عند 404 — تدبّر دفاعي دون اختراع حقول).
    let json: Record<string, unknown> | null = null;
    let notFound = false;
    try {
      json = await cometJson(key, `${BASE}/videos/${encodeURIComponent(providerTaskId)}`, {
        method: "GET",
        timeoutMs: 20_000,
      });
    } catch (err) {
      const e = err as ProviderError;
      if (e.status === 404) notFound = true;
      else if (/no such video|video not found|not found/i.test(e.message)) notFound = true;
      else throw err;
    }
    if (notFound || !json) {
      json = await cometJson(key, `${BASE}/images/generations/${encodeURIComponent(providerTaskId)}`, {
        method: "GET",
        timeoutMs: 20_000,
      });
    }

    const status = String(json.status ?? "").toLowerCase();
    const progressNum = typeof json.progress === "number" ? Math.round(json.progress) : undefined;

    if (DONE_STATES.has(status)) {
      const urls = extractUrls(json);
      if (urls.length === 0) {
        return { status: "failed", error: "cometapi: اكتملت المهمة دون روابط نتائج" };
      }
      return { status: "completed", urls };
    }
    if (FAILED_STATES.has(status)) {
      const msg =
        (typeof json.error === "string" ? json.error : undefined) ??
        (typeof json.message === "string" ? json.message : undefined) ??
        "cometapi: فشل التوليد لدى المزود";
      return { status: "failed", error: msg };
    }
    return { status: "processing", progress: progressNum && progressNum > 0 ? progressNum : undefined };
  },
};
