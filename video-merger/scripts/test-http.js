/**
 * اختبار HTTP كامل ضد خادم التطوير المحلي (يحاكي Vercel):
 * 1) إنشاء مهمة من روابط عامة → process → بث الناتج مع Range (206)
 * 2) مهمة مختلطة (رابط + ملف مرفوع على أجزاء)
 * 3) الحذف → 404 بعده
 * 4) JSON تالف → 400
 * 5) قائمة فارغة / مصدر واحد → 400، وأكثر من MAX_SOURCES → 400
 * 6) config يعيد الحدود
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const BASE = process.env.BASE || "http://localhost:8787";

/* تحميل .env للحدود نفسها المستخدمة في الخادم */
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const { LIMITS } = require("../lib/limits");

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? " — " + detail : ""}`); }
}

async function api(method, path, body, raw) {
  const opts = { method, headers: {} };
  if (body instanceof Buffer || body instanceof Uint8Array) {
    opts.body = body; opts.headers["Content-Type"] = "application/octet-stream";
  } else if (body !== undefined) {
    opts.body = typeof body === "string" ? body : JSON.stringify(body);
    opts.headers["Content-Type"] = "application/json";
  }
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json, headers: res.headers };
}

async function main() {
  console.log(`== اختبار HTTP الكامل ضد ${BASE} ==\n`);

  /* 0) config */
  console.log("• GET /api/config");
  const cfg = await api("GET", "/api/config");
  check("config يعيد الحدود والنسخة", cfg.status === 200 && cfg.json.version && cfg.json.limits.maxSources > 0);

  /* 1) مهمة من روابط عامة */
  console.log("• إنشاء مهمة من روابط عامة…");
  const url1 = "https://www.w3schools.com/html/mov_bbb.mp4";
  const url2 = "https://test-videos.co.uk/vids/bigbuckbunny/mp4/h264/360/Big_Buck_Bunny_360_10s_1MB.mp4";
  const created = await api("POST", "/api/jobs", { videos: [url1, url2] });
  check("إنشاء المهمة 201", created.status === 201 && created.json.jobId, JSON.stringify(created.json).slice(0, 120));
  check("statusUrl و processUrl موجودان", Boolean(created.json.statusUrl && created.json.processUrl));
  check("expiresAt بعد 24 ساعة تقريبًا",
    created.json.expiresAt && (new Date(created.json.expiresAt) - new Date()) > 23.9 * 3600e3);
  const jobId = created.json.jobId;

  console.log("• تنفيذ process (متزامن، قد يستغرق ~15 ثانية)…");
  const proc = await api("POST", `/api/jobs/${jobId}/process`);
  check("process يعيد done مع الروابط", proc.status === 200 && proc.json.status === "done",
    JSON.stringify(proc.json).slice(0, 200));
  check("videoUrl و downloadUrl على نطاق الخدمة",
    proc.json.videoUrl?.includes(`/api/jobs/${jobId}/video`) &&
    proc.json.downloadUrl?.includes("download=1"));
  check("الدقة والحجم والمدة موجودة", proc.json.size > 0 && proc.json.duration > 0 && /^\d+x\d+$/.test(proc.json.resolution || ""));

  console.log("• بث الناتج مع Range…");
  const full = await fetch(`${BASE}/api/jobs/${jobId}/video`);
  check("GET video يعيد 200 mp4", full.status === 200 && (full.headers.get("content-type") || "").includes("video/mp4"));
  const total = Number(full.headers.get("content-length"));
  check("Accept-Ranges: bytes", full.headers.get("accept-ranges") === "bytes");

  const range = await fetch(`${BASE}/api/jobs/${jobId}/video`, { headers: { Range: `bytes=0-999` } });
  check("Range يعيد 206 مع Content-Range", range.status === 206 &&
    (range.headers.get("content-range") || "").startsWith(`bytes 0-999/${total}`));
  const buf1 = Buffer.from(await range.arrayBuffer());
  check("طول الجزء المطلوب صحيح", buf1.length === 1000);

  const rangeMid = await fetch(`${BASE}/api/jobs/${jobId}/video`, { headers: { Range: `bytes=${Math.floor(total / 2)}-` } });
  const buf2 = Buffer.from(await rangeMid.arrayBuffer());
  check("Range من المنتصف إلى النهاية", rangeMid.status === 206 && buf2.length === total - Math.floor(total / 2));

  const dl = await fetch(`${BASE}/api/jobs/${jobId}/video?download=1`);
  check("download=1 يضبط Content-Disposition", (dl.headers.get("content-disposition") || "").includes("attachment"));

  /* 2) مهمة مختلطة: رابط + ملف مرفوع على أجزاء */
  console.log("• مهمة مختلطة (رابط + ملف مرفوع)…");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "http-"));
  const local = path.join(tmp, "local.mp4");
  execFileSync(require("../lib/merge").ffmpegPath(), ["-y", "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc=size=480x360:duration=2:rate=30",
    "-c:v", "libx264", "-preset", "veryfast", local]);
  const fileBuf = fs.readFileSync(local);

  const mixed = await api("POST", "/api/jobs", {
    sources: [{ kind: "url", url: url1 }, { kind: "file", name: "local.mp4", size: fileBuf.length, mime: "video/mp4" }],
  });
  check("إنشاء المهمة المختلطة 201 مع uploads[]", mixed.status === 201 &&
    Array.isArray(mixed.json.uploads) && mixed.json.uploads.length === 1);
  check("الحالة uploading", mixed.json.status === "uploading");
  const mJobId = mixed.json.jobId;
  const up = mixed.json.uploads[0];

  const chunkSize = mixed.json.uploadChunkBytes || LIMITS.UPLOAD_CHUNK_BYTES;
  let uploaded = true;
  for (let i = 0, off = 0; off < fileBuf.length; i++, off += chunkSize) {
    const slice = fileBuf.subarray(off, Math.min(off + chunkSize, fileBuf.length));
    const r = await api("POST", `/api/upload?job=${mJobId}&seq=${up.seq}&chunk=${i}`, slice);
    if (r.status !== 201) { uploaded = false; break; }
  }
  check("رفع كل الأجزاء 201", uploaded);

  const proc2 = await api("POST", `/api/jobs/${mJobId}/process`);
  check("دمج المهمة المختلطة نجح", proc2.status === 200 && proc2.json.status === "done",
    JSON.stringify(proc2.json).slice(0, 200));
  check("المدة ≈ مجموع (mov_bbb ~10s + 2s)", proc2.json.duration > 10.5 && proc2.json.duration < 14,
    `got ${proc2.json.duration}`);

  /* 3) رفض مصدر واحد + تجاوز الحد */
  const one = await api("POST", "/api/jobs", { videos: [url1] });
  check("مصدر واحد مرفوض 400", one.status === 400 && /مقطعين/.test(one.json.error));
  const tooMany = await api("POST", "/api/jobs", { videos: Array(LIMITS.MAX_SOURCES + 1).fill(url1) });
  check("تجاوز MAX_SOURCES مرفوض 400", tooMany.status === 400 && /أقصى عدد/.test(tooMany.json.error));
  const badUrl = await api("POST", "/api/jobs", { videos: [url1, "ftp://x/y.mp4"] });
  check("رابط غير http مرفوض 400", badUrl.status === 400);

  /* 4) JSON تالف */
  const bad = await api("POST", "/api/jobs", "{not-json", true);
  check("JSON تالف → 400 برسالة عربية", bad.status === 400 && typeof bad.json.error === "string");

  /* 5) الحذف ثم 404 */
  const del = await api("DELETE", `/api/jobs/${mJobId}`);
  check("حذف فوري شامل 200", del.status === 200 && del.json.ok);
  const gone = await api("GET", `/api/jobs/${mJobId}`);
  check("بعد الحذف → 404 برسالة عربية", gone.status === 404 && /غير موجودة/.test(gone.json.error));
  const videoGone = await fetch(`${BASE}/api/jobs/${mJobId}/video`);
  check("بث مهمة محذوفة → 404", videoGone.status === 404);
  const delAgain = await api("DELETE", `/api/jobs/${mJobId}`);
  check("حذف غير موجود → 404", delAgain.status === 404);

  /* 6) تنظيف مهمة الاختبار الأولى (DELETE لخدمة الدمج كما تشترط المواصفة) */
  const del1 = await api("DELETE", `/api/jobs/${jobId}`);
  check("حذف المهمة الأولى (تنظيف)", del1.status === 200);

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\n== النتيجة: ${passed} ناجح / ${failed} فاشل ==`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error("فشل الاختبار:", err.message);
  process.exit(1);
});
