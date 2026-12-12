"use client";

import { useEffect, useState } from "react";

interface Health {
  ok: boolean;
  database: string;
  mcpEndpoint: string;
  merger: { base: string; healthy: boolean };
  authRequired: boolean;
}

/** شارة الحالة في الهيدر: «Turso متصل» خضراء / «غير متصل» حمراء + حالة خدمة الدمج */
export default function HealthBadge() {
  const [health, setHealth] = useState<Health | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const json = (await res.json()) as Health;
        if (alive) setHealth(json);
      } catch {
        if (alive) setHealth(null);
      }
    };
    load();
    const t = setInterval(load, 10_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const connected = health?.database === "turso-connected";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ${
          connected ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
        }`}
      >
        <span className={`h-2 w-2 rounded-full ${connected ? "bg-green-500" : "bg-red-500"}`} />
        {connected ? "Turso متصل" : "غير متصل"}
      </span>
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ${
          health?.merger?.healthy ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
        }`}
        title={health?.merger?.base}
      >
        خدمة الدمج: {health?.merger?.healthy ? "جاهزة" : "غير جاهزة"}
      </span>
      {health?.authRequired && (
        <span className="rounded-full bg-blue-100 px-3 py-1 text-sm text-blue-700">/mcp محمي بـ Bearer token</span>
      )}
    </div>
  );
}
