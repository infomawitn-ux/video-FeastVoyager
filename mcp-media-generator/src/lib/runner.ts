import { getTask, insertTask, updateTask, getKey, type TaskRow, type AttemptRecord, type KeyRow } from "./db";
import type { ModelDef, ProviderId } from "./models";
import { providerById, type GenerateInput, type ProviderKey } from "./providers";
import { classifyProviderError, isKeyOrBalanceMessage, WAITING_FOR_KEY_MESSAGE } from "./keys";
import { nowIso } from "./turso";

/** تحويل صف مفتاح من القاعدة إلى مفتاح مزود مطابق للواجهة */
function toProviderKey(k: KeyRow): ProviderKey {
  return { id: k.id, provider: k.provider as ProviderId, label: k.label, apiKey: k.apiKey };
}

/** تجمع المفاتيح غير المعطلة بهذا الترتيب التسلسلي الصارم (created_at ASC, id ASC) */
async function poolFor(providers: readonly string[]): Promise<ProviderKey[]> {
  const db = await import("./db");
  return (await db.getKeyPool([...providers])).map(toProviderKey);
}

/**
 * منسّق التوليد (runGeneration + refreshTask):
 * - التبديل التسلسلي الصارم: أول مفتاح أُضيف يُجرَّب أولًا ثم التالي…
 * - التبديل صامت تمامًا: العميل يرى «قيد المعالجة» فقط ولا يعلم بأي تبديل.
 * - المهمة التي تفشل على كل المفاتيح تبقى processing وتُعاد محاولتها مع كل get_task (تهدئة 45 ثانية).
 */

export type NotifyFn = (progress: number, total: number, message: string) => Promise<void> | void;

const POLL_INTERVAL_MS = 3_000; // استعلام الحالة كل 3 ثوانٍ
const RETRY_COOLDOWN_MS = 45_000; // تهدئة إعادة المحاولة على get_task
const EXPECTED_DURATION: Record<string, number> = { image: 60, video: 180 }; // لتقدير التقدم عند غيابه

interface AttemptContext {
  provider: string;
  key: ProviderKey;
}

/** تسجيل محاولة في attempts_json + تحديث عدّادات المفتاح دائمًا (نجاح أو فشل) */
async function recordAttempt(
  taskId: string,
  ctx: AttemptContext,
  ok: boolean,
  errorClass?: string,
  error?: string
): Promise<void> {
  const attempt: AttemptRecord = {
    provider: ctx.provider,
    keyId: ctx.key.id,
    keyLabel: ctx.key.label || ctx.key.provider,
    ok,
    ...(errorClass ? { errorClass } : {}),
    ...(error ? { error } : {}),
    at: nowIso(),
  };
  await updateTask(taskId, { appendAttempt: attempt });
  await import("./db").then((db) =>
    db.updateKey(ctx.key.id, {
      bumpUsage: true,
      bumpSuccess: ok ? true : undefined,
      bumpFail: ok ? undefined : true,
      lastUsedAt: nowIso(),
      lastCheckedAt: nowIso(),
      lastError: ok ? undefined : (error ?? "").slice(0, 500),
    })
  );
}

/** تعليم المفتاح حسب فئة الخطأ: disabled أو exhausted (يبقى في القاعدة) */
async function markKeyByClass(ctx: AttemptContext, errorClass: string, error: string): Promise<void> {
  const db = await import("./db");
  if (errorClass === "disabled") {
    await db.updateKey(ctx.key.id, { status: "disabled", lastError: error.slice(0, 500) });
  } else if (errorClass === "exhausted") {
    await db.updateKey(ctx.key.id, { status: "exhausted", lastError: error.slice(0, 500) });
  }
}

/** تقدير تقدم متجانس عند غياب رقم التقدم من المزود */
function estimateProgress(elapsedMs: number, type: string, last: number): number {
  const expected = (EXPECTED_DURATION[type] ?? 120) * 1000;
  const computed = Math.min(95, Math.round((elapsedMs / expected) * 90));
  return Math.max(last, computed);
}

/** نتيجة استعلام حالة واحد */
type PollOutcome =
  | { action: "keep"; progress?: number }
  | { action: "completed"; urls: string[] }
  | { action: "failed"; error: string } // فشل حقيقي (معطيات/سياسة)
  | { action: "failover"; reason: string }; // مشكلة مفتاح/رصيد/موديل → المفتاح التالي

/**
 * استعلام حالة واحد من المزود مع التصنيف — مشترك بين نافذة الانتظار و get_task
 */
async function pollOnce(
  task: TaskRow,
  modelDef: ModelDef,
  ctx: AttemptContext,
  providerTaskId: string
): Promise<PollOutcome> {
  const adapter = providerById(ctx.key.provider);
  let result: Awaited<ReturnType<typeof adapter.checkTask>>;
  try {
    result = await adapter.checkTask(ctx.key, providerTaskId);
  } catch (err) {
    const status = (err as { status?: number }).status;
    const message = err instanceof Error ? err.message : String(err);
    const errorClass = classifyProviderError(status, message);
    await recordAttempt(task.id, ctx, false, errorClass, message.slice(0, 300));
    if (errorClass === "disabled" || errorClass === "exhausted") {
      await markKeyByClass(ctx, errorClass, message);
      return { action: "failover", reason: message };
    }
    if (errorClass === "params") {
      return { action: "failed", error: message };
    }
    // provider أو temporary أو غير معروف: نستمر بالاستعلام (المهمة لا تتوقف)
    return { action: "keep" };
  }

  if (result.status === "completed" && result.urls && result.urls.length > 0) {
    await recordAttempt(task.id, ctx, true);
    return { action: "completed", urls: result.urls };
  }

  if (result.status === "failed") {
    const error = result.error ?? "فشل غير محدد لدى المزود";
    // فشل منتصف المهمة برسالة تطابق مشكلات مفتاح/رصيد → أعد الإنشاء على المفتاح التالي
    if (isKeyOrBalanceMessage(error)) {
      await recordAttempt(task.id, ctx, false, "key_or_balance", error.slice(0, 300));
      return { action: "failover", reason: error };
    }
    const errorClass = classifyProviderError(undefined, error);
    await recordAttempt(task.id, ctx, false, errorClass, error.slice(0, 300));
    if (errorClass === "disabled" || errorClass === "exhausted" || errorClass === "provider") {
      await markKeyByClass(ctx, errorClass, error);
      return { action: "failover", reason: error };
    }
    return { action: "failed", error };
  }

  return { action: "keep", progress: result.progress };
}

/**
 * إنشاء المهمة لدى المزود بالتجربة التسلسلية على المرشحين.
 * يعود بـ ctx + providerTaskId عند أول نجاح، أو failure نهائي عند خطأ معطيات،
 * أو null إذا فشل الجميع (تبقى المهمة processing).
 */
async function createOnPool(
  task: TaskRow,
  modelDef: ModelDef,
  input: GenerateInput,
  pool: ProviderKey[],
  startIndex: number
): Promise<{ ok: true; ctx: AttemptContext; providerTaskId: string } | { ok: false; fatal?: string } | null> {
  for (let i = startIndex; i < pool.length; i++) {
    const key = pool[i];
    const ctx: AttemptContext = { provider: key.provider, key };
    const providerModel = modelDef.providerModel[key.provider as keyof typeof modelDef.providerModel];
    // نربط المهمة بالمزود/المفتاح قبل النداء لتبقى قابلة للتتبع حتى لو انقطع الاتصال
    await updateTask(task.id, { provider: key.provider, keyId: key.id });
    try {
      const adapter = providerById(key.provider);
      const { providerTaskId } = await adapter.createTask(key, providerModel, input);
      await recordAttempt(task.id, ctx, true);
      await updateTask(task.id, { providerTaskId });
      return { ok: true, ctx, providerTaskId };
    } catch (err) {
      const status = (err as { status?: number }).status;
      const message = err instanceof Error ? err.message : String(err);
      const errorClass = classifyProviderError(status, message);
      await recordAttempt(task.id, ctx, false, errorClass, message.slice(0, 300));
      await markKeyByClass(ctx, errorClass, message);
      if (errorClass === "params") {
        // توقف فورًا — تبديل المفاتيح لن يحل خطأ معطيات
        await updateTask(task.id, { status: "failed", errorMessage: message.slice(0, 500) });
        return { ok: false, fatal: message };
      }
      // disabled / exhausted / provider / temporary → انتقل للمفتاح التالي فورًا
      continue;
    }
  }
  return null; // فشل على كل المفاتيح
}

export interface RunGenerationOptions {
  type: "image" | "video";
  modelDef: ModelDef;
  prompt: string;
  input: GenerateInput;
  waitSeconds: number;
  notify?: NotifyFn;
}

export interface RunResult {
  task?: TaskRow;
  noKeys?: boolean;
  fatalParams?: string;
}

/**
 * التدفق الكامل لأداة generate_image / generate_video:
 * تسجيل المهمة قبل أي نداء خارجي → تجربة المفاتيح بالترتيب → نافذة انتظار
 * ببث تقدم حي → فشل مفتاح/رصيد في المنتصف يعيد الإنشاء بنفس task_id.
 */
export async function runGeneration(opts: RunGenerationOptions): Promise<RunResult> {
  const { type, modelDef, prompt, input, waitSeconds, notify } = opts;
  const pool = await poolFor(modelDef.providers);
  if (pool.length === 0) return { noKeys: true };

  const taskId = crypto.randomUUID();
  let task = await insertTask({
    id: taskId,
    model: modelDef.canonical,
    type,
    prompt,
    params: { ...input, wait_seconds: waitSeconds },
  });

  const created = await createOnPool(task, modelDef, input, pool, 0);
  if (created === null) {
    // كل المفاتيح فشلت → تبقى processing برسالة داخلية فقط، لا تصل للعميل أبدًا
    task = (await updateTask(task.id, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
    return { task };
  }
  if (!created.ok) {
    return { task: (await getTask(task.id))!, fatalParams: created.fatal };
  }

  const { ctx, providerTaskId } = created;
  const startedAt = Date.now();
  const deadline = startedAt + waitSeconds * 1000;
  let lastProgress = 0;

  // نافذة الانتظار: استعلام كل 3 ثوانٍ مع بث تقدم
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    task = (await getTask(task.id))!;
    if (task.status === "completed" || task.status === "failed") return { task };

    const outcome = await pollOnce(task, modelDef, ctx, providerTaskId);

    if (outcome.action === "completed") {
      task = (await updateTask(task.id, {
        status: "completed",
        progress: 100,
        resultUrls: outcome.urls,
        errorMessage: null,
      }))!;
      await notify?.(100, 100, "اكتمل التوليد");
      return { task };
    }

    if (outcome.action === "failed") {
      // فشل حقيقي (انتهاك سياسة/معطيات) — يُعرض سببه للعميل بعد التنقية
      task = (await updateTask(task.id, { status: "failed", errorMessage: outcome.error.slice(0, 500) }))!;
      return { task };
    }

    if (outcome.action === "failover") {
      // فشل منتصف المهمة بسبب مفتاح/رصيد — نفس المهمة بنفس task_id على المفتاح التالي
      const next = await createOnPool(task, modelDef, input, pool, poolIndex(pool, ctx) + 1);
      if (next === null) {
        task = (await updateTask(task.id, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
        return { task };
      }
      if (!next.ok) return { task: (await getTask(task.id))!, fatalParams: next.fatal };
      // نجح الإنشاء على المفتاح التالي — نبدأ نافذة انتظار جديدة (من إجمالي الوقت المسموح)
      return await waitForCompletion(task.id, modelDef, next.ctx, next.providerTaskId, opts);
    }

    // keep — تحديث التقدم في القاعدة + بث إشعار
    const progress = outcome.progress ?? estimateProgress(Date.now() - startedAt, type, lastProgress);
    lastProgress = Math.max(lastProgress, progress);
    task = (await updateTask(task.id, { progress: lastProgress }))!;
    await notify?.(lastProgress, 100, `قيد التوليد… ${lastProgress}%`);
  }

  // انتهت النافذة والنتيجة لم تظهر → processing و task_id للعميل ليُكمل بالاستعلام
  task = (await getTask(task.id))!;
  return { task };
}

/** نافذة انتظار مستقلة (تُستخدم أيضًا بعد التبديل في المنتصف) */
async function waitForCompletion(
  taskId: string,
  modelDef: ModelDef,
  ctx: AttemptContext,
  providerTaskId: string,
  opts: RunGenerationOptions
): Promise<RunResult> {
  const deadline = Date.now() + opts.waitSeconds * 1000;
  let lastProgress = 0;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    let task = (await getTask(taskId))!;
    if (task.status === "completed" || task.status === "failed") return { task };
    const outcome = await pollOnce(task, modelDef, ctx, providerTaskId);
    if (outcome.action === "completed") {
      task = (await updateTask(taskId, {
        status: "completed",
        progress: 100,
        resultUrls: outcome.urls,
        errorMessage: null,
      }))!;
      await opts.notify?.(100, 100, "اكتمل التوليد");
      return { task };
    }
    if (outcome.action === "failed") {
      task = (await updateTask(taskId, { status: "failed", errorMessage: outcome.error.slice(0, 500) }))!;
      return { task };
    }
    if (outcome.action === "failover") {
      // تبديل إضافي: نعيد كامل منطق runGeneration بنفس المهمة (بدون إنشاء صف جديد)
      const pool = await poolFor(modelDef.providers);
      const next = await createOnPool(task, modelDef, opts.input, pool, poolIndex(pool, ctx) + 1);
      if (next === null) {
        task = (await updateTask(taskId, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
        return { task };
      }
      if (!next.ok) return { task: (await getTask(taskId))!, fatalParams: next.fatal };
      return await waitForCompletion(taskId, modelDef, next.ctx, next.providerTaskId, opts);
    }
    const progress = outcome.progress ?? estimateProgress(Date.now(), opts.type, lastProgress);
    lastProgress = Math.max(lastProgress, progress);
    await updateTask(taskId, { progress: lastProgress });
    await opts.notify?.(lastProgress, 100, `قيد التوليد… ${lastProgress}%`);
  }
  return { task: (await getTask(taskId))! };
}

/** موقع المفتاح الحالي في التجمع (لبدء المحاولة التالية بعده مباشرة) */
function poolIndex(pool: ProviderKey[], ctx: AttemptContext): number {
  const idx = pool.findIndex((k) => k.id === ctx.key.id);
  return idx >= 0 ? idx : -1;
}

/**
 * refreshTask — يُستدعى من get_task:
 * - تحديث حي من المزود للمهام الجارية (بنفس منطق التبديل وإعادة المحاولة)
 * - إعادة محاولة الإنشاء للمهام العالقة بلا مفتاح صالح (بتهدئة 45 ثانية)
 */
export async function refreshTask(task: TaskRow, notify?: NotifyFn): Promise<TaskRow> {
  if (task.status === "completed" || task.status === "failed") return task;
  if (task.type === "merge") return task; // الدمج يُحدَّث في merge-runner

  const db = await import("./db");
  // نعيد بناء تعريف الموديل من السجل عبر resolve
  const { resolveModel } = await import("./models");
  const resolved = resolveModel(task.model);
  if (!resolved) {
    return (await updateTask(task.id, {
      status: "failed",
      errorMessage: `موديل مجهول في سجل المهمة: ${task.model}`,
    }))!;
  }

  if (!task.providerTaskId || !task.keyId || !task.provider) {
    // مهمة عالقة بلا إنشاء ناجح — نعيد المحاولة بعد التهدئة
    const elapsed = Date.now() - new Date(task.updatedAt.replace(" ", "T")).getTime();
    if (elapsed < RETRY_COOLDOWN_MS) return task;
    const input = task.paramsJson
      ? (JSON.parse(task.paramsJson) as GenerateInput & { wait_seconds?: number })
      : { prompt: task.prompt };
    const { wait_seconds: _w, ...genInput } = input;
    const pool = await poolFor(resolved.providers);
    const created = await createOnPool(task, resolved, genInput, pool, 0);
    if (created === null) {
      return (await updateTask(task.id, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
    }
    if (!created.ok) return (await getTask(task.id))!;
    // نجح الإنشاء الآن — نحدّث من المزود فورًا ثم نعيد المهمة (العميل يواصل الاستعلام)
    const outcome = await pollOnce(task, resolved, created.ctx, created.providerTaskId);
    if (outcome.action === "completed") {
      return (await updateTask(task.id, {
        status: "completed",
        progress: 100,
        resultUrls: outcome.urls,
        errorMessage: null,
      }))!;
    }
    if (outcome.action === "failed") {
      return (await updateTask(task.id, { status: "failed", errorMessage: outcome.error.slice(0, 500) }))!;
    }
    return (await getTask(task.id))!;
  }

  // مهمة جارية عند مزود — حدّث حيًا بنفس منطق التبديل
  const keyRow = await db.getKey(task.keyId);
  if (!keyRow) {
    // المفتاح حُذف يدويًا أثناء المهمة → أنشئ على المفتاح التالي المتاح
    const pool = await poolFor(resolved.providers);
    const input = paramsToInput(task);
    const next = await createOnPool(task, resolved, input, pool, 0);
    if (next && next.ok) return (await getTask(task.id))!;
    return task;
  }

  const ctx: AttemptContext = { provider: keyRow.provider, key: toProviderKey(keyRow) };
  const outcome = await pollOnce(task, resolved, ctx, task.providerTaskId);

  if (outcome.action === "completed") {
    return (await updateTask(task.id, {
      status: "completed",
      progress: 100,
      resultUrls: outcome.urls,
      errorMessage: null,
    }))!;
  }
  if (outcome.action === "failed") {
    return (await updateTask(task.id, { status: "failed", errorMessage: outcome.error.slice(0, 500) }))!;
  }
  if (outcome.action === "failover") {
    const input = paramsToInput(task);
    const pool = await poolFor(resolved.providers);
    const next = await createOnPool(task, resolved, input, pool, poolIndex(pool, ctx) + 1);
    if (next === null) return (await updateTask(task.id, { errorMessage: WAITING_FOR_KEY_MESSAGE }))!;
    if (!next.ok) return (await getTask(task.id))!;
    // نافذة قصيرة بعد التبديل داخل get_task حتى لا يجيب السيرفر دون فحص جديد
    const waited = await waitForCompletion(task.id, resolved, next.ctx, next.providerTaskId, {
      type: task.type as "image" | "video",
      modelDef: resolved,
      prompt: task.prompt,
      input,
      waitSeconds: 10, // نافذة قصيرة كافية للصور السريعة دون تعليق get_task طويلًا
      notify,
    });
    return waited.task ?? task;
  }
  if (outcome.action === "keep" && outcome.progress !== undefined) {
    await updateTask(task.id, { progress: outcome.progress });
    await notify?.(outcome.progress, 100, `قيد التوليد… ${outcome.progress}%`);
  }
  return (await getTask(task.id))!;
}

/** استخراج معطيات التوليد الأصلية من params_json (لإعادة الإنشاء عند التبديل) */
function paramsToInput(task: TaskRow): GenerateInput {
  const p = JSON.parse(task.paramsJson || "{}") as Record<string, unknown>;
  return {
    prompt: (p.prompt as string) ?? task.prompt,
    imageUrl: p.imageUrl as string | undefined,
    aspectRatio: p.aspectRatio as string | undefined,
    resolution: p.resolution as string | undefined,
    background: p.background as string | undefined,
    outputFormat: p.outputFormat as string | undefined,
    enableAudio: p.enableAudio as boolean | undefined,
    duration: p.duration as number | undefined,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
