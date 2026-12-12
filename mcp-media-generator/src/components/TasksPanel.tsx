"use client";

import { useCallback, useEffect, useState } from "react";

interface TaskItem {
  id: string;
  type: "image" | "video" | "merge";
  model: string;
  provider: string | null;
  status: "pending" | "processing" | "completed" | "failed";
  progress: number;
  prompt: string;
  resultUrls: string[];
  errorMessage: string | null;
  attempts: number;
  createdAt: string;
}

interface Stats {
  total: number;
  completed: number;
  failed: number;
  processing: number;
}

const typeLabels = { image: "صورة", video: "فيديو", merge: "دمج" } as const;
const statusLabels = {
  pending: "منتظرة",
  processing: "جارية",
  completed: "مكتملة",
  failed: "فاشلة",
} as const;

function StatusBadge({ status }: { status: TaskItem["status"] }) {
  const cls =
    status === "completed"
      ? "bg-green-100 text-green-700"
      : status === "failed"
        ? "bg-red-100 text-red-700"
        : "bg-blue-100 text-blue-700";
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{statusLabels[status]}</span>;
}

/** بطاقة ب) لوحة المهام — شرائح إحصائيات + قائمة أحدث المهام تتحدث تلقائيًا كل ~5 ثوانٍ */
export default function TasksPanel() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [tasks, setTasks] = useState<TaskItem[]>([]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/tasks?limit=20", { cache: "no-store" });
      const json = (await res.json()) as { ok: boolean; stats: Stats; tasks: TaskItem[] };
      if (json.ok) {
        setStats(json.stats);
        setTasks(json.tasks);
      }
    } catch {
      // تجاهل أخطاء الشبكة العابرة — التحديث التالي بعد 5 ثوانٍ
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 5_000);
    return () => clearInterval(t);
  }, [load]);

  const statCards = [
    { label: "الإجمالي", value: stats?.total ?? 0, cls: "text-slate-800" },
    { label: "مكتملة", value: stats?.completed ?? 0, cls: "text-green-600" },
    { label: "فاشلة", value: stats?.failed ?? 0, cls: "text-red-600" },
    { label: "جارية", value: stats?.processing ?? 0, cls: "text-blue-600" },
  ];

  return (
    <section className="rounded-2xl bg-white shadow-sm border border-slate-200 p-5">
      <h2 className="text-xl font-bold mb-3">لوحة المهام</h2>

      <div className="grid grid-cols-4 gap-3 mb-4">
        {statCards.map((s) => (
          <div key={s.label} className="rounded-xl border border-slate-200 p-3 text-center">
            <div className={`text-2xl font-bold ${s.cls}`}>{s.value}</div>
            <div className="text-xs text-slate-500">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="space-y-3">
        {tasks.length === 0 && <p className="text-sm text-slate-400">لا توجد مهام بعد.</p>}
        {tasks.map((t) => (
          <div key={t.id} className="rounded-xl border border-slate-200 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold">
                {typeLabels[t.type]}
              </span>
              <StatusBadge status={t.status} />
              <code dir="ltr" className="text-xs font-mono text-slate-500 truncate max-w-[26ch]" title={t.id}>
                {t.id}
              </code>
              <span dir="ltr" className="text-xs text-slate-400 font-mono truncate max-w-[30ch]" title={t.model}>
                {t.model}
              </span>
              <span className="flex-1" />
              <span className="text-xs text-slate-400">
                {new Date(t.createdAt.replace(" ", "T")).toLocaleString("ar")}
              </span>
            </div>

            {(t.status === "processing" || t.status === "pending") && (
              <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-brand-500 transition-all"
                  style={{ width: `${t.progress}%` }}
                />
              </div>
            )}

            {t.prompt && <p className="text-sm text-slate-600 line-clamp-2">{t.prompt}</p>}

            {t.status === "completed" && t.resultUrls.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {t.resultUrls.map((u, i) => (
                  <a
                    key={i}
                    href={u}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg bg-brand-50 border border-brand-100 text-brand-700 px-3 py-1 text-xs font-semibold hover:bg-brand-100"
                  >
                    فتح الرابط {t.resultUrls.length > 1 ? i + 1 : ""}
                  </a>
                ))}
              </div>
            )}

            {t.status === "failed" && t.errorMessage && (
              <p className="text-xs text-red-600">الخطأ: {t.errorMessage}</p>
            )}

            <div className="text-xs text-slate-400">
              المحاولات: {t.attempts} {t.provider ? `· عبر ${t.provider}` : ""}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
