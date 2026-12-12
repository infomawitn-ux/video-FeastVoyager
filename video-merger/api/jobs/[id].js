/**
 * GET /api/jobs/<id>  — الحالة + التقدم (0-100) + الرابط عند الاكتمال.
 * DELETE /api/jobs/<id> — حذف فوري شامل (jobs + sources + source_chunks + output_chunks).
 * المعرف الديناميكي <id> يصل عبر req.query.id (Vercel يضعه تلقائيًا، وdev.js يحاكي ذلك).
 */
const db = require("../../lib/db");
const { json, errorJson, wrap } = require("../../lib/http");

function publicBase(req) {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

module.exports = wrap(async (req, res) => {
  const id = req.query.id;
  if (!id) return errorJson(res, 400, "معرّف المهمة مطلوب");

  const job = await db.getJob(id);
  if (!job) {
    return errorJson(res, 404, "المهمة غير موجودة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)");
  }

  if (req.method === "DELETE") {
    await db.deleteJobCompletely(id);
    return json(res, 200, { ok: true, deleted: id });
  }

  if (req.method !== "GET") {
    return errorJson(res, 405, "طريقة غير مسموحة");
  }

  const base = publicBase(req);
  return json(res, 200, {
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    videoUrl: job.status === "done" ? `${base}/api/jobs/${id}/video` : undefined,
    downloadUrl: job.status === "done" ? `${base}/api/jobs/${id}/video?download=1` : undefined,
    size: job.size,
    duration: job.duration,
    resolution: job.resolution,
    error: job.error || undefined,
    expiresAt: job.expiresAt,
    createdAt: job.createdAt,
  });
});
