"use client";

import { useEffect, useState } from "react";
import type { LlmThroughput } from "@/lib/services/llm-runtime-service";

const POLL_MS = 1000;
const n = (value: number) => Math.round(value).toLocaleString("en-US");

/**
 * Live tokens per second from WanGP's engine while an agent runs.
 *
 * LM Studio shows this in its own window; WanGP's engine runs out of sight, so
 * StoryForgeAI polls it instead. Renders nothing when another engine plans, or
 * while nothing is running, and polls only while `active`. Between the calls
 * of a multi-call agent it shows the call that just finished.
 */
export function LlmThroughputMeter({ active }: { active: boolean }) {
  const [reading, setReading] = useState<LlmThroughput | null>(null);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const res = await fetch("/api/llm/throughput", { cache: "no-store" });
        if (res.ok && !cancelled) setReading((await res.json()) as LlmThroughput);
      } catch {
        // The meter is a convenience; a missed reading just waits for the next.
      }
      // Scheduled after the answer, never on a fixed interval, so a slow reply cannot stack requests.
      if (!cancelled) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [active]);

  if (!active || reading?.engine !== "wangp") return null;
  const { activity, last } = reading;
  const text = activity
    ? activity.phase === "reading"
      ? activity.warmingUp
        ? "Warming up the engine…"
        : `Reading ${n(activity.promptTokens)}-token prompt…`
      : `${n(activity.tokensPerSecond)} tok/s · ${n(activity.completionTokens)} tokens`
    : last
      ? `Last call ${n(last.tokensPerSecond)} tok/s · ${n(last.completionTokens)} tokens`
      : "Waiting for the model…";
  const detail = activity
    ? `${n(activity.promptTokens)}-token prompt, ${n(activity.seconds)} s so far, up to ${n(activity.maxTokens)} tokens`
    : last
      ? `${n(last.promptTokens)}-token prompt read at ${n(last.readTokensPerSecond)} tok/s; written in ${last.seconds.toFixed(1)} s`
      : undefined;

  return (
    <span
      role="status"
      aria-live="off"
      title={detail}
      data-testid="llm-throughput"
      className="rounded-md border border-accent/30 bg-accent/10 px-2 py-1 text-xs tabular-nums text-accent"
    >
      {text}
    </span>
  );
}
