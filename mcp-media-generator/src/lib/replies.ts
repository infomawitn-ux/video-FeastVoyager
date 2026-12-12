import type { TaskRow } from "./db";
import { GENERIC_PROVIDER_FAILURE } from "./keys";

/**
 * صياغة الردود العربية للأدوات — كل رسائل الأدوات بالعربية
 * (المصطلحات التقنية وأسماء الأدوات تبقى بالإنجليزية).
 * القاعدة الذهبية: لا يرى نموذج الذكاء الاصطناعي أبدًا ذكرًا لمفاتيح أو رصيد.
 */

/** تنقية رسالة الخطأ قبل عرضها للعميل: أي ذكر لمفتاح/رصيد يُستبدل برسالة عامة */
export function sanitizeErrorForClient(message: string | null | undefined): string {
  if (!message) return GENERIC_PROVIDER_FAILURE;
  if (/insufficient|balance|credit|quota|402|401|unauthorized|forbidden|invalid api key|exhausted|充值|余额不足|مفتاح|رصيد/i.test(message)) {
    return GENERIC_PROVIDER_FAILURE;
  }
  return message;
}

function formatTaskCompleted(task: TaskRow): string {
  const urls = task.resultUrls ?? [];
  if (task.type === "image") {
    const url = urls[0] ?? "";
    return `✅ تم توليد الصورة بنجاح\n![image](${url})\nالرابط المباشر: ${url}`;
  }
  const lines = urls.map((u) => `- ${u}`).join("\n");
  if (task.type === "merge") {
    return `✅ تم دمج المقاطع بنجاح\nالرابط المباشر:\n${lines}\n⚠️ ملف الدمج يُحذف من خدمة الدمج بعد ~24 ساعة — شاهده/نزّله سريعًا.`;
  }
  return `✅ تم توليد الفيديو بنجاح\nالروابط المباشرة:\n${lines}`;
}

function formatTaskProcessing(task: TaskRow): string {
  const pct = task.progress > 0 ? ` (${task.progress}%)` : "";
  return `⏳ المهمة قيد المعالجة${pct} — task_id: ${task.id}\nتابع بـ get_task كل ~10 ثوانٍ حتى تكتمل.`;
}

/** الصياغة العربية الكاملة لحالة مهمة — تُستخدم في get_task وفي أدوات التوليد */
export function formatTaskReply(task: TaskRow): { text: string; isError: boolean } {
  if (task.status === "completed") {
    return { text: formatTaskCompleted(task), isError: false };
  }
  if (task.status === "failed") {
    return {
      text: `❌ فشلت المهمة: ${sanitizeErrorForClient(task.errorMessage)}`,
      isError: true,
    };
  }
  return { text: formatTaskProcessing(task), isError: false };
}

/** رد لا توجد مفاتيح — النص الموحّد حسب المواصفة */
export function noKeysReply(modelCanonical: string): { text: string; isError: boolean } {
  return {
    text: `❌ لا توجد مفاتيح نشطة لخدمة ${modelCanonical}. أضف مفتاحًا واحدًا على الأقل من واجهة الإدارة، ثم أعد المحاولة.`,
    isError: true,
  };
}

/** رد الدمج بأقل من مقطعين — مع تفاصيل كل معرّف فاشل إن وُجد */
export function mergeTooFewReply(details?: string): { text: string; isError: boolean } {
  return {
    text:
      "❌ الدمج يحتاج مقطعَين على الأقل. مرّر urls (روابط مباشرة) أو task_ids لمهام مكتملة." +
      (details ? `\n${details}` : ""),
    isError: true,
  };
}

/** رد تجاوز الحد الأقصى للمقاطع */
export function mergeTooManyReply(): { text: string; isError: boolean } {
  return {
    text: "❌ أقصى عدد مقاطع للدمج هو 10 (خدمة الدمج تقبل 10 مقاطع كحد أقصى).",
    isError: true,
  };
}

/** رد خطأ معطيات عام */
export function paramsErrorReply(message: string): { text: string; isError: boolean } {
  return { text: `❌ معطيات غير صالحة: ${message}`, isError: true };
}

/** رد مهمة غير موجودة */
export function taskNotFoundReply(taskId: string): { text: string; isError: boolean } {
  return { text: `❌ لا توجد مهمة بالمعرّف: ${taskId}`, isError: true };
}

/** صياغة list_media — أحدث الوسائط المخزنة بروابطها من الأحدث */
export function formatListMedia(tasks: TaskRow[], filter?: { type?: string; status?: string }): string {
  const typeLabels: Record<string, string> = { image: "صورة", video: "فيديو", merge: "دمج" };
  const statusLabels: Record<string, string> = {
    completed: "مكتملة",
    failed: "فاشلة",
    processing: "جارية",
    pending: "منتظرة",
  };
  const scope = [
    filter?.type ? `النوع=${typeLabels[filter.type] ?? filter.type}` : null,
    filter?.status ? `الحالة=${statusLabels[filter.status] ?? filter.status}` : null,
  ]
    .filter(Boolean)
    .join("، ");

  if (tasks.length === 0) {
    return `📋 لا توجد وسائط مخزنة${scope ? ` (${scope})` : ""} في قاعدة البيانات حتى الآن.`;
  }
  const lines = tasks.map((t) => {
    const urls = (t.resultUrls ?? []).join(" ، ");
    const date = t.createdAt.replace("T", " ").slice(0, 19);
    const head = `• [${typeLabels[t.type] ?? t.type}] ${statusLabels[t.status] ?? t.status} — ${date} — الموديل: ${t.model}`;
    const idLine = `  task_id: ${t.id}`;
    const urlLine = urls ? `\n  الروابط: ${urls}` : "";
    return `${head}\n${idLine}${urlLine}`;
  });
  return `📋 أحدث الوسائط المخزنة${scope ? ` (${scope})` : ""}:\n${lines.join("\n")}`;
}
