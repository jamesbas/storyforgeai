import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

/**
 * Flat config, replacing `.eslintrc.json` + `next lint` (removed in Next 16).
 *
 * `next lint` linted only the source directories it knew about; `eslint .`
 * walks the whole tree, so build output has to be excluded explicitly or
 * generated webpack chunks get linted.
 */
export default defineConfig([
  globalIgnores([
    ".next/",
    ".next-e2e/",
    ".next-e2e-degraded/",
    "out/",
    "build/",
    "coverage/",
    "playwright-report/",
    "test-results/",
    "projects/",
    "next-env.d.ts",
  ]),
  {
    extends: [...nextCoreWebVitals],
  },
  {
    // SPEC-017: the token counter reads an 11 MB file and must never reach a
    // client bundle. Components count words; the server registers the counter.
    files: ["components/**"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@huggingface/tokenizers", message: "Server-only: count tokens through lib/wangp/prompt-tokens." }],
        patterns: [{ group: ["@/lib/server/*", "**/lib/server/*"], message: "lib/server is server-only." }],
      }],
    },
  },
]);