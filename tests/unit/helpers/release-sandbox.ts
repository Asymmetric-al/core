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
export const CORE_PUSH_URL = "https://github.com/Asymmetric-al/core.git";
export const PRODUCTION_SCRIPT = path.join(
  REPO_ROOT,
  "scripts/release/production.mjs",
);
const PRE_PUSH_SCRIPT = path.join(REPO_ROOT, "scripts/git/pre-push.mjs");

export type HookKind = "release" | "proof-removed" | "none";

export function which(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, name);
    if (dir && existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} not found on PATH`);
}

export function writeFakeGit(bin: string, address: string = CORE_PUSH_URL) {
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
      'if (args[0] === "remote" && args[1] === "get-url") {',
      `  process.stdout.write(${JSON.stringify(`${address}\n`)});`,
      "  process.exit(0);",
      "}",
      `const result = spawnSync(${JSON.stringify(which("git"))}, args, { stdio: "inherit" });`,
      "process.exit(result.status === null ? 1 : result.status);",
      "",
    ].join("\n"),
  );
  chmodSync(file, 0o755);
}

export function installPrePushHook(work: string, kind: HookKind = "release") {
  if (kind === "none") return;
  const hooks = path.join(work, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  const file = path.join(hooks, "pre-push");
  const remove =
    kind === "proof-removed" ? 'rm -f "$ASYM_RELEASE_PRODUCTION_PROOF"\n' : "";
  writeFileSync(
    file,
    `#!/bin/sh\n${remove}exec node "${PRE_PUSH_SCRIPT}" "$@"\n`,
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
if (args[1] && args[1] === process.env.RELEASE_TEST_MOVE_HEAD_AT) {
  spawnSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "moved"],
    { stdio: "ignore" },
  );
}
process.exit(args[1] && args[1] === process.env.RELEASE_TEST_FAILING_SCRIPT ? 1 : 0);
`;

const fakeSsh = (hostname: string) => `#!/usr/bin/env node
process.stdout.write("user git\\nhostname ${hostname}\\nport 22\\nproxycommand none\\n");
`;

const roots: string[] = [];

export function removeReleaseSandboxes() {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}

export function createReleaseSandbox({
  hook = "release",
  address = CORE_PUSH_URL,
  failingScript = "",
  moveHeadAt = "",
  sshConnectsTo = "",
}: {
  hook?: HookKind;
  address?: string;
  failingScript?: string;
  moveHeadAt?: string;
  sshConnectsTo?: string;
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "release-sandbox-"));
  roots.push(root);
  const bin = path.join(root, "bin");
  const work = path.join(root, "work");
  const origin = path.join(root, "origin.git");
  mkdirSync(bin);
  mkdirSync(work);
  writeFakeGit(bin, address);
  symlinkSync(process.execPath, path.join(bin, "node"));
  for (const [name, body] of [
    ["bun", FAKE_BUN],
    ["gh", FAKE_GH],
    ...(sshConnectsTo ? [["ssh", fakeSsh(sshConnectsTo)] as const] : []),
  ] as const) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  for (const tool of ["sh", "rm"]) {
    symlinkSync(which(tool), path.join(bin, tool));
  }
  const bunLog = path.join(root, "bun.log");
  const gitLog = path.join(root, "git.log");
  const env: Record<string, string> = {
    PATH: bin,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    RELEASE_TEST_BUN_LOG: bunLog,
    RELEASE_TEST_FAILING_SCRIPT: failingScript,
    RELEASE_TEST_MOVE_HEAD_AT: moveHeadAt,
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
  installPrePushHook(work, hook);
  const productionBefore = git(origin, "rev-parse", "production");
  const lines = (file: string) =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];
  return {
    head: git(work, "rev-parse", "HEAD"),
    productionBefore,
    release(args: string[] = [], more: Record<string, string> = {}) {
      const result = spawnSync(process.execPath, [PRODUCTION_SCRIPT, ...args], {
        cwd: work,
        env: { ...env, RELEASE_TEST_GIT_LOG: gitLog, ...more },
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
  };
}
