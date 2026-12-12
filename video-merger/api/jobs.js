/**
 * POST /api/jobs — إنشاء مهمة دمج.
 * يقبل {"videos":["رابط1","رابط2"]} أو {"sources":[{kind:"url",url}|{kind:"file",name,size,mime}]}.
 * إن وُجدت ملفات يرجع uploads[] برابط رفع لكل مصدر + uploadChunkBytes، والحالة "uploading".
 */
const crypto = require("crypto");
const db = require("../lib/db");
const { LIMITS } = require("../lib/limits");
const { json, errorJson, wrap, readJson } = require("../lib/http");

function publicBase(req) {
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["x-forwarded-host"] || req.headers.host || "localhost";
  return `${proto}://${host}`;
}

function isPublicHttpUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return !/^(localhost|127\.|10\.|192\.168\.|169\.254\.)/.test(u.hostname) && u.hostname !== "::1";
  } catch {
    return false;
  }
}

module.exports = wrap(async (req, res) => {
  if (req.method !== "POST") {
    return errorJson(res, 405, "طريقة غير مسموحة — استخدم POST لإنشاء مهمة");
  }

  // التنظيف الكسول عند كل إنشاء
  await db.cleanupExpired();

  const body = await readJson(req);

  // توحيد الشكلين المقبولين
  let sources = [];
  if (Array.isArray(body.videos)) {
    sources = body.videos.map((u) => ({ kind: "url", url: String(u) }));
  } else if (Array.isArray(body.sources)) {
    sources = body.sources.map((s) =>
      s.kind === "file"
        ? { kind: "file", name: String(s.name || "file"), size: Number(s.size || 0), mime: s.mime || "video/mp4" }
        : { kind: "url", url: String(s.url || "") }
    );
  } else {
    return errorJson(res, 400, "جسم الطلب يجب أن يحتوي videos (مصفوفة روابط) أو sources (مصفوفة مصادر)");
  }

  if (sources.length < 2) {
    return errorJson(res, 400, "الدمج يحتاج مقطعين على الأقل");
  }
  if (sources.length > LIMITS.MAX_SOURCES) {
    return errorJson(res, 400, `أقصى عدد مقاطع للدمج هو ${LIMITS.MAX_SOURCES}`);
  }
  const badUrl = sources.findIndex((s) => s.kind === "url" && !isPublicHttpUrl(s.url));
  if (badUrl >= 0) {
    return errorJson(res, 400, `الرابط رقم ${badUrl + 1} غير صالح — يجب أن يكون http/https مباشرًا وعامًا`);
  }

  const hasFiles = sources.some((s) => s.kind === "file");
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + LIMITS.EXPIRY_HOURS * 3600 * 1000).toISOString();

  const job = await db.createJob({
    id,
    status: hasFiles ? "uploading" : "queued",
    sources,
    expiresAt,
  });

  const base = publicBase(req);
  const response = {
    jobId: id,
    status: job.status,
    statusUrl: `${base}/api/jobs/${id}`,
    processUrl: `${base}/api/jobs/${id}/process`,
    expiresAt: job.expiresAt,
  };
  if (hasFiles) {
    response.uploads = sources
      .map((s, seq) => ({ s, seq }))
      .filter(({ s }) => s.kind === "file")
      .map(({ s, seq }) => ({
        seq,
        name: s.name,
        size: s.size,
        uploadUrl: `${base}/api/upload?job=${id}&seq=${seq}`,
      }));
    response.uploadChunkBytes = LIMITS.UPLOAD_CHUNK_BYTES;
  }
  return json(res, 201, response);
});
