import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { summarizeDeploymentImpact } from "../../../scripts/release/production.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const PRODUCTION_SCRIPT = path.join(
  REPO_ROOT,
  "scripts/release/production.mjs",
);

const FAKE_GH = `#!/usr/bin/env node
const isList = process.argv.slice(2).some((arg) => arg.includes("/issues"));
if (!isList) process.stdout.write('{"name":"release-blocker"}');
process.exit(0);
`;

const FAKE_BUN = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RELEASE_TEST_BUN_LOG, JSON.stringify(args) + "\\n");
console.log("FAKE_BUN " + args.join(" "));
process.exit(args[1] === process.env.RELEASE_TEST_FAILING_SCRIPT ? 1 : 0);
`;

function which(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} not found on PATH`);
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function releaseSandbox(failingScript = "") {
  const root = mkdtempSync(path.join(tmpdir(), "release-one-profile-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const work = path.join(root, "work");
  const origin = path.join(root, "origin.git");
  mkdirSync(bin);
  mkdirSync(work);
  symlinkSync(which("git"), path.join(bin, "git"));
  symlinkSync(process.execPath, path.join(bin, "node"));
  for (const [name, body] of [
    ["bun", FAKE_BUN],
    ["gh", FAKE_GH],
  ] as const) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const bunLog = path.join(root, "bun.log");
  const env: Record<string, string> = {
    PATH: bin,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    RELEASE_TEST_BUN_LOG: bunLog,
    RELEASE_TEST_FAILING_SCRIPT: failingScript,
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
    }
    return result.stdout.trim();
  };
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
  git(root, "init", "-q", "--bare", origin);
  git(work, "init", "-q", "-b", "production");
  writeFileSync(path.join(work, "a.txt"), "one\n");
  git(work, "add", "a.txt");
  git(work, ...identity, "commit", "-q", "-m", "one");
  git(work, "checkout", "-q", "-b", "develop");
  writeFileSync(path.join(work, "a.txt"), "two\n");
  git(work, ...identity, "commit", "-q", "-am", "two");
  git(work, "remote", "add", "origin", origin);
  git(work, "push", "-q", "origin", "production", "develop");
  const productionBefore = git(origin, "rev-parse", "production");
  return {
    head: git(work, "rev-parse", "HEAD"),
    release(...args: string[]) {
      const result = spawnSync(process.execPath, [PRODUCTION_SCRIPT, ...args], {
        cwd: work,
        env,
        encoding: "utf8",
        timeout: 60_000,
      });
      return {
        status: result.status,
        output: `${result.stdout}\n${result.stderr}`,
      };
    },
    bunCalls: () =>
      existsSync(bunLog)
        ? readFileSync(bunLog, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => JSON.parse(line) as string[])
        : [],
    productionMoved: () =>
      git(origin, "rev-parse", "production") !== productionBefore,
  };
}

describe("production release: one local full profile, at the push (AL-2671)", () => {
  it.skipIf(process.platform === "win32")(
    "reads the required checks on the exact commit after deployment discipline and runs no preflight of its own",
    () => {
      const box = releaseSandbox();
      const result = box.release("--dry-run");
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([
        ["run", "verify:deployment-discipline"],
        ["run", "verify:release-required-checks", "--", "--commit", box.head],
      ]);
      expect(result.output).toContain(
        "==> dry run: git push origin HEAD:production",
      );
      expect(box.productionMoved()).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "stops before the summary and the push when the required checks are not green",
    () => {
      const box = releaseSandbox("verify:release-required-checks");
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(result.output).not.toMatch(/==> pushing /u);
      expect(box.productionMoved()).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "pushes production when the required checks are green",
    () => {
      const box = releaseSandbox();
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.productionMoved()).toBe(true);
    },
  );

  it("names the script the release command runs", () => {
    const scripts = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ).scripts as Record<string, string>;
    expect(scripts["verify:release-required-checks"]).toBe(
      "node scripts/release/required-checks.mjs",
    );
  });
});

describe("production release summary", () => {
  it("summarizes app-only and shared deployment impact", () => {
    expect(
      summarizeDeploymentImpact(["apps/admin/app/(app)/page.tsx"]),
    ).toEqual([
      expect.objectContaining({ app: "admin", build: true }),
      expect.objectContaining({ app: "donor", build: false }),
      expect.objectContaining({ app: "missionary", build: false }),
    ]);

    expect(summarizeDeploymentImpact(["packages/env/src/schema.ts"])).toEqual([
      expect.objectContaining({ app: "admin", build: true }),
      expect.objectContaining({ app: "donor", build: true }),
      expect.objectContaining({ app: "missionary", build: true }),
    ]);
  });
});
