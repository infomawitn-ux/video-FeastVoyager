import HealthBadge from "@/components/HealthBadge";
import KeyManager from "@/components/KeyManager";
import TasksPanel from "@/components/TasksPanel";
import ConnectCard from "@/components/ConnectCard";

/** الصفحة الواحدة (Dashboard): هيدر الحالة + ثلاث بطاقات: المفاتيح، المهام، الربط */
export default function Home() {
  return (
    <main className="mx-auto max-w-6xl px-4 py-8 space-y-8">
      <header className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold">MCP Media Generator</h1>
          <p className="text-slate-500 mt-1 text-sm sm:text-base">
            خادم MCP لتوليد الصور والفيديو بالذكاء الاصطناعي ودمج المقاطع — إدارة المفاتيح والمهام وإعدادات الربط
          </p>
        </div>
        <HealthBadge />
      </header>

      <KeyManager />
      <TasksPanel />
      <ConnectCard />

      <footer className="text-center text-xs text-slate-400 pt-4">
        روابط الوسائط تُخزَّن فقط — لا يُنزَّل أي ملف وسائط على السيرفر. التبديل بين المفاتيح تسلسلي صارم وآمن.
      </footer>
    </main>
  );
}
