/**
 * GET /api/jobs/<id>/video — بث الناتج بدعم Range (استجابة 206 + Content-Range)
 * ليعمل التقديم/الترجيع في المشغل، و?download=1 للتحميل المباشر.
 * الأجزاء تُقرأ من Turso بالصفحات اللازمة فقط مع تقليم أول/آخر جزء حسب المدى.
 */
const db = require("../../../lib/db");
const store = require("../../../lib/store");
const { LIMITS } = require("../../../lib/limits");
const { errorJson, wrap } = require("../../../lib/http");

module.exports = wrap(async (req, res) => {
  if (req.method !== "GET") {
    return errorJson(res, 405, "طريقة غير مسموحة");
  }
  const id = req.query.id;
  if (!id) return errorJson(res, 400, "معرّف المهمة مطلوب");

  const job = await db.getJob(id);
  if (!job) {
    return errorJson(res, 404, "المهمة غير موجودة (حُذفت أو انتهت صلاحيتها بعد 24 ساعة)");
  }
  if (job.status !== "done") {
    return errorJson(res, 409, `الفيديو غير جاهز بعد — الحالة الحالية: ${job.status}`);
  }

  const total = job.size && job.size > 0 ? job.size : await store.outputSize(id);
  if (total === 0) {
    return errorJson(res, 404, "لا يوجد ناتج مخزن لهذه المهمة");
  }

  // تحليل ترويسة Range: bytes=start-end
  const rangeHeader = req.headers.range;
  let start = 0;
  let end = total - 1;
  let partial = false;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader).trim());
    if (!m) {
      res.setHeader("Content-Range", `bytes */${total}`);
      return errorJson(res, 416, "مدى Range غير صالح");
    }
    if (m[1] === "" && m[2] === "") {
      start = 0;
      end = total - 1;
    } else if (m[1] === "") {
      // آخر N بايتات: bytes=-N
      const n = Number(m[2]);
      start = Math.max(0, total - n);
      end = total - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === "" ? total - 1 : Math.min(Number(m[2]), total - 1);
    }
    if (start >= total || start > end) {
      res.setHeader("Content-Range", `bytes */${total}`);
      return errorJson(res, 416, "المدى المطلوب خارج حدود الملف");
    }
    partial = true;
  }

  const data = await store.readOutputRange(id, start, end);

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "video/mp4");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, max-age=3600");
  if (req.query.download === "1") {
    res.setHeader("Content-Disposition", `attachment; filename="merged-${id}.mp4"`);
  }
  if (partial) {
    res.statusCode = 206;
    res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
  } else {
    res.statusCode = 200;
  }
  res.setHeader("Content-Length", String(data.length));
  res.end(data);
});
