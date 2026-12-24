"use client";

import type { ReactNode } from "react";

/** Points at a closed heading and down from an open one. `className` says when it turns. */
export function DisclosureArrow({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 8 12" aria-hidden="true" className={`mt-1 h-3 w-2 shrink-0 fill-slate-400 transition-transform ${className}`}>
      <path d="M0 0l8 6-8 6z" />
    </svg>
  );
}

/**
 * A settings block that starts closed.
 *
 * Native `<details>`, so expand/collapse, keyboard operation and focus are the
 * browser's rather than ours. The heading stays inside `<summary>` so the page
 * can still be navigated by heading while every section is shut.
 */
export function CollapsibleSection({
  title,
  description,
  defaultOpen = false,
  testId,
  status,
  children,
}: {
  title: string;
  description?: ReactNode;
  defaultOpen?: boolean;
  testId?: string;
  /** Shown at the right of the heading, open or shut. Text only, like the rest of the summary. */
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      data-testid={testId}
      className="group rounded-lg border border-white/10 bg-panel/40"
    >
      {/* Only phrasing and heading content is valid inside summary — no <div>/<p>. */}
      <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] items-start gap-x-3 rounded-lg p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
        <DisclosureArrow className="group-open:rotate-90" />
        <h2 className="font-semibold">{title}</h2>
        <span className="text-xs">{status}</span>
        {description ? (
          <span className="col-span-2 col-start-2 mt-1 text-xs text-slate-500">{description}</span>
        ) : null}
      </summary>
      <div className="space-y-4 border-t border-white/10 p-4">{children}</div>
    </details>
  );
}
