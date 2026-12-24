"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRun, AgentRunResult } from "@/lib/services/agent-runs";

type Followed = {
  run: AgentRun | null;
  /** How the last background job ended. */
  last: AgentRunResult | null;
  /** The one-scene render in progress, by name. */
  render: string | null;
};
const NOTHING: Followed = { run: null, last: null, render: null };

/**
 * Which agent the server thinks is running for this project, and how far it is.
 *
 * A run outlives the component that started it: navigate away mid-run and the
 * agent keeps working, but a remounted screen knew nothing about it, unlocked
 * its buttons and invited a second run onto a GPU already busy with the first.
 * The server holds the truth, so both the Agentic Canvas and the Storyboard
 * screen read it back from here rather than trusting their own state.
 *
 * `onFinished` fires when there is new output worth reloading: a run this hook
 * was watching has gone, one in progress has saved something, or a one-scene
 * render has ended. The last matters because the page that asked for a preview
 * may have been reloaded since, and nothing else would tell it the picture came.
 */
export function useAgentRun(
  projectId: string,
  onFinished?: () => void,
): Followed & {
  agentKey: string | null;
  agentName: string | null;
  /** Look at once, for a page that has just started something. */
  follow: () => void;
} {
  const [state, setState] = useState<Followed>(NOTHING);
  const seen = useRef<Followed>(NOTHING);
  const look = useRef<() => void>(() => undefined);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      let next = seen.current;
      try {
        const res = await fetch(`/api/projects/${projectId}/agent-run`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as Partial<Followed>;
        if (cancelled) return;
        next = { run: body.run ?? null, last: body.last ?? null, render: body.render ?? null };
        const before = seen.current;
        seen.current = next;
        setState(next);
        const saved = next.run && before.run && (next.run.progress?.saved ?? 0) !== (before.run.progress?.saved ?? 0);
        if ((before.run && !next.run) || (before.render && !next.render) || saved) onFinished?.();
      } catch {
        // Transient: the next tick tries again.
      } finally {
        // Asked to look now while an answer was on its way, there would be two of these.
        clearTimeout(timer);
        if (!cancelled) timer = setTimeout(() => void poll(), next.run?.progress ? 1500 : 3000);
      }
    };

    look.current = () => {
      clearTimeout(timer);
      void poll();
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // `onFinished` is deliberately not a dependency: callers pass an inline
    // closure, and re-subscribing on every render would restart the poll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const follow = useCallback(() => look.current(), []);
  return { ...state, follow, agentKey: state.run?.agentKey ?? null, agentName: state.run?.agentName ?? null };
}