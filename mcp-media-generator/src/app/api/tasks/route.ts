import { listRecentTasks, taskStats, type TaskStatus, type TaskType } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/tasks?type=&status=&limit= — أحدث المهام + الإحصائيات (تحدّث اللوحة كل 5 ثوانٍ) */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const type = url.searchParams.get("type") as TaskType | null;
  const status = url.searchParams.get("status") as TaskStatus | null;
  const limit = Math.min(50, Math.max(1, Number(url.searchParams.get("limit") ?? 20)));

  const [tasks, stats] = await Promise.all([
    listRecentTasks(limit, { type: type ?? undefined, status: status ?? undefined }),
    taskStats(),
  ]);

  return Response.json({
    ok: true,
    stats,
    tasks: tasks.map((t) => ({
      id: t.id,
      type: t.type,
      model: t.model,
      provider: t.provider,
      status: t.status,
      progress: t.progress,
      prompt: t.prompt.slice(0, 120),
      resultUrls: t.resultUrls ?? [],
      errorMessage: t.errorMessage,
      attempts: t.attempts.length,
      createdAt: t.createdAt,
      completedAt: t.completedAt,
    })),
  });
}
