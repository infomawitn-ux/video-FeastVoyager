"use client";

import { useCallback, useEffect, useState } from "react";

interface KeyItem {
  id: string;
  provider: string;
  label: string;
  maskedKey: string;
  status: "active" | "exhausted" | "disabled";
  usageCount: number;
  successCount: number;
  failCount: number;
  lastError: string | null;
  createdAt: string;
}

/** شارة حالة المفتاح: active أخضر / exhausted كهرماني / disabled رمادي */
function StatusBadge({ status }: { status: KeyItem["status"] }) {
  const map = {
    active: { text: "نشط", cls: "bg-green-100 text-green-700" },
    exhausted: { text: "مستنزف", cls: "bg-amber-100 text-amber-700" },
    disabled: { text: "معطّل", cls: "bg-slate-200 text-slate-600" },
  } as const;
  const s = map[status];
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${s.cls}`}>{s.text}</span>;
}

/** بطاقة أ) مدير المفاتيح — إضافة/تعطيل/تنشيط/حذف مع إخفاء المفاتيح دائمًا */
export default function KeyManager() {
  const [keys, setKeys] = useState<KeyItem[]>([]);
  const [provider, setProvider] = useState("kie");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/keys", { cache: "no-store" });
      const json = (await res.json()) as { ok: boolean; keys?: KeyItem[] };
      if (json.ok && json.keys) setKeys(json.keys);
    } catch {
      // تجاهل — المحاولة القادمة عند التفاعل أو التحديث
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const addKey = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, api_key: apiKey.trim(), label: label.trim() }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (json.ok) {
        setMessage({ text: "تمت إضافة المفتاح بنجاح — سيُجرَّب أولًا في الترتيب التسلسلي حسب وقت الإضافة.", ok: true });
        setApiKey("");
        setLabel("");
        await load();
      } else {
        setMessage({ text: json.error ?? "فشل إضافة المفتاح", ok: false });
      }
    } catch {
      setMessage({ text: "خطأ في الاتصال بالسيرفر", ok: false });
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (k: KeyItem) => {
    const nextStatus = k.status === "disabled" ? "active" : "disabled";
    await fetch(`/api/keys/${k.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: nextStatus }),
    });
    await load();
  };

  const remove = async (k: KeyItem) => {
    await fetch(`/api/keys/${k.id}`, { method: "DELETE" });
    await load();
  };

  const providerLabel = (p: string) => (p === "kie" ? "kie.ai" : "CometAPI");

  return (
    <section className="rounded-2xl bg-white shadow-sm border border-slate-200 p-5">
      <h2 className="text-xl font-bold mb-3">مدير المفاتيح</h2>

      <p className="rounded-lg bg-blue-50 border border-blue-200 text-blue-800 text-sm p-3 mb-4">
        أضف عدة مفاتيح لكل مزود — التجربة تسلسلية (أول مفتاح ثم التالي ثم التالي) مع تبديل فوري تلقائي عند أي
        خطأ أو نفاد رصيد دون توقف.
      </p>

      <div className="grid grid-cols-1 md:grid-cols-[140px_180px_1fr_auto] gap-3 items-end mb-2">
        <div>
          <label className="block text-sm text-slate-500 mb-1">المزود</label>
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
          >
            <option value="kie">kie.ai</option>
            <option value="cometapi">CometAPI</option>
          </select>
        </div>
        <div>
          <label className="block text-sm text-slate-500 mb-1">تسمية (اختياري)</label>
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="مثال: الحساب الأساسي"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-sm text-slate-500 mb-1">مفتاح API</label>
          <input
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="الصق المفتاح هنا"
            dir="ltr"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
        </div>
        <button
          onClick={addKey}
          disabled={busy || !apiKey.trim()}
          className="rounded-lg bg-brand-600 text-white px-5 py-2 text-sm font-semibold disabled:opacity-50 hover:bg-brand-700"
        >
          {busy ? "جارٍ الإضافة…" : "إضافة المفتاح"}
        </button>
      </div>

      {message && (
        <p className={`text-sm mt-1 mb-3 ${message.ok ? "text-green-600" : "text-red-600"}`}>{message.text}</p>
      )}

      <div className="mt-4 space-y-3">
        {keys.length === 0 && (
          <p className="text-sm text-slate-400">لا توجد مفاتيح بعد — أضف مفتاحًا واحدًا على الأقل لبدء التوليد.</p>
        )}
        {keys.map((k) => (
          <div key={k.id} className="rounded-xl border border-slate-200 p-3 flex flex-wrap items-center gap-3">
            <StatusBadge status={k.status} />
            <span className="text-sm font-semibold">{providerLabel(k.provider)}</span>
            {k.label && <span className="text-sm text-slate-500">({k.label})</span>}
            <code dir="ltr" className="text-sm font-mono bg-slate-100 rounded px-2 py-0.5">
              {k.maskedKey}
            </code>
            <span className="text-xs text-slate-500">
              استخدام: {k.usageCount} · نجاح: {k.successCount} · فشل: {k.failCount}
            </span>
            <div className="flex-1" />
            {k.lastError && (
              <span dir="ltr" className="text-xs text-red-500 max-w-[40ch] truncate" title={k.lastError}>
                {k.lastError}
              </span>
            )}
            <button
              onClick={() => toggle(k)}
              className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold hover:bg-slate-100"
            >
              {k.status === "disabled" ? "تنشيط" : "تعطيل"}
            </button>
            <button
              onClick={() => remove(k)}
              className="rounded-lg border border-red-200 text-red-600 px-3 py-1 text-xs font-semibold hover:bg-red-50"
            >
              حذف
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
