/** GET /api/cron — حذف المهام المنتهية (Cron يومي عبر vercel.json) */
const db = require("../lib/db");
const { json, wrap } = require("../lib/http");

module.exports = wrap(async (req, res) => {
  const deleted = await db.cleanupExpired();
  return json(res, 200, { ok: true, deleted });
});
