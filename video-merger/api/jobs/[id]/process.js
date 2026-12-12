/**
 * POST /api/jobs/<id>/process — تنفيذ الدمج كاملًا (متزامن):
 * ينزّل/يسحب المصادر ← يرمّز ← يحفظ الناتج في Turso، ويرجع مباشرة النتيجة.
 * المهمة قيد المعالجة فعله → 202. المصادر المرفوعة تُقرأ من source_chunks.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const db = require("../../../lib/db");
const store = require("../../../lib/store");
const { mergeVideos } = require("../../../lib/merge");
const { LIMITS } = require("../../../lib/limits");
const { json, errorJson, wrap } = require("../../../lib/http");

function publicBase(req) {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

module.exports = wrap(async (req, res) => {
  if (req.method !== "POST") {
    return errorJson(res, 405, "طريقة غير مسموحة — استخدم POST لتنفيذ الدمج");
  }
  const id = req.query.id;
  if (!id) return errorJson(res, 400, "معرّف المهمة مطلوب");

  // التنظيف الكسول عند كل دمج
  await db.cleanupExpired();

  const job = await db.getJob(id);
  if (!job) {
    return errorJson(res, 404, "المهمة غير موجودة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)");
  }
  if (job.status === "processing") {
    return json(res, 202, { status: "processing", progress: job.progress });
  }
  if (job.status === "done") {
    const base = publicBase(req);
    return json(res, 200, {
      status: "done",
      videoUrl: `${base}/api/jobs/${id}/video`,
      downloadUrl: `${base}/api/jobs/${id}/video?download=1`,
      size: job.size,
      duration: job.duration,
      resolution: job.resolution,
      expiresAt: job.expiresAt,
    });
  }
  if (job.status === "failed") {
    return errorJson(res, 409, `المهمة فشلت سابقًا: ${job.error || "بدون تفاصيل"}`);
  }

  // فحص اكتمال الملفات المرفوعة قبل البدء
  const fileSources = job.sources.map((s, seq) => ({ s, seq })).filter(({ s }) => s.kind === "file");
  if (job.status === "uploading") {
    for (const { s, seq } of fileSources) {
      const size = await store.outputSize(id); // نفس دالة الجمع لكن على output — نحتاج جمع source
      void size;
      const buf = await store.readSourceBlob(id, seq);
      if (buf.length === 0) {
        return errorJson(res, 409, `الملف ${seq + 1} (${s.name}) لم يكتمل رفعه بعد — ارفع كل الأجزاء أولًا`);
      }
    }
  }

  await db.updateJob(id, { status: "processing", progressExact: 1 });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "job-"));
  const localFiles = [];
  try {
    // سحب الملفات المرفوعة من القاعدة إلى /tmp (جزء من مرحلة 0-40 داخل mergeVideos للروابط)
    for (const { seq } of fileSources) {
      const buf = await store.readSourceBlob(id, seq);
      const dest = path.join(tmpDir, `uploaded-${seq}.bin`);
      fs.writeFileSync(dest, buf);
      localFiles.push({ seq, dest });
    }

    const sources = job.sources.map((s, seq) => {
      if (s.kind === "file") {
        const f = localFiles.find((x) => x.seq === seq);
        return { kind: "file", path: f.dest };
      }
      return { kind: "url", url: s.url };
    });

    const outputPath = path.join(tmpDir, "output.mp4");
    const result = await mergeVideos(sources, outputPath, (pct) => {
      // تحديث التقدم في القاعدة فورًا مع كل إشعار (0-40 سحب، 40-90 ترميز)
      void db.updateJob(id, { progress: pct });
    });

    // تخزين الناتج في Turso (90-100)
    await db.updateJob(id, { progressExact: 91 });
    const buffer = fs.readFileSync(outputPath);
    await store.writeOutputBlob(id, buffer, (i, total) => {
      void db.updateJob(id, { progressExact: 91 + Math.round((i / total) * 8) });
    });
    await db.updateJob(id, {
      status: "done",
      progressExact: 100,
      size: result.size,
      duration: result.duration,
      resolution: result.resolution,
    });

    // بعد نجاح الدمج احذف source_chunks — الناتج فقط هو المطلوب
    await db.turso().execute({
      sql: "DELETE FROM source_chunks WHERE job_id = ?",
      args: [id],
    });

    const base = publicBase(req);
    return json(res, 200, {
      status: "done",
      videoUrl: `${base}/api/jobs/${id}/video`,
      downloadUrl: `${base}/api/jobs/${id}/video?download=1`,
      size: result.size,
      duration: result.duration,
      resolution: result.resolution,
      expiresAt: job.expiresAt,
    });
  } catch (err) {
    // أي فشل = حالة واضحة برسالة عربية، وليس انهيارًا
    await db.updateJob(id, { status: "failed", error: err.message || "فشل الدمج" });
    throw err;
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});
