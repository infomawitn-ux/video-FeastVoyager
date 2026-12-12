/**
 * محرك الدمج — جودة عالية إلزامية:
 * - ffprobe لكل مصدر: الدقة، معدل الإطارات، المدة، وجود صوت.
 * - توحيد عبر filter_complex: scale+pad إلى أكبر دقة بين المدخلات (حد 1920×1080، أبعاد زوجية)،
 *   fps=30، setsar=1، format=yuv420p ثم concat=n=:v=1:a=1.
 * - مصدر بلا صوت → مسار صامت anullsrc/aevalsrc بنفس مدته بدل أن يفشل الدمج.
 * - ترميز نهائي: libx264 CRF 18 + AAC 192k/44100Hz + +faststart — MP4 عالي الجودة.
 * - التقدم: قراءة out_time_us من -progress pipe:1 (0-40 سحب، 40-90 ترميز، 100 اكتمال).
 */
const { execFile, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
// الحزم قد تكون غائبة في بيئة النشر — النتائج تُضبط عبر FFMPEG_PATH/FFPROBE_PATH
let ffmpegStaticPath = null;
let ffprobeStaticPath = null;
try { ffmpegStaticPath = require("ffmpeg-static"); } catch {}
try { ffprobeStaticPath = require("ffprobe-static").path; } catch {}
const { LIMITS } = require("./limits");

/** ثنائي ffmpeg قد يفقد صلاحية التنفيذ في الاستضافة: نسخه إلى /tmp بصلاحية 755 عند الحاجة */
function ensureExecutable(binPath) {
  if (!binPath) throw new Error("مسار ffmpeg غير مضبوط — اضبط FFMPEG_PATH/FFPROBE_PATH أو ثبّت ffmpeg-static");
  try {
    fs.accessSync(binPath, fs.constants.X_OK);
    return binPath;
  } catch (err) {
    // غائب تمامًا → خطأ واضح؛ موجود بلا صلاحية → نسخة قابلة للتنفيذ في /tmp
    try {
      fs.accessSync(binPath, fs.constants.F_OK);
    } catch {
      throw new Error(`ثنائي ffmpeg غير موجود في: ${binPath}`);
    }
    const tmp = path.join(os.tmpdir(), path.basename(binPath));
    fs.copyFileSync(binPath, tmp);
    fs.chmodSync(tmp, 0o755);
    return tmp;
  }
}

function ffmpegPath() {
  // التجاوز عبر البيئة أولًا (يستخدمه النشر: الثنائي يُعاد تركيبه من أجزاء ≤25MB)
  return ensureExecutable(process.env.FFMPEG_PATH || ffmpegStaticPath);
}

function ffprobePath() {
  return ensureExecutable(process.env.FFPROBE_PATH || ffprobeStaticPath);
}

function run(cmd, args, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(`${path.basename(cmd)} failed: ${(stderr || err.message || "").slice(-400)}`));
      } else {
        resolve(stdout);
      }
    });
  });
}

/** تحليل معلومات مصدر عبر ffprobe */
async function probeFile(filePath) {
  const out = await run(ffprobePath(), [
    "-v", "quiet",
    "-print_format", "json",
    "-show_streams",
    "-show_format",
    filePath,
  ]);
  const info = JSON.parse(out);
  const video = (info.streams || []).find((s) => s.codec_type === "video");
  const audio = (info.streams || []).find((s) => s.codec_type === "audio");
  if (!video) throw new Error("المصدر لا يحتوي مسار فيديو قابلاً للقراءة");
  const [num, den] = String(video.r_frame_rate || "30/1").split("/").map(Number);
  const fps = den ? num / den : 30;
  const duration = Number(info.format?.duration || video.duration || 0);
  return {
    width: video.width,
    height: video.height,
    fps: Number.isFinite(fps) ? fps : 30,
    duration,
    hasAudio: Boolean(audio),
  };
}

/** أبعاد مستهدفة: أكبر دقة بين المدخلات بحد 1920×1080 وأبعاد زوجية */
function targetDimensions(probes) {
  const maxW = Math.max(...probes.map((p) => p.width || 640));
  const maxH = Math.max(...probes.map((p) => p.height || 360));
  let w = Math.min(maxW, 1920);
  let h = Math.min(maxH, 1080);
  w -= w % 2;
  h -= h % 2;
  return { w, h };
}

/**
 * تنفيذ الدمج الكامل: تحميل/قراءة المصادر → الترميز → التحقق من الحدود.
 * sources: [{ kind:'url', url } | { kind:'file', path }] (path ملف محلي جاهز)
 * onProgress(pct, stage)
 */
async function mergeVideos(sources, outputPath, onProgress = () => {}) {
  if (sources.length < 2) throw new Error("الدمج يحتاج مقطعين على الأقل");
  if (sources.length > LIMITS.MAX_SOURCES) {
    throw new Error(`أقصى عدد مقاطع للدمج هو ${LIMITS.MAX_SOURCES}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "merge-"));
  const localPaths = [];
  try {
    /* — المرحلة 1: سحب المصادر (0-40) — */
    const sourceMaxBytes = LIMITS.SOURCE_MAX_MB * 1024 * 1024;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      const dest = path.join(tmpDir, `src-${i}.mp4`);
      if (s.kind === "file") {
        fs.copyFileSync(s.path, dest);
      } else {
        await downloadToFile(s.url, dest, sourceMaxBytes);
      }
      const stat = fs.statSync(dest);
      if (stat.size > sourceMaxBytes) {
        throw new Error(`حجم المصدر ${i + 1} يتجاوز ${LIMITS.SOURCE_MAX_MB}MB`);
      }
      localPaths.push(dest);
      onProgress(Math.round(((i + 1) / sources.length) * 40), "سحب المصادر");
    }

    /* — التحليل والحدود — */
    const probes = [];
    for (const p of localPaths) probes.push(await probeFile(p));
    const totalDuration = probes.reduce((a, p) => a + p.duration, 0);
    if (totalDuration > LIMITS.MAX_TOTAL_DURATION_SEC) {
      throw new Error(`مجموع مدد المقاطع (${totalDuration.toFixed(1)} ث) يتجاوز ${LIMITS.MAX_TOTAL_DURATION_SEC} ثانية`);
    }

    const { w, h } = targetDimensions(probes);
    const fps = 30;

    /* — بناء المدخلات و filter_complex — */
    const ffmpeg = ffmpegPath();
    const args = ["-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-nostats"];
    const filterParts = [];
    const concatInputs = [];
    let lavfiIdx = sources.length;

    for (let i = 0; i < localPaths.length; i++) {
      args.push("-i", localPaths[i]);
    }
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i];
      // توحيد الفيديو: scale+pad إلى الأبعاد المستهدفة
      filterParts.push(
        `[${i}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,` +
        `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setsar=1,format=yuv420p[v${i}]`
      );
      if (p.hasAudio) {
        filterParts.push(`[${i}:a]aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
        concatInputs.push(`[v${i}][a${i}]`);
      } else {
        // مصدر بلا صوت: مسار صامت بنفس مدته — الدمج لا يفشل
        args.push("-f", "lavfi", "-i", `aevalsrc=0:s=44100:d=${p.duration.toFixed(3)}`);
        filterParts.push(`[${lavfiIdx}:a]aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
        concatInputs.push(`[v${i}][a${i}]`);
        lavfiIdx++;
      }
    }
    filterParts.push(`${concatInputs.join("")}concat=n=${probes.length}:v=1:a=1[vout][aout]`);

    args.push(
      "-filter_complex", filterParts.join(";"),
      "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-crf", "18", "-preset", LIMITS.FFMPEG_PRESET,
      "-c:a", "aac", "-b:a", "192k", "-ar", "44100",
      "-movflags", "+faststart",
      outputPath
    );

    /* — المرحلة 2: الترميز (40-90) مع قراءة التقدم — */
    await new Promise((resolve, reject) => {
      const proc = spawn(ffmpeg, args);
      let stderrTail = "";
      proc.stderr.on("data", (d) => {
        stderrTail = (stderrTail + d.toString()).slice(-800);
      });
      proc.stdout.on("data", (d) => {
        // -progress pipe:1 → أسطر key=value، نقرأ out_time_us لحساب النسبة
        const text = d.toString();
        const m = text.match(/out_time_us=(\d+)/);
        if (m) {
          const seconds = Number(m[1]) / 1_000_000;
          const ratio = totalDuration > 0 ? Math.min(1, seconds / totalDuration) : 0;
          onProgress(40 + Math.round(ratio * 50), "ترميز");
        }
      });
      proc.on("error", reject);
      proc.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg failed (code ${code}): ${stderrTail}`));
      });
    });

    /* — المرحلة 3: التحقق من الناتج (90-100) — */
    const outStat = fs.statSync(outputPath);
    if (outStat.size > LIMITS.OUTPUT_MAX_MB * 1024 * 1024) {
      throw new Error(`حجم الناتج يتجاوز ${LIMITS.OUTPUT_MAX_MB}MB`);
    }
    const outProbe = await probeFile(outputPath);
    onProgress(100, "اكتمال");

    return {
      size: outStat.size,
      duration: outProbe.duration,
      resolution: `${outProbe.width}x${outProbe.height}`,
      totalInputDuration: totalDuration,
    };
  } finally {
    // نظّف /tmp في كل الحالات — لا اعتماد على نظام ملفات دائم
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

/** تنزيل مصدر URL إلى ملف مع عدّاد بايتات لفحص الحد أثناء التنزيل */
async function downloadToFile(url, dest, maxBytes) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Download failed (HTTP ${res.status})`);
  }
  const out = fs.createWriteStream(dest);
  let received = 0;
  const reader = res.body.getReader();
  await new Promise((resolve, reject) => {
    const pump = async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          received += value.length;
          if (received > maxBytes) {
            reader.cancel();
            out.destroy();
            reject(new Error(`حجم المصدر يتجاوز ${Math.round(maxBytes / 1024 / 1024)}MB`));
            return;
          }
          if (!out.write(Buffer.from(value))) {
            await new Promise((r) => out.once("drain", r));
          }
        }
        out.end(() => resolve());
      } catch (err) {
        reject(err);
      }
    };
    pump();
  });
}

module.exports = { mergeVideos, probeFile, ffmpegPath, ffprobePath, ensureExecutable, downloadToFile };
