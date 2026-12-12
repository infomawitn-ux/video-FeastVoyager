import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { resolveModel } from "@/lib/models";
import { runGeneration, refreshTask } from "@/lib/runner";
import { runMerge, refreshMergeTask } from "@/lib/merge-runner";
import { getTask, listRecentTasks } from "@/lib/db";
import { formatListMedia, formatTaskReply, mergeTooFewReply, mergeTooManyReply, noKeysReply, taskNotFoundReply } from "@/lib/replies";
import { SERVER_INFO, SERVER_INSTRUCTIONS } from "@/lib/server-info";

/**
 * خادم MCP على /mcp — نقل Streamable HTTP عبر SDK الرسمي (McpServer + StreamableHTTPServerTransport)
 * داخل mcp-handler (محوّل Vercel الرسمي). POST لرسائل JSON-RPC، DELETE لإنهاء الجلسة.
 * runtime="nodejs" و dynamic="force-dynamic" إلزاميان.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** وصف الأدوات بالإنجليزية الدقيقة (العميل يقرأها) — النتائج تُصاغ بالعربية */
const TOOL_DESCRIPTIONS = {
  generateImage:
    "Generate an image with gpt-image-2-6/flare-text-to-image (automatic failover across all active keys). Returns the ready image URL if it completes within the wait window; otherwise returns a task_id — call get_task every ~10 seconds until completed, then show the URL and stop.",
  generateVideo:
    "Generate a video with grok-imagine-video-1-5-preview (native synchronized audio, optional image-to-video). Videos take minutes: short wait with live progress streaming, then a task_id — track it with get_task every ~10 seconds.",
  mergeVideos:
    "Merge several clips into ONE final video in the given order. Pass 'urls' (public direct video links — like generate_video results) or 'task_ids' (completed video tasks, resolved from the database in this order — ideal after generating several clips). Merging is usually fast: short wait with progress streaming, then a merge task_id — track it with get_task. Note: the merged file is stored on the merging service for ~24 hours only — tell the user to watch/download it promptly.",
  getTask:
    "Track any task by its id — image/video generation AND merging (reads the Turso database and refreshes live from the provider/service while processing). Poll it every ~10 seconds; when completed you will find the result URLs — show them to the user and stop polling.",
  listMedia:
    "Latest images/videos/merges stored with their URLs from the database (no regeneration) — to recall previous results.",
};

/** استخراج progressToken من الطلب (يتذكره العميل في _meta) */
function progressTokenOf(extra: unknown): string | number | undefined {
  const e = extra as { _meta?: { progressToken?: string | number }; progressToken?: string | number } | undefined;
  return e?._meta?.progressToken ?? e?.progressToken;
}

/** بث إشعار تقدم عربي كل فترة — فقط إذا زوّد العميل الطلب بـ progressToken */
function makeNotify(extra: unknown) {
  const token = progressTokenOf(extra);
  return async (progress: number, total: number, message: string): Promise<void> => {
    if (token === undefined || token === null) return;
    const e = extra as { sendNotification?: (n: unknown) => Promise<void> };
    try {
      await e.sendNotification?.({
        method: "notifications/progress",
        params: { progressToken: token, progress, total, message },
      });
    } catch {
      // بث التقدم إضافي — لا نُفشل المهمة إن فشل الإشعار
    }
  };
}

/** تحويل نتيجة عربية إلى شكل أداة MCP */
function toolText(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

/**
 * غلافة أمان: أي خطأ داخلي غير متوقع (شبكة/قاعدة) لا يسرّب تفاصيله للعميل —
 * رسالة عربية عامة فقط، والسجل الكامل يبقى في السيرفر.
 */
function safe<A>(fn: (args: A, extra: unknown) => Promise<ReturnType<typeof toolText>>) {
  return async (args: A, extra: unknown): Promise<ReturnType<typeof toolText>> => {
    try {
      return await fn(args, extra);
    } catch (err) {
      console.error("[mcp] internal tool error:", err);
      return toolText("❌ حدث خطأ داخلي غير متوقع — أعد المحاولة بعد لحظات.", true);
    }
  };
}

const handler = createMcpHandler(
  (server) => {
    /* ─────────────── 1) generate_image ─────────────── */
    server.tool(
      "generate_image",
      TOOL_DESCRIPTIONS.generateImage,
      {
        prompt: z.string().min(1).describe("What to draw. Detailed prompts give better results."),
        model: z
          .enum(["gpt-image-2-6/flare-text-to-image", "gpt-image-2.6/flare-text-to-image"])
          .default("gpt-image-2-6/flare-text-to-image"),
        aspect_ratio: z
          .enum(["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21", "3:1", "1:3"])
          .default("auto"),
        resolution: z.enum(["1K", "2K", "4K"]).default("1K"),
        background: z.enum(["auto", "transparent", "opaque"]).default("auto").describe("Only applied at 1K."),
        output_format: z.enum(["png", "jpeg", "webp", "gif"]).default("png"),
        wait_seconds: z.number().int().min(0).max(240).default(90),
      },
      safe(async (args, extra) => {
        const modelDef = resolveModel(args.model, "image")!;
        const result = await runGeneration({
          type: "image",
          modelDef,
          prompt: args.prompt,
          input: {
            prompt: args.prompt,
            aspectRatio: args.aspect_ratio,
            resolution: args.resolution,
            background: args.background,
            outputFormat: args.output_format,
          },
          waitSeconds: args.wait_seconds,
          notify: makeNotify(extra),
        });
        if (result.noKeys) {
          const r = noKeysReply(modelDef.canonical);
          return toolText(r.text, r.isError);
        }
        const reply = formatTaskReply(result.task!);
        return toolText(reply.text, reply.isError);
      })
    );

    /* ─────────────── 2) generate_video ─────────────── */
    server.tool(
      "generate_video",
      TOOL_DESCRIPTIONS.generateVideo,
      {
        prompt: z.string().max(4096).describe("Scene description. Dialogue in the prompt is spoken in the video."),
        image_url: z.string().optional().describe("Optional public image URL as the first frame (image-to-video)."),
        model: z
          .enum(["grok-imagine-video-1-5-preview", "grok-imagine-video-1.5-preview"])
          .default("grok-imagine-video-1-5-preview"),
        aspect_ratio: z.enum(["auto", "1:1", "16:9", "9:16", "3:2", "2:3"]).default("auto"),
        resolution: z.enum(["480p", "720p", "1080p"]).default("480p"),
        enable_audio: z.boolean().default(true),
        duration: z.number().int().min(1).max(15).default(8).describe("Duration in seconds."),
        wait_seconds: z.number().int().min(0).max(240).default(25),
      },
      safe(async (args, extra) => {
        const modelDef = resolveModel(args.model, "video")!;
        const result = await runGeneration({
          type: "video",
          modelDef,
          prompt: args.prompt,
          input: {
            prompt: args.prompt,
            imageUrl: args.image_url,
            aspectRatio: args.aspect_ratio,
            resolution: args.resolution,
            enableAudio: args.enable_audio,
            duration: args.duration,
          },
          waitSeconds: args.wait_seconds,
          notify: makeNotify(extra),
        });
        if (result.noKeys) {
          const r = noKeysReply(modelDef.canonical);
          return toolText(r.text, r.isError);
        }
        const reply = formatTaskReply(result.task!);
        return toolText(reply.text, reply.isError);
      })
    );

    /* ─────────────── 3) merge_videos ─────────────── */
    server.tool(
      "merge_videos",
      TOOL_DESCRIPTIONS.mergeVideos,
      {
        urls: z
          .array(z.string())
          .optional()
          .describe("Public direct video URLs (http/https), 2-10 items, in merge order — the first clip starts the final video."),
        task_ids: z
          .array(z.string())
          .optional()
          .describe("Alternative to urls: task_ids of COMPLETED video generation tasks (2-10 items) — their result URLs are merged in this order."),
        wait_seconds: z.number().int().min(0).max(240).default(60),
      },
      safe(async (args, extra) => {
        if ((!args.urls || args.urls.length < 2) && (!args.task_ids || args.task_ids.length < 2)) {
          const r = mergeTooFewReply();
          return toolText(r.text, r.isError);
        }
        const total = (args.urls?.length ?? 0) + (args.task_ids?.length ?? 0);
        if (total > 10) {
          const r = mergeTooManyReply();
          return toolText(r.text, r.isError);
        }
        const result = await runMerge({
          urls: args.urls,
          taskIds: args.task_ids,
          waitSeconds: args.wait_seconds,
          notify: makeNotify(extra),
        });
        if ("errorText" in result) {
          return toolText(result.errorText, true);
        }
        const reply = formatTaskReply(result.task);
        return toolText(reply.text, reply.isError);
      })
    );

    /* ─────────────── 4) get_task ─────────────── */
    server.tool(
      "get_task",
      TOOL_DESCRIPTIONS.getTask,
      { task_id: z.string().min(1) },
      safe(async (args, extra) => {
        const notify = makeNotify(extra);
        let task = await getTask(args.task_id);
        if (!task) {
          const r = taskNotFoundReply(args.task_id);
          return toolText(r.text, r.isError);
        }
        // تحديث حي من المزود/خدمة الدمج للمهام الجارية
        task = task.type === "merge" ? await refreshMergeTask(task, notify) : await refreshTask(task, notify);
        const reply = formatTaskReply(task);
        return toolText(reply.text, reply.isError);
      })
    );

    /* ─────────────── 5) list_media ─────────────── */
    server.tool(
      "list_media",
      TOOL_DESCRIPTIONS.listMedia,
      {
        type: z.enum(["image", "video", "merge"]).optional(),
        status: z.enum(["completed", "failed", "processing"]).optional(),
        limit: z.number().int().min(1).max(50).default(10),
      },
      safe(async (args) => {
        const tasks = await listRecentTasks(args.limit, {
          type: args.type,
          status: args.status,
        });
        return toolText(formatListMedia(tasks, { type: args.type, status: args.status }));
      })
    );
  },
  {
    // هوية السيرفر حسب المواصفة + تعليمات الاستخدام الجاهزة للعميل
    serverInfo: SERVER_INFO,
    instructions: SERVER_INSTRUCTIONS,
  },
  {
    basePath: "/", // المسار هو /mcp مباشرة (route.ts في src/app/mcp)
    maxDuration: 300, // نافذة الانتظار قد تصل 240 ثانية — نسمح بمهلة كافية على Vercel
    verboseLogs: false,
  }
);

/** حماية اختيارية بـ Bearer token: إن ضُبط MCP_ACCESS_TOKEN يُطلب على /mcp */
async function authedHandler(req: Request): Promise<Response> {
  const required = process.env.MCP_ACCESS_TOKEN;
  if (required) {
    const auth = req.headers.get("authorization") ?? "";
    if (auth !== `Bearer ${required}`) {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Unauthorized — MCP_ACCESS_TOKEN مطلوب" }, id: null }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
  }
  return handler(req);
}

export { authedHandler as GET, authedHandler as POST, authedHandler as DELETE };
