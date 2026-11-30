import { spawnSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");

type Outcome = {
  built: boolean;
  loaded: string[];
  failures: Array<{
    name: string;
    code: string | number | null;
    message: string;
  }>;
};

function loadUnderTheFlag(): Outcome {
  const run = spawnSync("bun", ["scripts/verify/server-entries-load.mjs"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_BINARY: process.execPath },
  });
  const line = run.stdout.trim().split("\n").at(-1) ?? "";
  expect(line, run.stderr).toMatch(/^\{/);
  return JSON.parse(line) as Outcome;
}

const POSTS_ENTRIES = [
  "@asym/api/posts",
  "@asym/api/posts/post",
  "@asym/api/posts/like",
  "@asym/api/posts/fire",
  "@asym/api/posts/prayer",
  "@asym/api/posts/withdraw",
  "@asym/api/admin/posts",
  "@asym/api/admin/posts/post",
  "@asym/api/admin/posts/review",
  "@asym/lib/posts/link-policy",
  "@asym/lib/html/sanitize",
  "@asym/lib/components/safe-html",
];

describe("AL-2671 hotfix: every server entry loads on a Node that cannot require() an ES module, as the hosting runtime", () => {
  it("loads each route-handler entry of packages/api, the post link policy, the HTML sanitizer and SafeHtml under --no-experimental-require-module", () => {
    const outcome = loadUnderTheFlag();
    expect(outcome.built).toBe(true);
    expect(outcome.failures).toEqual([]);
    for (const name of POSTS_ENTRIES)
      expect(outcome.loaded, name).toContain(name);
    expect(outcome.loaded.length).toBeGreaterThan(200);
  }, 300_000);
});
