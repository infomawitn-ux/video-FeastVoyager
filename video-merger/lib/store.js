/**
 * طبقة التخزين في Turso — كل Blob يُقسَّم إلى صفوف 2MB (حد HTTP في Turso)
 * ويُقرأ تدفقيًا بصفحات من 8 صفوف. تحقق شمولي عبر sha256 في الاختبارات.
 */
const crypto = require("crypto");
const { turso } = require("./db");
const { LIMITS } = require("./limits");

/** ضمان وجود الجداول قبل أي عملية تخزين مباشرة (الجداول تُنشأ عند أول وصول) */
async function ensureTables() {
  const db = require("./db");
  await db.ensureSchema();
}

/** كتابة buffer كأجزاء 2MB في جدول محدد */
async function writeBlob(table, idCol, id, columnSpec, buffer, onProgress) {
  const db = turso();
  const chunkSize = LIMITS.BLOB_CHUNK_BYTES;
  const totalChunks = Math.max(1, Math.ceil(buffer.length / chunkSize));
  for (let i = 0; i < totalChunks; i++) {
    const slice = buffer.subarray(i * chunkSize, (i + 1) * chunkSize);
    const args = columnSpec === "src"
      ? [id, onProgress.seq, i, new Uint8Array(slice)]
      : [id, i, new Uint8Array(slice)];
    const sql = columnSpec === "src"
      ? `INSERT OR REPLACE INTO source_chunks (job_id, seq, chunk, data) VALUES (?, ?, ?, ?)`
      : `INSERT OR REPLACE INTO output_chunks (job_id, chunk, data) VALUES (?, ?, ?)`;
    await db.execute({ sql, args });
    onProgress?.onRow?.(i + 1, totalChunks);
  }
  return totalChunks;
}

/** كتابة الناتج النهائي إلى output_chunks */
async function writeOutputBlob(jobId, buffer, onRow) {
  await ensureTables();
  return writeBlob("output_chunks", "job_id", jobId, "out", buffer, { onRow });
}

/** كتابة جزء مرفوع من المصدر (يُستدعى من /api/upload بجزء واحد) */
async function writeSourceChunk(jobId, seq, chunkIndex, data) {
  await ensureTables();
  await turso().execute({
    sql: `INSERT OR REPLACE INTO source_chunks (job_id, seq, chunk, data) VALUES (?, ?, ?, ?)`,
    args: [jobId, seq, chunkIndex, new Uint8Array(data)],
  });
}

/** قراءة Blobs تدفقيًا بصفحات 8 صفوف وتجميعها في Buffer واحد */
async function readBlob(table, whereCol, id, extraWhere = []) {
  const db = turso();
  const parts = [];
  let offset = 0;
  let total = 0;
  while (true) {
    const wheres = [`${whereCol} = ?`, ...extraWhere.map(() => "seq = ?")];
    const args = [id, ...extraWhere];
    const res = await db.execute({
      sql: `SELECT chunk, data FROM ${table} WHERE ${wheres.join(" AND ")} ORDER BY chunk ASC LIMIT ${LIMITS.READ_PAGE_ROWS} OFFSET ${offset}`,
      args,
    });
    if (res.rows.length === 0) break;
    for (const row of res.rows) {
      const data = row.data; // ArrayBuffer أو Uint8Array
      const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
      parts.push(u8);
      total += u8.length;
    }
    if (res.rows.length < LIMITS.READ_PAGE_ROWS) break;
    offset += LIMITS.READ_PAGE_ROWS;
  }
  const out = Buffer.concat(parts);
  return out;
}

/** قراءة مصدر مرفوع كاملًا (كل أجزاء seq معيّن مرتبة) */
async function readSourceBlob(jobId, seq) {
  await ensureTables();
  const db = turso();
  const parts = [];
  let offset = 0;
  while (true) {
    const res = await db.execute({
      sql: `SELECT chunk, data FROM source_chunks WHERE job_id = ? AND seq = ? ORDER BY chunk ASC LIMIT ${LIMITS.READ_PAGE_ROWS} OFFSET ${offset}`,
      args: [jobId, seq],
    });
    if (res.rows.length === 0) break;
    for (const row of res.rows) {
      const data = row.data;
      parts.push(data instanceof Uint8Array ? data : new Uint8Array(data));
    }
    if (res.rows.length < LIMITS.READ_PAGE_ROWS) break;
    offset += LIMITS.READ_PAGE_ROWS;
  }
  return Buffer.concat(parts);
}

/** الحصول على مجال بايتات من الناتج (للبث مع Range) — يقرأ الصفحات اللازمة فقط */
async function readOutputRange(jobId, start, end) {
  await ensureTables();
  const db = turso();
  const chunkSize = LIMITS.BLOB_CHUNK_BYTES;
  const firstChunk = Math.floor(start / chunkSize);
  const lastChunk = Math.floor(end / chunkSize);
  const parts = [];
  for (let c = firstChunk; c <= lastChunk; c++) {
    const res = await db.execute({
      sql: `SELECT data FROM output_chunks WHERE job_id = ? AND chunk = ?`,
      args: [jobId, c],
    });
    if (res.rows.length === 0) break; // أجزاء ناقصة — لا نرمي، البث يتوقف عند المتاح
    const u8 = res.rows[0].data instanceof Uint8Array ? res.rows[0].data : new Uint8Array(res.rows[0].data);
    // تقليم أول/آخر جزء حسب المدى المطلوب — الإحداثيات على الجزء الأصلي قبل أي تقليم
    let from = 0;
    let to = u8.length;
    if (c === firstChunk) from = start - c * chunkSize;
    if (c === lastChunk) to = Math.min(u8.length, end - c * chunkSize + 1);
    parts.push(Buffer.from(u8.subarray(from, to)));
  }
  return Buffer.concat(parts);
}

/** حجم الناتج الكلي (مجموع أطوال الأجزاء) */
async function outputSize(jobId) {
  await ensureTables();
  const db = turso();
  const res = await db.execute({
    sql: `SELECT length(data) AS len, COUNT(*) AS n, SUM(length(data)) AS total FROM output_chunks WHERE job_id = ?`,
    args: [jobId],
  });
  if (res.rows.length === 0) return 0;
  return Number(res.rows[0].total || 0);
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

module.exports = {
  writeOutputBlob,
  writeSourceChunk,
  readSourceBlob,
  readBlob,
  readOutputRange,
  outputSize,
  sha256,
};
