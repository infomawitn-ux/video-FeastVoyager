/**
 * نظام المفاتيح المتسلسل — قلب المشروع:
 * تصنيف الأخطاء الموحّد + إخفاء المفاتيح (maskKey) إلزامي في كل الاستجابات والسجلات.
 */

export type ErrorClass = "disabled" | "exhausted" | "provider" | "params" | "temporary";

/** إخفاء المفتاح: أول 7 أحرف + •••••••• + آخر 4 (القصيرة: أول 3 + ••••) */
export function maskKey(key: string): string {
  if (key.length <= 8) return key.slice(0, 3) + "••••";
  return key.slice(0, 7) + "••••••••" + key.slice(-4);
}

/** هل الرسالة تندرج تحت مشكلات مفتاح/رصيد؟ (تُستخدم لكشف فشل منتصف المهمة) */
const KEY_OR_BALANCE_PATTERN =
  /insufficient|balance|credit|quota|402|401|unauthorized|forbidden|invalid api key|exhausted|充值|余额不足/i;

export function isKeyOrBalanceMessage(message: string): boolean {
  return KEY_OR_BALANCE_PATTERN.test(message ?? "");
}

/**
 * تصنيف خطأ المزود حسب الجدول الموحّد:
 * - نفاد الرصيد يُفحص قبل 400 لأن بعض المزودين يرسله بحالة 400
 * - أي فئة غير معروفة تُعامل كـ temporary حتى لا نوقف المهمة أبدًا
 */
export function classifyProviderError(
  status: number | undefined,
  message: string
): ErrorClass {
  const m = (message ?? "").toLowerCase();

  // نفاد الرصيد: HTTP 402 أو كلمات الرصيد (قبل فحص 400)
  if (status === 402) return "exhausted";
  if (/insufficient|out of credits|no credit|充值|余额不足|billing/.test(m)) return "exhausted";
  if (/(quota|balance|credit|exhausted)/.test(m) && status !== 401 && status !== 403) {
    return "exhausted";
  }

  // مفتاح مرفوض: HTTP 401/403 أو رسائل المصادقة
  if (status === 401 || status === 403) return "disabled";
  if (/invalid api key|unauthorized|forbidden|authentication failed|invalid key/.test(m)) {
    return "disabled";
  }

  // الموديل غير مدعوم لدى هذا المزود
  if (
    /model not found|unsupported model|no available model|invalid model|unknown model/.test(m) &&
    [400, 404, 422].includes(status ?? 0)
  ) {
    return "provider";
  }

  // معطيات الطلب تالفة — تبديل المفاتيح لن يحلّها: توقف فورًا
  if ([400, 422].includes(status ?? 0)) return "params";

  // 429 / 5xx / انقطاع شبكة / timeout / abort — مؤقت
  if (status === 429 || (status !== undefined && status >= 500)) return "temporary";

  // الافتراضي: مؤقت (أخطاء شبكة بلا status، وأي شكل غير متوقع)
  return "temporary";
}

/** رسالة داخلية تُكتب في القاعدة فقط — لا تخرج للعميل أبدًا */
export const WAITING_FOR_KEY_MESSAGE = "بانتظار توفر مفتاح صالح…";

/** رسالة عامة تُعرض لنموذج الذكاء الاصطناعي بدل تفاصيل المفاتيح/الرصيد */
export const GENERIC_PROVIDER_FAILURE =
  "تعذّر تنفيذ الطلب لدى مزوّدي التوليد حاليًا — الخدمة ستواصل المحاولة تلقائيًا.";
