"use client";

import { useEffect, useState } from "react";

const TOOLS = [
  { name: "generate_image", desc: "توليد صورة من وصف نصي — تعيد الرابط جاهزًا أو task_id للتابع" },
  { name: "generate_video", desc: "توليد فيديو بصوت متزامن (image-to-video اختياري) — يتابَع بـ get_task" },
  { name: "merge_videos", desc: "دمج عدة مقاطع في فيديو واحد بالترتيب المعطى (urls أو task_ids)" },
  { name: "get_task", desc: "تتبع أي مهمة بمعرّفها — يحدّث الحالة حيًا من المزود/خدمة الدمج" },
  { name: "list_media", desc: "أحدث الصور/الفيديوهات/الدمجات المخزنة بروابطها — لاسترجاع نتائج سابقة" },
];

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // الحافظة غير متاحة — المستخدم يمكنه التحديد اليدوي
    }
  };
  return (
    <button
      onClick={copy}
      className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold hover:bg-slate-100"
    >
      {copied ? "تم النسخ ✓" : "نسخ"}
    </button>
  );
}

/** بطاقة ج) ربط السيرفر — رابط <origin>/mcp + JSON جاهز للنسخ لثلاث مجموعات عملاء */
export default function ConnectCard() {
  const [origin, setOrigin] = useState("");
  const [tab, setTab] = useState<"chatgpt" | "claude" | "cursor">("chatgpt");
  const [authRequired, setAuthRequired] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
    fetch("/api/health", { cache: "no-store" })
      .then((r) => r.json())
      .then((h: { authRequired?: boolean }) => setAuthRequired(Boolean(h.authRequired)))
      .catch(() => undefined);
  }, []);

  const mcpUrl = origin ? `${origin}/mcp` : "<عنوان النشر>/mcp";

  const headersJson = authRequired
    ? `,\n      "headers": { "Authorization": "Bearer <MCP_ACCESS_TOKEN>" }`
    : "";

  const snippets: Record<typeof tab, { title: string; json: string; note?: string }> = {
    chatgpt: {
      title: "ChatGPT / GPT Agents",
      json: `{\n  "mcpServers": {\n    "media-generator": {\n      "url": "${mcpUrl}"${headersJson}\n    }\n  }\n}`,
      note: "في ChatGPT: Settings → Connectors → Create → Custom MCP server وضَع الرابط في «Server URL».",
    },
    claude: {
      title: "Claude Desktop",
      json: `{\n  "mcpServers": {\n    "media-generator": {\n      "type": "http",\n      "url": "${mcpUrl}"${headersJson}\n    }\n  }\n}`,
      note: "ضع المحتوى في ملف claude_desktop_config.json ثم أعد تشغيل التطبيق.",
    },
    cursor: {
      title: "Cursor / Windsurf / Cline",
      json: `{\n  "mcpServers": {\n    "media-generator": {\n      "url": "${mcpUrl}"${headersJson}\n    }\n  }\n}`,
      note: "ضع المحتوى في mcp.json الخاص بالمحرر ثم فعّل السيرفر من قائمة MCP.",
    },
  };

  const active = snippets[tab];

  return (
    <section className="rounded-2xl bg-white shadow-sm border border-slate-200 p-5">
      <h2 className="text-xl font-bold mb-3">ربط السيرفر</h2>

      <div className="flex items-center gap-2 mb-4">
        <input
          readOnly
          dir="ltr"
          value={mcpUrl}
          className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono bg-slate-50"
        />
        <CopyButton text={mcpUrl} />
      </div>

      <div className="flex gap-2 mb-3">
        {(["chatgpt", "claude", "cursor"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
              tab === t ? "bg-brand-600 text-white" : "border border-slate-300 text-slate-600 hover:bg-slate-100"
            }`}
          >
            {t === "chatgpt" ? "ChatGPT / GPT Agents" : t === "claude" ? "Claude Desktop" : "Cursor / Windsurf / Cline"}
          </button>
        ))}
      </div>

      <div className="relative">
        <pre dir="ltr" className="rounded-xl bg-slate-900 text-slate-100 text-xs font-mono p-4 overflow-x-auto whitespace-pre">
{active.json}
        </pre>
        <div className="absolute top-2 left-2">
          <CopyButton text={active.json} />
        </div>
      </div>

      {active.note && <p className="text-sm text-slate-500 mt-2">{active.note}</p>}

      <div className="mt-5">
        <h3 className="font-semibold mb-2">الأدوات الخمس المتاحة عبر MCP</h3>
        <div className="flex flex-wrap gap-2">
          {TOOLS.map((t) => (
            <span
              key={t.name}
              title={t.desc}
              className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
            >
              <code dir="ltr" className="font-mono font-semibold text-brand-700">{t.name}</code>
              <span className="text-slate-500">{t.desc}</span>
            </span>
          ))}
        </div>
      </div>

      <p className="mt-5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm p-3">
        الفيديو يحتاج دقائق: يعيد السيرفر task_id فورًا، ويتابع تلقائيًا بـ get_task كل 10 ثوانٍ — وعند اكتمال
        المهمة يُعرض الرابط في الدردشة ويتوقف. أثناء الانتظار يُبَث تقدم حي (Progress notifications) حتى لا تنقطع
        العملية.
      </p>
    </section>
  );
}
