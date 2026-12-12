import {
  ProviderError,
  fetchWithTimeout,
  type CheckResult,
  type CreateTaskResult,
  type GenerateInput,
  type ProviderAdapter,
  type ProviderKey,
} from "./types";

/**
 * مزود kie.ai — Jobs API الموحّد (المزود الأساسي):
 * POST /api/v1/jobs/createTask  {"model": "...", "input": {...}} → {"code":200,"data":{"taskId":"..."}}
 * GET  /api/v1/jobs/recordInfo?taskId=... → data.state: waiting|queuing|generating|success|fail
 * انتبه: resultJson نص JSON داخل JSON يحتاج JSON.parse ثانيًا.
 */
const BASE = "https://api.kie.ai/api/v1/jobs";

interface KieResponse {
  code: number;
  msg?: string;
  data?: {
    taskId?: string;
    state?: string;
    resultJson?: string;
    failMsg?: string;
    failCode?: string;
    progress?: number;
    [k: string]: unknown;
  };
}

async function kieRequest(
  key: ProviderKey,
  path: string,
  init: RequestInit & { timeoutMs?: number }
): Promise<KieResponse> {
  const res = await fetchWithTimeout(
    `${BASE}${path}`,
    {
      ...init,
      headers: {
        Authorization: `Bearer ${key.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
    },
    "kie"
  );
  const text = await res.text();
  let json: KieResponse;
  try {
    json = JSON.parse(text) as KieResponse;
  } catch {
    // جسم غير JSON مع حالة HTTP خاطئة
    throw new ProviderError(res.ok ? undefined : res.status, text.slice(0, 300));
  }
  // kie قد يرد HTTP 200 مع code داخلي — نعتمد الأدق بينهما للتصنيف
  const status = json.code && json.code !== 200 ? json.code : res.ok ? undefined : res.status;
  if (json.code !== 200 && json.code !== undefined) {
    throw new ProviderError(status ?? res.status, json.msg || text.slice(0, 300));
  }
  if (!res.ok) {
    throw new ProviderError(res.status, json.msg || text.slice(0, 300));
  }
  return json;
}

/** تحويل معطيات الطلب الموحّدة إلى شكل input الخاص بـ kie */
function toKieInput(modelType: "image" | "video", input: GenerateInput): Record<string, unknown> {
  const payload: Record<string, unknown> = { prompt: input.prompt };
  if (input.imageUrl) payload.image_url = input.imageUrl;
  if (input.aspectRatio && input.aspectRatio !== "auto") payload.aspect_ratio = input.aspectRatio;
  if (input.resolution) payload.resolution = input.resolution;
  if (modelType === "image") {
    if (input.background && input.background !== "auto") payload.background = input.background;
    if (input.outputFormat) payload.output_format = input.outputFormat;
  }
  if (modelType === "video") {
    if (input.enableAudio !== undefined) payload.enable_audio = input.enableAudio;
    if (input.duration) payload.duration = input.duration;
  }
  return payload;
}

export const kieAdapter: ProviderAdapter = {
  async createTask(
    key: ProviderKey,
    providerModel: string,
    input: GenerateInput
  ): Promise<CreateTaskResult> {
    const modelType: "image" | "video" = providerModel.toLowerCase().includes("image") ? "image" : "video";
    const json = await kieRequest(key, "/createTask", {
      method: "POST",
      timeoutMs: 30_000,
      body: JSON.stringify({
        model: providerModel,
        input: toKieInput(modelType, input),
      }),
    });
    const taskId = json.data?.taskId;
    if (!taskId) throw new ProviderError(undefined, `kie: createTask بدون taskId (${JSON.stringify(json).slice(0, 200)})`);
    return { providerTaskId: taskId };
  },

  async checkTask(key: ProviderKey, providerTaskId: string): Promise<CheckResult> {
    const json = await kieRequest(
      key,
      `/recordInfo?taskId=${encodeURIComponent(providerTaskId)}`,
      { method: "GET", timeoutMs: 20_000 }
    );
    const data = json.data ?? {};
    const state = String(data.state ?? "").toLowerCase();

    if (state === "success") {
      // resultJson نص JSON داخل JSON — تحليل ثانٍ إلزامي
      let urls: string[] = [];
      try {
        const parsed = JSON.parse(data.resultJson ?? "{}") as { resultUrls?: string[]; [k: string]: unknown };
        urls = Array.isArray(parsed.resultUrls) ? parsed.resultUrls.filter((u) => typeof u === "string") : [];
      } catch {
        urls = [];
      }
      // دفاعي: إن تغيّر الشكل لاحقًا نبحث عن أي مصفوفة روابط في data
      if (urls.length === 0 && Array.isArray(data.resultUrls)) {
        urls = data.resultUrls as string[];
      }
      if (urls.length === 0) {
        return { status: "failed", error: "kie: اكتملت المهمة دون روابط نتائج قابلة للقراءة" };
      }
      return { status: "completed", urls };
    }

    if (state === "fail" || state === "failed") {
      return { status: "failed", error: data.failMsg || "kie: فشل التوليد لدى المزود" };
    }

    // waiting | queuing | generating — نمرر progress إن وفره المزود
    const progress = typeof data.progress === "number" ? Math.round(data.progress) : undefined;
    return { status: "processing", progress: progress && progress > 0 ? progress : undefined };
  },
};
