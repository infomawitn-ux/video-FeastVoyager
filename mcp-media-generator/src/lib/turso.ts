import { createClient, type Client } from "@libsql/client";

/**
 * طبقة قاعدة البيانات (Turso / libSQL عبر HTTP) — إلزامية للتوافق مع Vercel serverless
 * (لا ملفات SQLite محلية في الإنتاج). العميل واحد مشترك ويُخزَّن على globalThis
 * حتى لا يتكرر إنشاؤه عند إعادة التحميل الساخن في التطوير.
 */
const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;

/** هل ضُبطت متغيرات Turso؟ (يُستخدم في /api/health) */
export const tursoConfigured = Boolean(url && authToken);

const globalForTurso = globalThis as unknown as { __tursoClient?: Client };

export const turso: Client = (() => {
  if (!url || !authToken) {
    // رسالة واضحة بدل انهيار غامض — الفحص نفسه لا يرمي، فقط الاستعلامات
    throw new Error(
      "متغيرات البيئة TURSO_DATABASE_URL و TURSO_AUTH_TOKEN إلزامية — راجع .env.example"
    );
  }
  if (!globalForTurso.__tursoClient) {
    globalForTurso.__tursoClient = createClient({ url, authToken });
  }
  return globalForTurso.__tursoClient;
})();

let schemaReady = false;

/**
 * إنشاء الجداول عند أول وصول فقط (CREATE TABLE IF NOT EXISTS)
 * فلا حاجة لأداة migrations — آمن للاستدعاء المتكرر (فحص في الذاكرة).
 */
export async function ensureSchema(): Promise<void> {
  if (schemaReady) return;
  await turso.execute(
    `CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      provider TEXT,
      provider_task_id TEXT,
      key_id TEXT,
      model TEXT NOT NULL,
      type TEXT NOT NULL,
      prompt TEXT DEFAULT '',
      params_json TEXT DEFAULT '{}',
      status TEXT NOT NULL,
      progress INTEGER DEFAULT 0,
      result_urls_json TEXT,
      error_message TEXT,
      attempts_json TEXT DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      completed_at TEXT
    )`
  );
  await turso.execute(
    `CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      label TEXT DEFAULT '',
      api_key TEXT NOT NULL,
      status TEXT DEFAULT 'active',
      usage_count INTEGER DEFAULT 0,
      success_count INTEGER DEFAULT 0,
      fail_count INTEGER DEFAULT 0,
      last_used_at TEXT,
      last_checked_at TEXT,
      last_error TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`
  );
  schemaReady = true;
}

/** فحص جهوزية القاعدة — SELECT 1 */
export async function dbHealthy(): Promise<boolean> {
  try {
    await turso.execute("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

/** طابع زمني موحّد (ISO بالميلي ثانية) — مقارنات ترتيب دقيقة في ORDER BY */
export function nowIso(): string {
  return new Date().toISOString();
}
