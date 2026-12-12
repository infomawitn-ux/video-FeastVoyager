import { turso, ensureSchema, nowIso } from "./turso";
import type { InValue } from "@libsql/client";

/** أنواع الصفوف كما تُقرأ من القاعدة */
export type TaskType = "image" | "video" | "merge";
export type TaskStatus = "pending" | "processing" | "completed" | "failed";
export type KeyStatus = "active" | "exhausted" | "disabled";

export interface TaskRow {
  id: string;
  provider: string | null;
  providerTaskId: string | null;
  keyId: string | null;
  model: string;
  type: TaskType;
  prompt: string;
  paramsJson: string;
  status: TaskStatus;
  progress: number;
  resultUrls: string[] | null;
  errorMessage: string | null;
  attempts: AttemptRecord[];
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface AttemptRecord {
  provider: string;
  keyId: string;
  keyLabel: string;
  ok: boolean;
  errorClass?: string;
  error?: string;
  at: string;
}

export interface KeyRow {
  id: string;
  provider: string;
  label: string;
  apiKey: string;
  status: KeyStatus;
  usageCount: number;
  successCount: number;
  failCount: number;
  lastUsedAt: string | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  createdAt: string;
}

/* ============================ أدوات مساعدة ============================ */

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function rowToTask(r: Record<string, unknown>): TaskRow {
  return {
    id: String(r.id),
    provider: (r.provider as string) ?? null,
    providerTaskId: (r.provider_task_id as string) ?? null,
    keyId: (r.key_id as string) ?? null,
    model: String(r.model ?? ""),
    type: r.type as TaskType,
    prompt: String(r.prompt ?? ""),
    paramsJson: String(r.params_json ?? "{}"),
    status: r.status as TaskStatus,
    progress: Number(r.progress ?? 0),
    resultUrls: parseJson<string[] | null>(r.result_urls_json as string, null),
    errorMessage: (r.error_message as string) ?? null,
    attempts: parseJson<AttemptRecord[]>(r.attempts_json as string, []),
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    completedAt: (r.completed_at as string) ?? null,
  };
}

function rowToKey(r: Record<string, unknown>): KeyRow {
  return {
    id: String(r.id),
    provider: String(r.provider),
    label: String(r.label ?? ""),
    apiKey: String(r.api_key),
    status: (r.status as KeyStatus) ?? "active",
    usageCount: Number(r.usage_count ?? 0),
    successCount: Number(r.success_count ?? 0),
    failCount: Number(r.fail_count ?? 0),
    lastUsedAt: (r.last_used_at as string) ?? null,
    lastCheckedAt: (r.last_checked_at as string) ?? null,
    lastError: (r.last_error as string) ?? null,
    createdAt: String(r.created_at ?? ""),
  };
}

/** قراءة صف واحد عبر SELECT وربط معاملات آمن */
async function queryOne(sql: string, args: InValue[] = []): Promise<Record<string, unknown> | null> {
  const res = await turso.execute({ sql, args });
  if (res.rows.length === 0) return null;
  return res.rows[0] as unknown as Record<string, unknown>;
}

/* ============================ عمليات المهام ============================ */

export async function insertTask(task: {
  id: string;
  provider?: string;
  providerTaskId?: string;
  keyId?: string;
  model: string;
  type: TaskType;
  prompt?: string;
  params?: Record<string, unknown>;
}): Promise<TaskRow> {
  await ensureSchema();
  const now = nowIso();
  // تُسجَّل المهمة قبل أي نداء خارجي — حتى لو انقطع الاتصال تبقى قابلة للتتبع
  await turso.execute({
    sql: `INSERT INTO tasks (id, provider, provider_task_id, key_id, model, type, prompt, params_json, status, progress, attempts_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing', 0, '[]', ?, ?)`,
    args: [
      task.id,
      task.provider ?? null,
      task.providerTaskId ?? null,
      task.keyId ?? null,
      task.model,
      task.type,
      task.prompt ?? "",
      JSON.stringify(task.params ?? {}),
      now,
      now,
    ],
  });
  const row = await queryOne("SELECT * FROM tasks WHERE id = ?", [task.id]);
  return rowToTask(row!);
}

export async function getTask(id: string): Promise<TaskRow | null> {
  await ensureSchema();
  const row = await queryOne("SELECT * FROM tasks WHERE id = ?", [id]);
  return row ? rowToTask(row) : null;
}

/** تحديث جزئي (patch) — يضيف محاولة إلى attempts ويضبط completed_at تلقائيًا عند الاكتمال */
export async function updateTask(
  id: string,
  patch: {
    provider?: string;
    providerTaskId?: string | null;
    keyId?: string | null;
    status?: TaskStatus;
    progress?: number;
    resultUrls?: string[] | null;
    errorMessage?: string | null;
    appendAttempt?: AttemptRecord;
    paramsJson?: string;
  }
): Promise<TaskRow | null> {
  await ensureSchema();
  const sets: string[] = [];
  const args: InValue[] = [];

  if (patch.provider !== undefined) { sets.push("provider = ?"); args.push(patch.provider); }
  if (patch.providerTaskId !== undefined) { sets.push("provider_task_id = ?"); args.push(patch.providerTaskId); }
  if (patch.keyId !== undefined) { sets.push("key_id = ?"); args.push(patch.keyId); }
  if (patch.status !== undefined) { sets.push("status = ?"); args.push(patch.status); }
  if (patch.progress !== undefined) { sets.push("progress = ?"); args.push(Math.max(0, Math.min(100, Math.round(patch.progress)))); }
  if (patch.resultUrls !== undefined) { sets.push("result_urls_json = ?"); args.push(patch.resultUrls === null ? null : JSON.stringify(patch.resultUrls)); }
  if (patch.errorMessage !== undefined) { sets.push("error_message = ?"); args.push(patch.errorMessage); }
  if (patch.paramsJson !== undefined) { sets.push("params_json = ?"); args.push(patch.paramsJson); }

  if (patch.appendAttempt) {
    // نضيف السجل الجديد إلى attempts_json من جهة قاعدة البيانات لتفادي سباقات الكتابة
    const current = await queryOne("SELECT attempts_json FROM tasks WHERE id = ?", [id]);
    const list = parseJson<AttemptRecord[]>(current?.attempts_json as string, []);
    list.push(patch.appendAttempt);
    sets.push("attempts_json = ?");
    args.push(JSON.stringify(list));
  }

  if (patch.status === "completed") {
    sets.push("completed_at = COALESCE(completed_at, ?)");
    args.push(nowIso());
  }

  sets.push("updated_at = ?");
  args.push(nowIso());
  args.push(id);

  await turso.execute({ sql: `UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`, args });
  return getTask(id);
}

export async function listRecentTasks(
  limit: number,
  filter?: { type?: TaskType; status?: TaskStatus }
): Promise<TaskRow[]> {
  await ensureSchema();
  const where: string[] = [];
  const args: InValue[] = [];
  if (filter?.type) { where.push("type = ?"); args.push(filter.type); }
  if (filter?.status) { where.push("status = ?"); args.push(filter.status); }
  const sql = `SELECT * FROM tasks ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY created_at DESC, id DESC LIMIT ?`;
  args.push(limit);
  const res = await turso.execute({ sql, args });
  return res.rows.map((r) => rowToTask(r as unknown as Record<string, unknown>));
}

export async function deleteTask(id: string): Promise<void> {
  await ensureSchema();
  await turso.execute({ sql: "DELETE FROM tasks WHERE id = ?", args: [id] });
}

export async function taskStats(): Promise<{
  total: number; completed: number; failed: number; processing: number;
}> {
  await ensureSchema();
  const row = await queryOne(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN status = 'processing' OR status = 'pending' THEN 1 ELSE 0 END) AS processing
     FROM tasks`
  );
  return {
    total: Number(row?.total ?? 0),
    completed: Number(row?.completed ?? 0),
    failed: Number(row?.failed ?? 0),
    processing: Number(row?.processing ?? 0),
  };
}

/* ============================ عمليات المفاتيح ============================ */

export async function listKeys(): Promise<KeyRow[]> {
  await ensureSchema();
  const res = await turso.execute("SELECT * FROM api_keys ORDER BY created_at ASC, id ASC");
  return res.rows.map((r) => rowToKey(r as unknown as Record<string, unknown>));
}

export async function getKey(id: string): Promise<KeyRow | null> {
  await ensureSchema();
  const row = await queryOne("SELECT * FROM api_keys WHERE id = ?", [id]);
  return row ? rowToKey(row) : null;
}

/**
 * تجمع المفاتيح غير المعطلة لهذه المزودات بالترتيب التسلسلي الصارم:
 * أول مفتاح أُضيف يُجرَّب أولًا (created_at ASC, id ASC) — ليس round-robin.
 * المستنزف (exhausted) يبقى في القائمة؛ الاستثناء الوحيد هو disabled اليدوي.
 */
export async function getKeyPool(providers: string[]): Promise<KeyRow[]> {
  await ensureSchema();
  const placeholders = providers.map(() => "?").join(", ");
  const res = await turso.execute({
    sql: `SELECT * FROM api_keys
          WHERE status != 'disabled' AND provider IN (${placeholders})
          ORDER BY created_at ASC, id ASC`,
    args: providers,
  });
  return res.rows.map((r) => rowToKey(r as unknown as Record<string, unknown>));
}

export async function insertKey(input: {
  provider: string;
  label?: string;
  apiKey: string;
}): Promise<KeyRow> {
  await ensureSchema();
  const id = crypto.randomUUID();
  // ندخل created_at صراحةً بدقة ميلي ثانية حتى يبقى الترتيب التسلسلي حاسمًا
  await turso.execute({
    sql: `INSERT INTO api_keys (id, provider, label, api_key, status, created_at)
          VALUES (?, ?, ?, ?, 'active', ?)`,
    args: [id, input.provider, input.label ?? "", input.apiKey, nowIso()],
  });
  return (await getKey(id))!;
}

export async function updateKey(
  id: string,
  patch: Partial<Pick<KeyRow, "status" | "lastError" | "lastUsedAt" | "lastCheckedAt" | "label">> & {
    bumpUsage?: boolean;
    bumpSuccess?: boolean;
    bumpFail?: boolean;
  }
): Promise<KeyRow | null> {
  await ensureSchema();
  const sets: string[] = [];
  const args: InValue[] = [];
  if (patch.status !== undefined) { sets.push("status = ?"); args.push(patch.status); }
  if (patch.lastError !== undefined) { sets.push("last_error = ?"); args.push(patch.lastError); }
  if (patch.lastUsedAt !== undefined) { sets.push("last_used_at = ?"); args.push(patch.lastUsedAt); }
  if (patch.lastCheckedAt !== undefined) { sets.push("last_checked_at = ?"); args.push(patch.lastCheckedAt); }
  if (patch.label !== undefined) { sets.push("label = ?"); args.push(patch.label); }
  if (patch.bumpUsage) { sets.push("usage_count = usage_count + 1"); }
  if (patch.bumpSuccess) { sets.push("success_count = success_count + 1"); }
  if (patch.bumpFail) { sets.push("fail_count = fail_count + 1"); }
  if (sets.length === 0) return getKey(id);
  args.push(id);
  await turso.execute({ sql: `UPDATE api_keys SET ${sets.join(", ")} WHERE id = ?`, args });
  return getKey(id);
}

export async function deleteKey(id: string): Promise<void> {
  await ensureSchema();
  await turso.execute({ sql: "DELETE FROM api_keys WHERE id = ?", args: [id] });
}

/** رفض التكرار: نفس نص المفتاح لنفس المزود موجود مسبقًا؟ */
export async function keyExists(provider: string, apiKey: string): Promise<boolean> {
  await ensureSchema();
  const row = await queryOne(
    "SELECT id FROM api_keys WHERE provider = ? AND api_key = ? LIMIT 1",
    [provider, apiKey]
  );
  return Boolean(row);
}
