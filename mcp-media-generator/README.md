# MCP Media Generator

خادم MCP لتوليد الصور والفيديو بالذكاء الاصطناعي ودمج المقاطع، مع لوحة إدارة عربية RTL.

- **خادم MCP** على المسار `/mcp` (نقل Streamable HTTP عبر `McpServer` + `StreamableHTTPServerTransport` الرسميين) يعرض **5 أدوات**: `generate_image`, `generate_video`, `merge_videos`, `get_task`, `list_media`.
- **لوحة ويب عربية**: مدير مفاتيح API، لوحة مهام حية، وإعدادات ربط جاهزة للنسخ لأي عميل MCP.
- المزودون: **kie.ai** (أساسي) و **CometAPI** (ثانٍ) — خدمة دمج مستقلة Video Merger API v2.
- قاعدة البيانات: **Turso** (libSQL عبر HTTP) — مناسبة لـ Vercel serverless.

## القواعد الجوهرية

1. لا يُنزَّل أي ملف وسائط على السيرفر — روابط النتائج فقط تُخزَّن في القاعدة.
2. المفاتيح تُجرَّب بترتيب إضافتها التسلسلي الصارم (`created_at ASC, id ASC`) مع تبديل تلقائي فوري عند أي خطأ أو نفاد رصيد — دون توقف المهمة وبنفس `task_id`.
3. نموذج الذكاء الاصطناعي لا يرى أخطاء المفاتيح أو الرصيد أبدًا.
4. المهمة التي تفشل على كل المفاتيح تبقى `processing` وتُعاد محاولتها تلقائيًا مع كل `get_task` (تهدئة ~45 ثانية).
5. ملفات الدمج تُحذف من خدمة الدمج بعد ~24 ساعة — يُنبَّه المستخدم بالتنزيل سريعًا.
6. إخفاء المفاتيح إلزامي في كل الاستجابات (`maskKey`)، و `.env*` مستثنى من Git منذ اليوم الأول.

## التشغيل المحلي

```bash
cp .env.example .env.local   # ثم املأ القيم
npm install
npm run dev                  # http://localhost:3000
```

## متغيرات البيئة

| المتغير | إلزامي | الوصف |
|---|---|---|
| `TURSO_DATABASE_URL` | نعم | رابط قاعدة Turso (`libsql://...`) |
| `TURSO_AUTH_TOKEN` | نعم | توكن Turso بصلاحيات كتابة |
| `MERGER_API_BASE` | نعم | عنوان خدمة دمج الفيديو (بدون مفتاح) |
| `MCP_ACCESS_TOKEN` | لا | إن ضُبط يُطلب `Authorization: Bearer` على `/mcp` |
| `KIE_IMAGE_MODEL` / `KIE_VIDEO_MODEL` / `COMETAPI_IMAGE_MODEL` / `COMETAPI_VIDEO_MODEL` | لا | تجاوز أسماء الموديلات لدى المزودين |

## النشر على Vercel

1. اربط المستودع بمشروع جديد على Vercel (Root Directory = مجلد هذا المشروع في المستودع المشترك).
2. أضف متغيرات البيئة الثلاثة الإلزامية (وأي متغيرات اختيارية).
3. Deploy — كل شيء يعمل عبر HTTP ولا يعتمد على أي ملف محلي.

## اختبار MCP بـ curl

```bash
# تهيئة جلسة
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl-test","version":"1.0"}}}'

# قائمة الأدوات (مع mcp-session-id من استجابة التهيئة)
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION>' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# استدعاء أداة
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'mcp-session-id: <SESSION>' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_media","arguments":{}}}'
```
