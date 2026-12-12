/** GET /api/config — الحدود العامة + version (تُستخدم لفحص الجهوزية) */
const { LIMITS } = require("../lib/limits");
const { json, wrap } = require("../lib/http");

module.exports = wrap(async (req, res) => {
  return json(res, 200, {
    version: LIMITS.VERSION,
    limits: {
      maxSources: LIMITS.MAX_SOURCES,
      sourceMaxMb: LIMITS.SOURCE_MAX_MB,
      outputMaxMb: LIMITS.OUTPUT_MAX_MB,
      maxTotalDurationSec: LIMITS.MAX_TOTAL_DURATION_SEC,
    },
    uploadChunkBytes: LIMITS.UPLOAD_CHUNK_BYTES,
    outputFormat: "mp4 (H.264 CRF 18 + AAC 192k, حتى 1080p)",
    expiresHours: LIMITS.EXPIRY_HOURS,
  });
});
