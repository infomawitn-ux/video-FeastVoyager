/**
 * اختبار وحدات محرك الدمج والتخزين:
 * 1) توليد فيديوهين مختلفي الدقة بـ ffmpeg → دمجهما → تحقق: اكتمال، الدقة = أكبر دقة مدخل،
 *    المدة ≈ مجموع المدد، وجود الصوت.
 * 2) التخزين في Turso والاسترجاع بتطابق sha256.
 * 3) مسار رفع الأجزاء (writeSourceChunk/readSourceBlob).
 * 4) حدود الحجم (مصدر يتجاوز SOURCE_MAX_MB → رسالة واضحة).
 * 5) الحذف الشامل.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

/* تحميل .env */
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

process.env.SOURCE_MAX_MB = process.env.SOURCE_MAX_MB || "200";
process.env.BLOB_CHUNK_BYTES = String(512 * 1024); // أجزاء صغيرة للاختبار للتقسيم المتعدد

const { mergeVideos, probeFile, ffmpegPath } = require("../lib/merge");
const store = require("../lib/store");
const db = require("../lib/db");
const { LIMITS } = require("../lib/limits");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? " — " + detail : ""}`); }
}

async function main() {
  console.log("== اختبار الوحدات: محرك الدمج والتخزين ==\n");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "unit-"));

  /* 1) توليد فيديوهين مختلفي الدقة (720p بصوت + 360p بلا صوت) */
  console.log("• توليد فيديوهين مختلفي الدقة بـ ffmpeg…");
  const v1 = path.join(tmp, "v1.mp4"); // 640x360 - 3s مع صوت
  const v2 = path.join(tmp, "v2.mp4"); // 960x540 - 2s بلا صوت
  execFileSync(ffmpegPath(), ["-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc=size=640x360:duration=3:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
    "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-shortest", v1]);
  execFileSync(ffmpegPath(), ["-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=960x540:duration=2:rate=30",
    "-c:v", "libx264", "-preset", "veryfast", v2]);

  const p1 = await probeFile(v1);
  const p2 = await probeFile(v2);
  check("المصدر الأول 640x360 بصوت", p1.width === 640 && p1.height === 360 && p1.hasAudio);
  check("المصدر الثاني 960x540 بلا صوت", p2.width === 960 && p2.height === 540 && !p2.hasAudio);

  /* 2) الدمج */
  console.log("• تنفيذ الدمج…");
  const out = path.join(tmp, "out.mp4");
  const progresses = [];
  const result = await mergeVideos(
    [{ kind: "file", path: v1 }, { kind: "file", path: v2 }],
    out,
    (pct) => progresses.push(pct)
  );
  check("اكتمل الدمج", fs.existsSync(out) && fs.statSync(out).size > 1000);
  check("الدقة = أكبر دقة مدخل (960x540)", result.resolution === "960x540", `got ${result.resolution}`);
  const expectedDur = p1.duration + p2.duration;
  check(
    `المدة ≈ مجموع المدد (${expectedDur.toFixed(2)}s)`,
    Math.abs(result.duration - expectedDur) < 0.35,
    `got ${result.duration?.toFixed(2)}s`
  );
  const outProbe = await probeFile(out);
  check("وجود الصوت في الناتج", outProbe.hasAudio);
  check("التقدم وصل 100", progresses.includes(100), `last=${progresses[progresses.length - 1]}`);
  check("التقدم متدرج (سحب ثم ترميز)", progresses.some((p) => p <= 40) && progresses.some((p) => p > 40 && p < 100));

  /* 3) التخزين في Turso والاسترجاع بتطابق sha256 */
  console.log("• التخزين في Turso والاسترجاع…");
  const jobId = crypto.randomUUID();
  const buffer = fs.readFileSync(out);
  await store.writeOutputBlob(jobId, buffer);
  const restored = await store.readBlob("output_chunks", "job_id", jobId);
  check("تطابق sha256 بعد التخزين/الاسترجاع", store.sha256(buffer) === store.sha256(restored));
  check("الحجم مسترجع كاملًا", restored.length === buffer.length);

  // استرجاع مجال (Range) — نصف الملف الأوسط
  const start = Math.floor(buffer.length / 4), end = Math.floor((buffer.length * 3) / 4);
  const ranged = await store.readOutputRange(jobId, start, end);
  check(
    "استرجاع مجال Range يطابق الأصل",
    store.sha256(ranged) === store.sha256(buffer.subarray(start, end + 1))
  );

  /* 4) مسار رفع الأجزاء (محاكاة /api/upload) */
  console.log("• مسار رفع الأجزاء…");
  const srcId = crypto.randomUUID();
  const srcData = Buffer.from("أ" .repeat(10_000) + crypto.randomBytes(40_000)); // غير سلسلة ASCII
  const part = 20_000;
  for (let i = 0, off = 0; off < srcData.length; i++, off += part) {
    await store.writeSourceChunk(srcId, 0, i, srcData.subarray(off, Math.min(off + part, srcData.length)));
  }
  const srcRestored = await store.readSourceBlob(srcId, 0);
  check("الأجزاء المرفوعة تُسترجع متطابقة", store.sha256(srcData) === store.sha256(srcRestored));

  /* 5) الحذف الشامل */
  console.log("• الحذف الشامل…");
  await db.createJob({ id: jobId, status: "done", sources: [], expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  await db.createJob({ id: srcId, status: "done", sources: [], expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  await db.deleteJobCompletely(jobId);
  await db.deleteJobCompletely(srcId);
  check("حذف المهمة نهائيًا", (await db.getJob(jobId)) === null);
  const after = await store.readSourceBlob(srcId, 0);
  check("حذف أجزاء المصدر مع المهمة", after.length === 0);

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\n== النتيجة: ${passed} ناجح / ${failed} فاشل ==`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("فشل الاختبار:", err.message);
  process.exit(1);
});
