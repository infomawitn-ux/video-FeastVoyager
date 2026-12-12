import { getTask, insertTask, updateTask, type TaskRow } from "./db";
import { MERGE_MODEL } from "./models";
import {
  createMergeJob,
  getMergeJob,
  processMergeJob,
  resolveMergerResultUrl,
  MergerError,
  type MergerJobInfo,
} from "./merger";
import { WAITING_FOR_KEY_MESSAGE } from "./keys";
import { nowIso } from "./turso";

/**
 * تدفق runMerge وقواعده (قسم 7.3):
 * - تحقق صارم: ≥2 مقاطع، ≤10، كلها http/https مباشرة وعامة.
 * - تسجيل مهمة type=merge في Turso أولًا.
 * - POST /api/jobs ثم إطلاق process خلفيًا وبمرة واحدة فقط (قفل في الذاكرة).
 * - أخطاء HTTP المعلنة من الخدمة = فشل حتمي فوري؛ أخطاء شبكتنا = مؤقتة تستمر بالاستعلام.
 */

/** قفل بالذاكرة حتى لا يتزامن تنفيذ process مع get_task */
const processInFlight = new Set<string>();

export interface NotifyFn {
  (progress: number, total: number, message: string): Promise<void> | void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RETRY_COOLDOWN_MS = 45_000;

function isPublicHttpUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    // نرفض العناوين غير العامة (localhost / نطاقات داخلية / عناوين IP خاصة)
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0)/.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    if (/^\[?::1\]?$/.test(host) || host === "[::1]") return false;
    return true;
  } catch {
    return false;
  }
}

/** حلّ روابط task_ids (مهام فيديو مكتملة) بالترتيب مع تفاصيل الفاشلة */
async function resolveTaskIds(taskIds: string[]): Promise<{ urls: string[]; failed: string[] }> {
  const urls: string[] = [];
  const failed: string[] = [];
  for (const id of taskIds) {
    const t = await getTask(id);
    if (!t) {
      failed.push(`task_id غير موجود: ${id}`);
      continue;
    }
    if (t.type !== "video") {
      failed.push(`المهمة ليست فيديو (${t.type}): ${id}`);
      continue;
    }
    if (t.status !== "completed" || !t.resultUrls || t.resultUrls.length === 0) {
      failed.push(`المهمة غير مكتملة بعد (${t.status}): ${id}`);
      continue;
    }
    urls.push(t.resultUrls[0]);
  }
  return { urls, failed };
}

export interface MergeParams {
  urls?: string[];
  taskIds?: string[];
  waitSeconds: number;
  notify?: NotifyFn;
}

export type MergeResult =
  | { task: TaskRow }
  | { errorText: string; isError: true };

/**
 * تشغيل عملية الدمج كاملة: التحقق → التسجيل → الإنشاء → process خلفيًا → نافذة انتظار ببث تقدم.
 */
export async function runMerge(params: MergeParams): Promise<MergeResult> {
  const taskIds = params.taskIds ?? [];
  const directUrls = params.urls ?? [];

  // الترتيب: روابط task_ids أولًا ثم urls المباشرة بنفس ترتيبها
  const { urls: resolvedUrls, failed } = await resolveTaskIds(taskIds);
  const all = [...resolvedUrls, ...directUrls];

  if (all.length < 2) {
    const details = failed.length ? `\nتفاصيل المعرّفات غير الصالحة:\n- ${failed.join("\n- ")}` : "";
    return {
      errorText:
        "❌ الدمج يحتاج مقطعَين على الأقل. مرّر urls (روابط مباشرة) أو task_ids لمهام مكتملة." + details,
      isError: true,
    };
  }
  if (all.length > 10) {
    return { errorText: "❌ أقصى عدد مقاطع للدمج هو 10 (خدمة الدمج تقبل 10 مقاطع كحد أقصى).", isError: true };
  }
  const bad = all.filter((u) => !isPublicHttpUrl(u));
  if (bad.length > 0) {
    return {
      errorText: `❌ يجب أن تكون كل الروابط http/https مباشرة وعامة. روابط غير صالحة:\n- ${bad.join("\n- ")}`,
      isError: true,
    };
  }

  // تسجيل المهمة في Turso أولًا
  const taskId = crypto.randomUUID();
  let task = await insertTask({
    id: taskId,
    provider: "merger",
    model: MERGE_MODEL,
    type: "merge",
    prompt: `دمج ${all.length} مقاطع`,
    params: { urls: all, taskIds, wait_seconds: params.waitSeconds, processStarted: false },
  });

  // إنشاء مهمة الدمج لدى الخدمة
  try {
    const job = await createMergeJob(all);
    task = (await updateTask(task.id, { providerTaskId: job.jobId, progress: 5 }))!;
  } catch (err) {
    if (err instanceof MergerError && err.status !== undefined) {
      // خطأ معلن من الخدمة عند الإنشاء → فشل حتمي
      return (await failMerge(task, err.message)) as MergeResult;
    }
    // خطأ شبكتنا → المهمة تبقى processing وتُعاد المحاولة مع get_task
    task = (await updateTask(task.id, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
    return { task };
  }

  // إطلاق process خلفيًا وبمرة واحدة فقط
  fireProcessIfNeeded(task.id);

  // نافذة الانتظار الافتراضية 60 ثانية: استعلام كل 3 ثوانٍ مع بث تقدم وتحديث القاعدة فورًا
  return await waitForMergeWindow(task.id, params.waitSeconds, params.notify);
}

/** إطلاق POST .../process مرة واحدة فقط — محمي بقفل الذاكرة + علم دائم في params_json */
export function fireProcessIfNeeded(taskId: string): void {
  void (async () => {
    const db = await import("./db");
    const task = await db.getTask(taskId);
    if (!task || task.status !== "processing" || !task.providerTaskId) return;
    const params = JSON.parse(task.paramsJson || "{}") as Record<string, unknown>;
    if (params.processStarted === true) return; // نفّذته مسبقًا — مرة واحدة فقط
    if (processInFlight.has(taskId)) return; // قفل التزامن مع get_task
    processInFlight.add(taskId);
    await updateTask(taskId, {
      paramsJson: JSON.stringify({ ...params, processStarted: true }),
    });
    try {
      const info = await processMergeJob(task.providerTaskId);
      if (info.status === "done") {
        await updateTask(taskId, {
          status: "completed",
          progress: 100,
          resultUrls: [resolveMergerResultUrl(info)],
          errorMessage: null,
        });
        return;
      }
      await updateTask(taskId, { progress: info.progress });
    } catch (err) {
      if (err instanceof MergerError && err.status !== undefined) {
        // فشل حتمي نهائي — لا إعادة محاولة (مثل مصدر يرفض التحميل)
        await updateTask(taskId, { status: "failed", errorMessage: `فشل الدمج نهائيًا: ${err.message}` });
      }
      // أخطاء الشبكة: نتجاهل — الاستعلام الحي سيستمر عبر get_task
    } finally {
      processInFlight.delete(taskId);
    }
  })();
}

/** نافذة انتظار الدمج: استعلام كل 3 ثوانٍ، تحديث الحالة في Turso فورًا كل مرة */
async function waitForMergeWindow(
  taskId: string,
  waitSeconds: number,
  notify?: NotifyFn
): Promise<MergeResult> {
  const deadline = Date.now() + waitSeconds * 1000;
  while (Date.now() < deadline) {
    await sleep(3_000);
    const task = (await getTask(taskId))!;
    if (task.status === "completed") return { task };
    if (task.status === "failed") return { task };

    const info = await queryMergeJob(task);
    if (!info) continue; // خطأ شبكة مؤقت — نستمر حتى انتهاء النافذة

    if (info.status === "done") {
      const updated = (await updateTask(taskId, {
        status: "completed",
        progress: 100,
        resultUrls: [resolveMergerResultUrl(info)],
        errorMessage: null,
      }))!;
      await notify?.(100, 100, "اكتمل الدمج");
      return { task: updated };
    }
    if (info.status === "failed") {
      const updated = (await updateTask(taskId, {
        status: "failed",
        errorMessage: `فشل الدمج نهائيًا: ${info.error ?? "خطأ معلن من خدمة الدمج"}`,
      }))!;
      return { task: updated };
    }
    await updateTask(taskId, { progress: info.progress });
    await notify?.(info.progress, 100, `قيد الدمج… ${info.progress}%`);
  }
  return { task: (await getTask(taskId))! };
}

/** استعلام GET /api/jobs/{id} — يفرّق بين خطأ الخدمة الحتمي وخطأ شبكتنا المؤقت */
async function queryMergeJob(task: TaskRow): Promise<MergerJobInfo | null> {
  if (!task.providerTaskId) return null;
  try {
    return await getMergeJob(task.providerTaskId);
  } catch (err) {
    if (err instanceof MergerError && err.status !== undefined) {
      if (err.status === 404) {
        // فشل نهائي: المهمة حُذفت أو انتهت صلاحيتها بعد 24 ساعة
        await updateTask(task.id, {
          status: "failed",
          errorMessage: "مهمة الدمج غير موجودة في الخدمة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)",
        });
      } else {
        // أي خطأ HTTP معلن آخر = فشل حتمي فوري — لا إعادة محاولة
        await updateTask(task.id, { status: "failed", errorMessage: `فشل الدمج نهائيًا: ${err.message}` });
      }
      return null;
    }
    // خطأ شبكتنا (timeout/fetch) = مؤقت → استمر بالاستعلام
    return null;
  }
}

async function failMerge(task: TaskRow, message: string): Promise<{ task: TaskRow; isError?: undefined }> {
  const updated = (await updateTask(task.id, {
    status: "failed",
    errorMessage: `فشل الدمج نهائيًا: ${message}`,
  }))!;
  return { task: updated };
}

/**
 * refreshMergeTask — يُستدعى من get_task لمهام الدمج:
 * إن كانت processing ولم يُنفَّذ process بعد فنفّذه الآن؛ و404 → فشل نهائي.
 */
export async function refreshMergeTask(task: TaskRow, notify?: NotifyFn): Promise<TaskRow> {
  if (task.status !== "processing") return task;

  if (!task.providerTaskId) {
    // لم يكتمل الإنشاء (خطأ شبكة سابق) — نعيد المحاولة بعد التهدئة
    const elapsed = Date.now() - new Date(task.updatedAt.replace(" ", "T")).getTime();
    if (elapsed < RETRY_COOLDOWN_MS) return task;
    const params = JSON.parse(task.paramsJson || "{}") as { urls?: string[] };
    if (!params.urls || params.urls.length < 2) {
      return (await updateTask(task.id, {
        status: "failed",
        errorMessage: "معطيات الدمج مفقودة في سجل المهمة",
      }))!;
    }
    try {
      const job = await createMergeJob(params.urls);
      await updateTask(task.id, { providerTaskId: job.jobId, progress: 5 });
    } catch (err) {
      if (err instanceof MergerError && err.status !== undefined) {
        return (await failMerge(task, err.message)).task;
      }
      return task; // شبكة — ننتظر استعلامًا لاحقًا
    }
  }

  fireProcessIfNeeded(task.id);

  const taskAfter = (await getTask(task.id))!;
  if (taskAfter.status !== "processing") return taskAfter;

  const info = await queryMergeJob(taskAfter);
  if (!info) {
    const latest = (await getTask(task.id))!;
    return latest;
  }

  if (info.status === "done") {
    return (await updateTask(task.id, {
      status: "completed",
      progress: 100,
      resultUrls: [resolveMergerResultUrl(info)],
      errorMessage: null,
    }))!;
  }
  if (info.status === "failed") {
    return (await updateTask(task.id, {
      status: "failed",
      errorMessage: `فشل الدمج نهائيًا: ${info.error ?? "خطأ معلن من خدمة الدمج"}`,
    }))!;
  }

  await updateTask(task.id, { progress: info.progress });
  await notify?.(info.progress, 100, `قيد الدمج… ${info.progress}%`);
  return (await getTask(task.id))!;
}

/** طابع للمحاولات — يُستخدم عند تسجيل استعلامات الدمج الفاشلة في السجل */
export function mergeAttemptRecord(ok: boolean, error?: string) {
  return { provider: "merger", keyId: "", keyLabel: "merger", ok, errorClass: ok ? undefined : "merger", error, at: nowIso() };
}
