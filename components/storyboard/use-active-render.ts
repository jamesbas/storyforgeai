"use client";

import { useEffect, useState } from "react";
import type { ActiveRender } from "@/lib/services/active-render";

const POLL_MS = 1000;

/**
 * The image this project is rendering right now, or null.
 *
 * Asks once on load, so a render started from another tab still shows, then
 * keeps asking while `active` or while there is one to follow. One empty answer
 * is ignored: between a scene's two frames there is briefly no job, and the
 * panel would otherwise vanish and return.
 */
export function useActiveRender(projectId: string, active: boolean): ActiveRender | null {
  const [render, setRender] = useState<ActiveRender | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let following = false;
    let misses = 0;
    const tick = async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}/active-render`, { cache: "no-store" });
        const next = res.ok ? ((await res.json()) as { render?: ActiveRender | null }).render ?? null : null;
        if (cancelled) return;
        misses = next ? 0 : misses + 1;
        following = Boolean(next) || (following && misses < 2);
        if (next || misses >= 2 || !active) setRender(next);
      } catch {
        // A missed reading waits for the next; the queue reports real failures.
      }
      // Scheduled after the answer, so a slow reply cannot stack requests.
      if (!cancelled && (active || following)) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, active]);

  return render;
}