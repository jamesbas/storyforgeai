import type { PromptTokenizerId } from "@/lib/wangp/image-capabilities";

/**
 * Exact prompt-token counters, registered once by the server at startup
 * (SPEC-017).
 *
 * The length check that reads these, `imagePromptWarnings`, runs in the
 * browser as well as at more than twenty server call sites. A registry lets
 * the server opt in once while the browser, which never registers anything,
 * keeps estimating in words. Pure and client-safe: it holds functions handed
 * to it and never loads a tokenizer itself.
 */

export type PromptTokenCounter = (text: string) => number;

/**
 * On `globalThis`, like the queues: Next.js bundles `instrumentation.ts`
 * apart from the route handlers, so a module-level map filled at startup
 * would not be the one a route reads.
 */
const globalRef = globalThis as unknown as {
  __storyforgePromptTokenizers?: Map<PromptTokenizerId, PromptTokenCounter>;
};
const counters = (globalRef.__storyforgePromptTokenizers ??= new Map());

export function registerPromptTokenizer(id: PromptTokenizerId, count: PromptTokenCounter): void {
  counters.set(id, count);
}

/** For tests: forget every counter, or one. */
export function resetPromptTokenizers(id?: PromptTokenizerId): void {
  if (id) counters.delete(id);
  else counters.clear();
}

/**
 * The exact token count of `text` for this encoder, or undefined when the
 * encoder has no verified tokenizer, none is registered for it, or counting
 * fails, so the caller falls back to its word estimate.
 */
export function promptTokens(text: string, encoder: { tokenizer?: PromptTokenizerId }): number | undefined {
  const count = encoder.tokenizer ? counters.get(encoder.tokenizer) : undefined;
  if (!count) return undefined;
  try {
    return count(text);
  } catch {
    return undefined;
  }
}
