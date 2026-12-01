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

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
export const PRODUCTION_SCRIPT = path.join(
  REPO_ROOT,
  "scripts/release/production.mjs",
);
const PRE_PUSH_SCRIPT = path.join(REPO_ROOT, "scripts/git/pre-push.mjs");

export type HookKind = "release" | "proof-removed" | "mirror-first" | "none";
export type DuringTheGate =
  "" | "commit" | "away-and-back" | "edit-tracked" | "leave-untracked";

function which(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} not found on PATH`);
}

function writeLoggingGit(bin: string) {
  const file = path.join(bin, "git");
  writeFileSync(
    file,
    [
      "#!/usr/bin/env node",
      'const fs = require("node:fs");',
      'const { spawnSync } = require("node:child_process");',
      "const args = process.argv.slice(2);",
      "if (process.env.RELEASE_TEST_GIT_LOG) {",
      '  fs.appendFileSync(process.env.RELEASE_TEST_GIT_LOG, JSON.stringify(args) + "\\n");',
      "}",
      `const result = spawnSync(${JSON.stringify(which("git"))}, args, { stdio: "inherit" });`,
      "process.exit(result.status === null ? 1 : result.status);",
      "",
    ].join("\n"),
  );
  chmodSync(file, 0o755);
}

const HOOK_PRELUDE: Record<Exclude<HookKind, "none">, string> = {
  release: "",
  "proof-removed": 'rm -f "$ASYM_RELEASE_PRODUCTION_PROOF"\n',
  "mirror-first":
    'if [ "$1" = "origin" ]; then\n  git push -q mirror "$RELEASE_TEST_COMMIT:refs/heads/production" </dev/null || exit 1\nfi\n',
};

function installPrePushHook(work: string, kind: HookKind) {
  if (kind === "none") return;
  const hooks = path.join(work, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  const file = path.join(hooks, "pre-push");
  writeFileSync(
    file,
    `#!/bin/sh\n${HOOK_PRELUDE[kind]}exec node "${PRE_PUSH_SCRIPT}" "$@"\n`,
  );
  chmodSync(file, 0o755);
}

const FAKE_GH = `#!/usr/bin/env node
const isList = process.argv.slice(2).some((arg) => arg.includes("/issues"));
if (!isList) process.stdout.write('{"name":"release-blocker"}');
process.exit(0);
`;

const FAKE_BUN = `#!/usr/bin/env node
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.RELEASE_TEST_BUN_LOG, JSON.stringify(args) + "\\n");
console.log("FAKE_BUN " + args.join(" "));
const git = (...rest) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...rest], { stdio: "ignore" });
const during = args[1] === "ci:preflight" ? process.env.RELEASE_TEST_DURING_GATE : "";
if (during === "commit") git("commit", "-q", "--allow-empty", "-m", "moved");
if (during === "away-and-back") {
  git("checkout", "-q", "--detach", "HEAD~1");
  git("checkout", "-q", "develop");
}
if (during === "edit-tracked") fs.appendFileSync("a.txt", "edited\\n");
if (during === "leave-untracked") fs.writeFileSync("left-by-the-gate.tmp", "x\\n");
process.exit(args[1] && args[1] === process.env.RELEASE_TEST_FAILING_SCRIPT ? 1 : 0);
`;

const roots: string[] = [];

export function removeReleaseSandboxes() {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}

export function createReleaseSandbox({
  hook = "release",
  failingScript = "",
  duringTheGate = "",
}: {
  hook?: HookKind;
  failingScript?: string;
  duringTheGate?: DuringTheGate;
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "release-sandbox-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const work = path.join(root, "work");
  const origin = path.join(root, "origin.git");
  const mirror = path.join(root, "mirror.git");
  mkdirSync(bin);
  mkdirSync(work);
  writeLoggingGit(bin);
  symlinkSync(process.execPath, path.join(bin, "node"));
  for (const [name, body] of [
    ["bun", FAKE_BUN],
    ["gh", FAKE_GH],
  ] as const) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  symlinkSync(which("rm"), path.join(bin, "rm"));
  const bunLog = path.join(root, "bun.log");
  const gitLog = path.join(root, "git.log");
  const env: Record<string, string> = {
    PATH: bin,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    RELEASE_TEST_BUN_LOG: bunLog,
    RELEASE_TEST_FAILING_SCRIPT: failingScript,
    RELEASE_TEST_DURING_GATE: duringTheGate,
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
  git(root, "init", "-q", "--bare", mirror);
  git(work, "init", "-q", "-b", "production");
  writeFileSync(path.join(work, "a.txt"), "one\n");
  git(work, "add", "a.txt");
  git(work, ...identity, "commit", "-q", "-m", "one");
  git(work, "checkout", "-q", "-b", "develop");
  writeFileSync(path.join(work, "a.txt"), "two\n");
  git(work, ...identity, "commit", "-q", "-am", "two");
  git(work, "remote", "add", "origin", origin);
  git(work, "remote", "add", "mirror", mirror);
  git(work, "push", "-q", "origin", "production", "develop");
  git(work, "push", "-q", "mirror", "production");
  installPrePushHook(work, hook);
  const head = git(work, "rev-parse", "HEAD");
  const productionBefore = git(origin, "rev-parse", "production");
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];
  return {
    head,
    productionBefore,
    release(args: string[] = [], more: Record<string, string> = {}) {
      const result = spawnSync(process.execPath, [PRODUCTION_SCRIPT, ...args], {
        cwd: work,
        env: {
          ...env,
          RELEASE_TEST_GIT_LOG: gitLog,
          RELEASE_TEST_COMMIT: head,
          ...more,
        },
        encoding: "utf8",
        timeout: 120_000,
      });
      return {
        status: result.status,
        output: `${result.stdout}\n${result.stderr}`,
      };
    },
    bunCalls: () => lines(bunLog),
    gitCalls: () => lines(gitLog),
    production: () => git(origin, "rev-parse", "production"),
    mirrored: () => git(mirror, "rev-parse", "production"),
  };
}
