import { ProviderError, fetchWithTimeout } from "./providers/types";

/**
 * عميل خدمة دمج الفيديو — Video Merger API v2
 * بلا مفاتيح أو توثيق. المخرجات: MP4 (H.264 + AAC) حتى 1080p بجودة CRF 18.
 * العنوان من MERGER_API_BASE. الملفات تُحذف تلقائيًا بعد 24 ساعة (expiresAt).
 */
const BASE = (process.env.MERGER_API_BASE || "https://xxxxxxxx").replace(/\/+$/, "");

/** هل العنوان مضبوط بقيمة حقيقية (ليست الـ placeholder)؟ */
export function mergerConfigured(): boolean {
  return Boolean(process.env.MERGER_API_BASE) && BASE !== "https://xxxxxxxx";
}

export function mergerBase(): string {
  return BASE;
}

/** خطأ معلن من خدمة الدمج (حالة HTTP معروفة = فشل حتمي) أو خطأ شبكتنا (مؤقت) */
export class MergerError extends Error {
  status: number | undefined;
  constructor(status: number | undefined, message: string) {
    super(message);
    this.name = "MergerError";
    this.status = status;
  }
}

/** أكمل: done|completed|... — فشل: error|failed|... */
const DONE_STATUSES = new Set(["done", "completed", "complete", "success", "succeeded", "finished"]);
const FAILED_STATUSES = new Set(["error", "failed", "failure", "cancelled", "canceled"]);

export interface MergerJobInfo {
  rawStatus: string;
  status: "queued" | "processing" | "done" | "failed";
  progress: number; // 0..100 دائمًا
  videoUrl?: string;
  downloadUrl?: string;
  error?: string;
  expiresAt?: string;
  jobId: string;
}

/** تحليل دفاعي لحالة المهمة: progress كسرًا 0..1 → ×100، وerror بلا status → failed */
function parseJob(jobId: string, json: Record<string, unknown>): MergerJobInfo {
  const rawStatus = String(json.status ?? "");
  const bodyError = typeof json.error === "string" && json.error ? json.error : undefined;

  let progress = typeof json.progress === "number" ? json.progress : 0;
  if (progress > 0 && progress <= 1) progress = Math.round(progress * 100); // كسر → نسبة
  progress = Math.max(0, Math.min(100, Math.round(progress)));

  const lower = rawStatus.toLowerCase();
  let status: MergerJobInfo["status"] = "processing";
  if (DONE_STATUSES.has(lower)) status = "done";
  else if (FAILED_STATUSES.has(lower)) status = "failed";
  else if (bodyError && !rawStatus) status = "failed"; // قد يرد الجسم فيه error بدون حقل status
  else if (!rawStatus && bodyError) status = "failed";

  const videoUrl = typeof json.videoUrl === "string" && json.videoUrl ? json.videoUrl : undefined;
  const downloadUrl = typeof json.downloadUrl === "string" && json.downloadUrl ? json.downloadUrl : undefined;

  return {
    jobId,
    rawStatus,
    status,
    progress: status === "done" ? 100 : status === "failed" ? progress : Math.max(progress, 5),
    videoUrl,
    downloadUrl,
    error: bodyError,
    expiresAt: typeof json.expiresAt === "string" ? json.expiresAt : undefined,
  };
}

async function mergerFetch(
  path: string,
  init: RequestInit & { timeoutMs?: number },
  context = "merger"
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const res = await fetchWithTimeout(
    `${BASE}${path}`,
    {
      ...init,
      headers: { Accept: "application/json", ...(init.headers ?? {}) },
    },
    context
  );
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const err =
      (typeof json.error === "string" && json.error) ||
      (typeof json.message === "string" && json.message) ||
      text.slice(0, 200) ||
      `HTTP ${res.status}`;
    // أي خطأ HTTP معلن من الخدمة (4xx/5xx بجسم error) = فشل حتمي فوري — لا إعادة محاولة
    throw new MergerError(res.status, String(err));
  }
  return { status: res.status, json, text };
}

/** إنشاء مهمة دمج من قائمة روابط مباشرة */
export async function createMergeJob(urls: string[]): Promise<{
  jobId: string;
  statusUrl?: string;
  processUrl?: string;
  expiresAt?: string;
}> {
  const { json } = await mergerFetch("/api/jobs", {
    method: "POST",
    timeoutMs: 30_000,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ videos: urls }),
  });
  const jobId = String(json.jobId ?? "");
  if (!jobId) throw new MergerError(undefined, "merger: استجابة إنشاء بدون jobId");
  return {
    jobId,
    statusUrl: typeof json.statusUrl === "string" ? json.statusUrl : undefined,
    processUrl: typeof json.processUrl === "string" ? json.processUrl : undefined,
    expiresAt: typeof json.expiresAt === "string" ? json.expiresAt : undefined,
  };
}

/** تنفيذ الدمج (blocking ~10-15 ثانية) — HTTP 500 مع error = فشل حتمي */
export async function processMergeJob(jobId: string): Promise<MergerJobInfo> {
  const { json } = await mergerFetch(`/api/jobs/${encodeURIComponent(jobId)}/process`, {
    method: "POST",
    timeoutMs: 300_000,
  });
  const info = parseJob(jobId, json);
  if (info.status === "failed") throw new MergerError(500, info.error ?? "merger: فشل تنفيذ الدمج");
  return info;
}

/** استعلام حالة مهمة */
export async function getMergeJob(jobId: string): Promise<MergerJobInfo> {
  const { json } = await mergerFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "GET",
    timeoutMs: 20_000,
  });
  return parseJob(jobId, json);
}

/**
 * رابط النتيجة النهائي: فضّل videoUrl ثم downloadUrl،
 * وإن غابا وبقي jobId فاضبط رابط الملف المباشر.
 */
export function resolveMergerResultUrl(info: MergerJobInfo): string {
  return info.videoUrl ?? info.downloadUrl ?? `${BASE}/api/jobs/${encodeURIComponent(info.jobId)}/video`;
}

/** حذف فوري للمهمة من خدمة الدمج (تنظيف اختياري) */
export async function deleteMergeJob(jobId: string): Promise<void> {
  try {
    await mergerFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
      timeoutMs: 15_000,
    });
  } catch {
    // التنظيف اختياري — لا نرمي عند فشل الحذف
  }
}

/** فحص جهوزية الخدمة عبر GET /api/config بمهلة 4 ثوانٍ */
export async function mergerHealthy(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(`${BASE}/api/config`, { method: "GET", timeoutMs: 4_000 }, "merger");
    return res.ok;
  } catch {
    return false;
  }
}

export { ProviderError };
