# video-FeastVoyager

مستودع يضم مشروعين مترابطين جاهزين للنشر على Vercel:

## 1) `mcp-media-generator/` — خادم MCP لتوليد الوسائط + لوحة إدارة عربية

خادم MCP (نقل Streamable HTTP على `/mcp`) يعرض **5 أدوات**: `generate_image` (بـ `gpt-image-2-6/flare-text-to-image`)، `generate_video` (بـ `grok-imagine-video-1-5-preview` بصوت متزامن)، `merge_videos` (دمج عدة مقاطع بالترتيب)، `get_task` (تتبع أي مهمة)، `list_media` (استرجاع النتائج المخزنة) — عبر مزودي **kie.ai** و **CometAPI** بنظام مفاتيح متسلسلة صارم مع تبديل تلقائي فوري عند أي خطأ أو نفاد رصيد دون توقف المهمة وبنفس `task_id`.

التفاصيل الكاملة والاختبار بـ curl: [mcp-media-generator/README.md](mcp-media-generator/README.md)

## 2) `video-merger/` — خدمة دمج الفيديو (Video Merger API v2)

موقع كامل لدمج الفيديوهات بواجهة عربية RTL ثيم داكن + API عامة للمطورين — Node.js خالص على Vercel، ffmpeg داخل الدالة، التخزين كاملًا في Turso (Blobs مقسمة 2MB)، بث MP4 بدعم Range، وحذف تلقائي بعد 24 ساعة.

التفاصيل والتوثيق الكامل: [video-merger/README.md](video-merger/README.md)

## النشر على Vercel

كل مشروع يُنشر كمشروع Vercel مستقل:

| المشروع | Root Directory في Vercel | متغيرات البيئة الإلزامية |
|---|---|---|
| MCP Media Generator | `mcp-media-generator` | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `MERGER_API_BASE` |
| Video Merger | `video-merger` | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` |

- يمكن للمشروعين مشاركة **نفس قاعدة Turso** (جداول مختلفة: tasks/api_keys مقابل jobs/sources/source_chunks/output_chunks).
- بعد نشر خدمة الدمج، ضع عنوانها في `MERGER_API_BASE` لمشروع MCP (مثلًا `https://your-merger.vercel.app`).
- اختياري: `MCP_ACCESS_TOKEN` لحماية `/mcp` بـ Bearer token.

## التشغيل المحلي

```bash
cd mcp-media-generator && cp .env.example .env.local && npm install && npm run dev
cd video-merger     && cp .env.example .env      && npm install && npm run dev
```

> لا توجد أي أسرار في هذا المستودع — جميع المفاتيح في ملفات `.env*` المستثناة عبر `.gitignore`.
