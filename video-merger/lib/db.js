/**
 * طبقة قاعدة البيانات (Turso/libSQL عبر HTTP) — كل شيء يُخزَّن فيها:
 * بيانات المهام، أجزاء ملفات المصادر، والفيديو الناتج (Blobs). لا S3 ولا خدمات خارجية.
 */
const { createClient } = require("@libsql/client");

let client = null;
let schemaReady = null;

function turso() {
  if (!client) {
    const url = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;
    if (!url || !authToken) {
      throw new Error("متغيرا البيئة TURSO_DATABASE_URL و TURSO_AUTH_TOKEN إلزاميان");
    }
    client = createClient({ url, authToken });
  }
  return client;
}

async function ensureSchema() {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    const db = turso();
    await db.execute(`CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      status TEXT DEFAULT 'queued',
      progress INTEGER DEFAULT 0,
      sources_json TEXT DEFAULT '[]',
      error TEXT,
      size INTEGER,
      duration REAL,
      resolution TEXT,
      expires_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`);
    await db.execute(`CREATE TABLE IF NOT EXISTS sources (
      job_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      url TEXT,
      name TEXT,
      size INTEGER,
      mime TEXT,
      PRIMARY KEY (job_id, seq)
    )`);
    // أجزاء ملفات المصدر المرفوعة (2MB لكل صف — حد HTTP في Turso)
    await db.execute(`CREATE TABLE IF NOT EXISTS source_chunks (
      job_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      chunk INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (job_id, seq, chunk)
    )`);
    // أجزاء الفيديو الناتج
    await db.execute(`CREATE TABLE IF NOT EXISTS output_chunks (
      job_id TEXT NOT NULL,
      chunk INTEGER NOT NULL,
      data BLOB NOT NULL,
      PRIMARY KEY (job_id, chunk)
    )`);
  })();
  try {
    await schemaReady;
  } catch (err) {
    schemaReady = null; // نسمح بإعادة المحاولة عند فشل عابر
    throw err;
  }
  return schemaReady;
}

/** فحص الجهوزية — SELECT 1 */
async function dbHealthy() {
  try {
    await turso().execute("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function rowToJob(r) {
  let sources = [];
  try {
    sources = JSON.parse(r.sources_json || "[]");
  } catch {
    sources = [];
  }
  return {
    id: r.id,
    status: r.status,
    progress: Number(r.progress || 0),
    sources,
    error: r.error || null,
    size: r.size === null || r.size === undefined ? null : Number(r.size),
    duration: r.duration === null || r.duration === undefined ? null : Number(r.duration),
    resolution: r.resolution || null,
    expiresAt: r.expires_at || null,
    createdAt: r.created_at,
  };
}

/* ============================ عمليات المهام ============================ */

async function createJob({ id, status, sources, expiresAt }) {
  await ensureSchema();
  await turso().execute({
    sql: `INSERT INTO jobs (id, status, progress, sources_json, expires_at, created_at)
          VALUES (?, ?, 0, ?, ?, ?)`,
    args: [id, status || "queued", JSON.stringify(sources || []), expiresAt, nowIso()],
  });
  // تسجيل المصادر في جدول sources
  for (let i = 0; i < (sources || []).length; i++) {
    const s = sources[i];
    await turso().execute({
      sql: `INSERT INTO sources (job_id, seq, kind, url, name, size, mime) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: [id, i, s.kind, s.url ?? null, s.name ?? null, s.size ?? null, s.mime ?? null],
    });
  }
  return getJob(id);
}

async function getJob(id) {
  await ensureSchema();
  const res = await turso().execute({ sql: "SELECT * FROM jobs WHERE id = ?", args: [id] });
  return res.rows.length ? rowToJob(res.rows[0]) : null;
}

async function updateJob(id, patch) {
  await ensureSchema();
  const sets = [];
  const args = [];
  if (patch.status !== undefined) { sets.push("status = ?"); args.push(patch.status); }
  if (patch.progress !== undefined) {
    sets.push("progress = MAX(progress, ?)"); // التقدم لا يتراجع
    args.push(Math.max(0, Math.min(100, Math.round(patch.progress))));
  }
  if (patch.progressExact !== undefined) { sets.push("progress = ?"); args.push(patch.progressExact); }
  if (patch.error !== undefined) { sets.push("error = ?"); args.push(patch.error); }
  if (patch.size !== undefined) { sets.push("size = ?"); args.push(patch.size); }
  if (patch.duration !== undefined) { sets.push("duration = ?"); args.push(patch.duration); }
  if (patch.resolution !== undefined) { sets.push("resolution = ?"); args.push(patch.resolution); }
  if (sets.length === 0) return getJob(id);
  args.push(id);
  await turso().execute({ sql: `UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`, args });
  return getJob(id);
}

/** حذف شامل: jobs + sources + source_chunks + output_chunks في دفعة واحدة */
async function deleteJobCompletely(id) {
  await ensureSchema();
  await turso().batch(
    [
      { sql: "DELETE FROM jobs WHERE id = ?", args: [id] },
      { sql: "DELETE FROM sources WHERE job_id = ?", args: [id] },
      { sql: "DELETE FROM source_chunks WHERE job_id = ?", args: [id] },
      { sql: "DELETE FROM output_chunks WHERE job_id = ?", args: [id] },
    ],
    "write"
  );
}

/** التنظيف الكسول: حذف كل المهام المنتهية (+24 ساعة) وأجزائها */
async function cleanupExpired() {
  await ensureSchema();
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const res = await turso().execute({
    sql: "SELECT id FROM jobs WHERE expires_at < ?",
    args: [cutoff],
  });
  for (const row of res.rows) {
    await deleteJobCompletely(row.id);
  }
  return res.rows.length;
}

module.exports = {
  turso,
  ensureSchema,
  dbHealthy,
  nowIso,
  createJob,
  getJob,
  updateJob,
  deleteJobCompletely,
  cleanupExpired,
};
