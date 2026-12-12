/**
 * POST /api/upload?job=<id>&seq=<n>&chunk=<k> — رفع أجزاء الملفات (ثنائي ≤4MB).
 * Content-Type: application/octet-stream. رفض 413 لتجاوز الحجم و409 لحالة غير مناسبة.
 */
const db = require("../lib/db");
const store = require("../lib/store");
const { LIMITS } = require("../lib/limits");
const { json, errorJson, wrap, readBody } = require("../lib/http");

module.exports = wrap(async (req, res) => {
  if (req.method !== "POST") {
    return errorJson(res, 405, "طريقة غير مسموحة — استخدم POST لرفع الأجزاء");
  }
  const jobId = req.query.job;
  const seq = Number(req.query.seq);
  const chunk = Number(req.query.chunk ?? 0);
  if (!jobId || !Number.isInteger(seq) || seq < 0 || !Number.isInteger(chunk) || chunk < 0) {
    return errorJson(res, 400, "معطيات الرفع غير مكتملة — job و seq و chunk مطلوبة");
  }

  const job = await db.getJob(jobId);
  if (!job) {
    return errorJson(res, 404, "المهمة غير موجودة");
  }
  if (job.status !== "uploading") {
    return errorJson(res, 409, `المهمة ليست في حالة الرفع — الحالة الحالية: ${job.status}`);
  }
  if (seq >= job.sources.length) {
    return errorJson(res, 400, `رقم المصدر ${seq} خارج النطاق (عدد المصادر: ${job.sources.length})`);
  }

  const body = await readBody(req, LIMITS.UPLOAD_CHUNK_BYTES);
  if (body.length === 0) {
    return errorJson(res, 400, "جسم الطلب فارغ — أرسل البيانات الثنائية للجزء");
  }

  await store.writeSourceChunk(jobId, seq, chunk, body);
  return json(res, 201, { ok: true, job: jobId, seq, chunk, received: body.length });
});
