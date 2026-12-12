/**
 * الحدود العامة للخدمة — كلها قابلة للضبط بمتغيرات البيئة.
 * تُفحص قبل وأثناء العمل: عدد المصادر، حجم كل مصدر، حجم الناتج، المدة الإجمالية.
 */
const int = (name, def) => {
  const v = parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : def;
};

const LIMITS = {
  MAX_SOURCES: int("MAX_SOURCES", 10),
  SOURCE_MAX_MB: int("SOURCE_MAX_MB", 200),
  OUTPUT_MAX_MB: int("OUTPUT_MAX_MB", 150),
  MAX_TOTAL_DURATION_SEC: int("MAX_TOTAL_DURATION_SEC", 600),
  FFMPEG_PRESET: process.env.FFMPEG_PRESET || "medium",
  // أجزاء التخزين والرفع
  BLOB_CHUNK_BYTES: int("BLOB_CHUNK_BYTES", 2 * 1024 * 1024), // صفوف 2MB (حد HTTP في Turso)
  UPLOAD_CHUNK_BYTES: int("UPLOAD_CHUNK_BYTES", 4 * 1024 * 1024), // 4MB — حد حجم الطلب في Vercel
  READ_PAGE_ROWS: 8, // قراءة Blobs تدفقيًا بصفحات 8 صفوف
  EXPIRY_HOURS: 24, // كل الملفات تُحذف تلقائيًا بعد 24 ساعة
  VERSION: "1.0.0",
};

module.exports = { LIMITS };
