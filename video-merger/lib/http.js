/**
 * أدوات HTTP مشتركة لدوال Vercel: CORS مفتوح، JSON، أخطاء {"error":"..."} بصيغة عربية،
 * قراءة الجسم الثنائي بحدود، واستخراج query حتى في بيئة التطوير المحلية.
 */
const { LIMITS } = require("./limits");

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Range",
};

function applyCors(res) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
}

function json(res, status, obj) {
  applyCors(res);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

function errorJson(res, status, message) {
  json(res, status, { error: message });
}

function handleOptions(req, res) {
  if (req.method === "OPTIONS") {
    applyCors(res);
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

/** قراءة الجسم الثنائي بحد أقصى (لرفع الأجزاء ≤4MB) */
function readBody(req, maxBytes = LIMITS.UPLOAD_CHUNK_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    req.on("data", (c) => {
      received += c.length;
      if (received > maxBytes) {
        reject(Object.assign(new Error("الجزء يتجاوز الحد الأقصى للحجم"), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** قراءة جسم JSON مع رسالة عربية عند التلف */
async function readJson(req) {
  try {
    const raw = await readJsonBody(req);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error("جسم الطلب ليس JSON صالحًا"), { code: 400 });
  }
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let received = 0;
    req.on("data", (c) => {
      received += c.length;
      if (received > maxBytes) {
        reject(Object.assign(new Error("جسم الطلب كبير جدًا"), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** غلافة موحدة للأخطاء: رموز برقم كود تتحول إلى استجابات عربية صحيحة */
function wrap(handler) {
  return async (req, res) => {
    try {
      if (handleOptions(req, res)) return;
      await handler(req, res);
    } catch (err) {
      const code = err && err.code ? err.code : 500;
      const message = err && err.message ? err.message : "خطأ غير متوقع";
      if (!res.headersSent) {
        errorJson(res, code, message);
      } else {
        res.end();
      }
    }
  };
}

module.exports = { json, errorJson, wrap, readBody, readJson, applyCors };
