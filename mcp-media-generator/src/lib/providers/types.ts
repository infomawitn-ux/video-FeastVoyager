import type { ProviderId } from "../models";

/** واجهة موحّدة لكل المزودين — أي خطأ يُرمى كـ ProviderError ليُصنَّف لاحقًا */

export interface ProviderKey {
  id: string;
  provider: ProviderId;
  label: string;
  apiKey: string;
}

/** معطيات التوليد الموحّدة (تُرسل لأي مزود بعد التحويل لشكله الخاص) */
export interface GenerateInput {
  prompt: string;
  imageUrl?: string;
  aspectRatio?: string; // auto | 1:1 | 16:9 | ...
  resolution?: string; // للصور: 1K/2K/4K — للفيديو: 480p/720p/1080p
  background?: string; // للصور فقط: auto/transparent/opaque
  outputFormat?: string; // png/jpeg/webp/gif
  enableAudio?: boolean;
  duration?: number; // ثوانٍ للفيديو
}

export interface CreateTaskResult {
  providerTaskId: string;
}

export interface CheckResult {
  status: "processing" | "completed" | "failed";
  urls?: string[];
  error?: string;
  progress?: number; // 0..100
}

export interface ProviderAdapter {
  // مهمة غير متزامنة (نستخدمها للصور والفيديو معًا لتوحيد التدفق والبث)
  createTask(key: ProviderKey, providerModel: string, input: GenerateInput): Promise<CreateTaskResult>;
  // صور متزامنة إن كان المزود يدعمها (اختياري)
  createImageSync?(key: ProviderKey, providerModel: string, input: GenerateInput): Promise<{ urls: string[] }>;
  // استعلام حالة مهمة جارية
  checkTask(key: ProviderKey, providerTaskId: string): Promise<CheckResult>;
}

/** كل أخطاء المزودين تُرمى بهذا الشكل: { status, message } */
export class ProviderError extends Error {
  status: number | undefined;
  constructor(status: number | undefined, message: string) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
  }
}

/** fetch مع مهلة زمنية — انقطاع الشبكة/التايمآوت يرمى ProviderError بلا status (يصنَّف temporary) */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit & { timeoutMs?: number },
  context = "provider"
): Promise<Response> {
  const { timeoutMs = 30_000, ...rest } = init;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(
      undefined,
      `${context}: network error / timeout (${msg})`
    );
  } finally {
    clearTimeout(timer);
  }
}

/** رفع حدود حجم صورة inline (b64) عند الحاجة — لا ننزّل أي وسائط إلى سيرفرنا */
export const MAX_INLINE_RESULT_CHARS = 4_000_000;
