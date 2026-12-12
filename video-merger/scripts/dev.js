/**
 * خادم تطوير محلي يحاكي بيئة Vercel:
 * - يحمّل .env يدويًا.
 * - يحلّل المسارات الديناميكية (/api/jobs/<id>، /api/jobs/<id>/process ...) ويضعها في req.query
 *   كما تفعل منصة Vercel مع دوال [id].
 * - يخدم public/index.html وصفحات ثابتة.
 * الاستخدام: npm run dev (PORT عبر البيئة، افتراضي 8787)
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const url = require("url");

/* — تحميل .env يدويًا — */
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

const apiJobs = require("../api/jobs");
const apiJobId = require("../api/jobs/[id]");
const apiProcess = require("../api/jobs/[id]/process");
const apiVideo = require("../api/jobs/[id]/video");
const apiUpload = require("../api/upload");
const apiConfig = require("../api/config");
const apiCron = require("../api/cron");

const PORT = Number(process.env.PORT || 8787);
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);

  // ترويسات proxy تحاكي Vercel حتى تُبنى روابط عامة صحيحة
  if (!req.headers["x-forwarded-proto"]) req.headers["x-forwarded-proto"] = "http";
  if (!req.headers["x-forwarded-host"]) req.headers["x-forwarded-host"] = req.headers.host;

  // دمج معاملات المسار الديناميكي في req.query — مثل سلوك Vercel
  req.query = { ...parsed.query };

  /* — المسارات الديناميكية للـ API — */
  let m;
  if ((m = /^\/api\/jobs\/([^/]+)\/process$/.exec(pathname))) {
    req.query.id = m[1];
    return apiProcess(req, res);
  }
  if ((m = /^\/api\/jobs\/([^/]+)\/video$/.exec(pathname))) {
    req.query.id = m[1];
    return apiVideo(req, res);
  }
  if ((m = /^\/api\/jobs\/([^/]+)$/.exec(pathname))) {
    req.query.id = m[1];
    return apiJobId(req, res);
  }
  if (pathname === "/api/jobs") return apiJobs(req, res);
  if (pathname === "/api/upload") return apiUpload(req, res);
  if (pathname === "/api/config") return apiConfig(req, res);
  if (pathname === "/api/cron") return apiCron(req, res);

  /* — الملفات الثابتة — */
  let filePath = pathname === "/" ? "/index.html" : pathname;
  const abs = path.join(PUBLIC_DIR, path.normalize(filePath).replace(/^(\.\.[/\\])+/, ""));
  if (abs.startsWith(PUBLIC_DIR) && fs.existsSync(abs) && fs.statSync(abs).isFile()) {
    res.setHeader("Content-Type", MIME[path.extname(abs)] || "application/octet-stream");
    res.end(fs.readFileSync(abs));
    return;
  }

  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify({ error: "المسار غير موجود" }));
});

server.listen(PORT, () => {
  console.log(`✅ خدمة الدمج المحلية تعمل على http://localhost:${PORT}`);
});
