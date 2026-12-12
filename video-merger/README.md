# خدمة دمج الفيديوهات — Video Merger API

موقع كامل لدمج الفيديوهات مع واجهة برمجية عامة (API) للمطورين — Node.js خالص (CommonJS) بلا أي خطوة بناء، جاهز للنشر على Vercel، ومعالجة الفيديو داخل الدالة نفسها بـ ffmpeg، والتخزين كاملًا في Turso (libSQL) — لا S3 ولا خدمات خارجية.

## الميزات

- **واجهة عربية RTL ثيم داكن**: إضافة روابط، سحب وإفلات لرفع الملفات (mp4/mov/webm/mkv/avi/m4v/mpg/3gp)، إعادة ترتيب المصادر بالسحب أو ↑↓، شريط تقدم حقيقي، صفحة نتيجة بمشغل ومعدّاد صلاحية 24 ساعة، استئناف عبر `#job=<id>`، وتوثيق API داخل الصفحة.
- **محرك دمج عالي الجودة**: توحيد كل المصادر إلى أكبر دقة بينها (حد 1920×1080، أبعاد زوجية)، fps=30، مصدر بلا صوت يُعطى مسارًا صامتًا بدل الفشل، ترميز libx264 CRF 18 + AAC 192k + +faststart — MP4 يعمل فورًا على الويب.
- **التقدم الحقيقي**: قراءة `out_time_us` من ffmpeg (0–40 سحب المصادر، 40–90 ترميز، 100 اكتمال) محفوظ في القاعدة.
- **التخزين**: كل Blob يُقسَّم صفوفًا 2MB ويُقرأ تدفقيًا بصفحات 8 صفوف؛ بث الناتج يدعم Range (206) للتقديم والترجيع.
- **الحذف التلقائي بعد 24 ساعة**: تنظيف كسول عند كل إنشاء/دمج + نقطة `/api/cron` مجدولة يوميًا في `vercel.json`.

## الهيكل

```
api/     دوال Vercel Serverless (jobs, upload, process, video, config, cron)
lib/     المنطق: قاعدة البيانات، التخزين، محرك الدمج، الحدود، أدوات HTTP
public/  الواجهة (HTML + CSS + JS في ملف واحد)
scripts/ dev.js (خادم محلي يحاكي Vercel) + test-unit.js + test-http.js
```

## النشر على Vercel خطوة بخطوة

1. **أنشئ قاعدة Turso مجانية**:
   ```bash
   turso db create video-merger
   turso db show video-merger --url          # ← TURSO_DATABASE_URL
   turso db tokens create video-merger       # ← TURSO_AUTH_TOKEN
   ```
   (أو من لوحة app.turso.net: أنشئ قاعدة → انسخ الرابط → أنشئ توكن بصلاحيات كتابة).

2. **اربط المستودع بـ Vercel**: New Project → اختر المستودع → **Root Directory = مجلد هذا المشروع** (إن كان في مستودع مشترك).

3. **أضف متغيري البيئة** في Settings → Environment Variables:
   - `TURSO_DATABASE_URL` = `libsql://<db>-<org>.turso.io`
   - `TURSO_AUTH_TOKEN` = التوكن

4. **Deploy**. الجداول تُنشأ تلقائيًا (`CREATE TABLE IF NOT EXISTS`) — لا خطوة migrations.

5. **جرّب الـ API بعد النشر**:
   ```bash
   curl https://<your-app>.vercel.app/api/config
   curl -X POST https://<your-app>.vercel.app/api/jobs \
     -H "Content-Type: application/json" \
     -d '{"videos":["https://site.com/a.mp4","https://site.com/b.mp4"]}'
   # → 201 {"jobId":"...","status":"queued","processUrl":"...","expiresAt":"..."}
   curl -X POST https://<your-app>.vercel.app/api/jobs/<JOB_ID>/process
   # → 200 {"status":"done","videoUrl":"...","downloadUrl":"...","size":...,"duration":...,"resolution":"WxH"}
   curl -O "https://<your-app>.vercel.app/api/jobs/<JOB_ID>/video?download=1"
   ```

## توثيق API (بدون تسجيل، CORS مفتوح، الأخطاء بصيغة `{"error":"..."}` عربية)

| Method | Endpoint | الوظيفة |
|---|---|---|
| `POST` | `/api/jobs` | إنشاء مهمة — يقبل `{"videos":[...]}` أو `{"sources":[{kind,url|name,size,mime}]}` → `201` |
| `POST` | `/api/upload?job=&seq=&chunk=` | رفع أجزاء ثنائية ≤4MB (octet-stream) |
| `POST` | `/api/jobs/{id}/process` | الدمج المتزامن الكامل → `{"status":"done",videoUrl,downloadUrl,size,duration,resolution,expiresAt}` — مهمة قيد المعالجة → `202` |
| `GET` | `/api/jobs/{id}` | الحالة + progress (0–100) + الروابط عند الاكتمال |
| `GET` | `/api/jobs/{id}/video` | بث MP4 بدعم Range (206)، و`?download=1` للتحميل |
| `DELETE` | `/api/jobs/{id}` | حذف فوري شامل |
| `GET` | `/api/config` | الحدود + version |
| `GET` | `/api/cron` | حذف المهام المنتهية (يُجدول يوميًا) |

حالات المهمة: `queued → (uploading) → processing → done | failed`.

## متغيرات البيئة

| المتغير | إلزامي | الافتراضي | الوصف |
|---|---|---|---|
| `TURSO_DATABASE_URL` | نعم | — | رابط قاعدة Turso |
| `TURSO_AUTH_TOKEN` | نعم | — | توكن بصلاحيات كتابة |
| `MAX_SOURCES` | لا | 10 | أقصى عدد مقاطع |
| `SOURCE_MAX_MB` | لا | 200 | حد حجم كل مصدر |
| `OUTPUT_MAX_MB` | لا | 150 | حد حجم الناتج |
| `MAX_TOTAL_DURATION_SEC` | لا | 600 | مجموع مدد المقاطع |
| `FFMPEG_PRESET` | لا | medium | preset الترميز |

## الحدود التي يجب معرفتها في الخطة المجانية

- **مدة الدالة**: خطة Hobby تسمح بـ 60 ثانية كحد أقصى (Pro حتى 300 كما ضُبط في `vercel.json`) — الدمج المتزامن مناسب لكل المقاطع القصيرة والمتوسطة.
- **حجم الطلب**: ≈ 4.5MB لذلك يُرفع الملفات على أجزاء 4MB مع إعادة محاولة ×3 من الواجهة.
- **حجم قاعدة Turso**: الخطة المجانية حتى 500MB — كل الملفات تُحذف تلقائيًا بعد 24 ساعة فلا يتراكم شيء.
- لا اعتماد على نظام ملفات دائم — `/tmp` فقط أثناء المعالجة وتُنظف في `finally`.

## التشغيل والاختبار محليًا

```bash
cp .env.example .env    # املأ متغيري Turso
npm install
npm run dev             # http://localhost:8787
npm run test:unit       # وحدات: ffmpeg + التخزين + sha256 + الأجزاء + الحذف
npm run test:http       # HTTP كامل ضد الخادم المحلي
```
