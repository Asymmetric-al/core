import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { digest } from "../../../scripts/agent-eval/reports.mjs";
import { loadCases, prepare } from "../../../scripts/agent-eval/run.mjs";

const profile = {
  source: "worktree",
  effort: "medium",
  instructions: "Use the local project tools.",
  guideLookup: true,
};

const selector = "scripts/verify/tests-naming-changes.mjs";

function checkout() {
  mkdirSync(".tmp", { recursive: true });
  const cwd = mkdtempSync(path.resolve(".tmp/replay-environment-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));

  for (const file of [
    "AGENTS.md",
    "scripts/AGENTS.md",
    "scripts/agent-eval",
    "scripts/lib/invoked-directly.mjs",
    "scripts/next-guide.mjs",
    "scripts/sync-next-docs.mjs",
    selector,
  ]) {
    cpSync(file, path.join(cwd, file), { recursive: true });
  }

  execFileSync("git", ["init", "-q", "--template="], { cwd });
  execFileSync("git", ["add", "AGENTS.md", "scripts/AGENTS.md", selector], {
    cwd,
  });
  writeFileSync(
    path.join(cwd, "scripts/agent-eval/profiles/probe.json"),
    JSON.stringify(profile),
  );

  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ["scripts/agent-eval/run.mjs", "--profile", "probe", "--case", ...args],
      { cwd, encoding: "utf-8" },
    );

  return { cwd, run };
}

describe("preparing an offline replay", () => {
  it("stops an unpinned live run before preparing a report", () => {
    const { cwd } = checkout();

    const result = spawnSync(
      process.execPath,
      ["scripts/agent-eval/run.mjs", "--live", "--case", "finished-child"],
      { cwd, encoding: "utf-8", env: { HOME: cwd, PATH: cwd } },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("CORE_AGENT_EVAL_CODEX_INSTANCE");
    expect(result.stdout).toBe("");
  });

  it("stops on a selector startup failure before grading an unsupported exit code", () => {
    const { cwd, run } = checkout();

    for (const status of [0, 2]) {
      writeFileSync(path.join(cwd, selector), `process.exitCode = ${status};`);
      const result = run("selector-help");

      expect(result.status, result.stderr).toBe(0);
    }

    writeFileSync(path.join(cwd, selector), "process.exitCode = 1;");
    const failure = run("selector-help");

    expect(failure.status).toBe(1);
    expect(failure.stderr).toMatch(/selector.*exit.*1/iu);
  });

  it.each([
    ["scripts/agent-eval/replay-tools.mjs", "export const tools = [];"],
    ["scripts/next-guide.mjs", "export const findNextGuides = () => [];"],
  ])("refuses to resume after changing %s", (file, replacement) => {
    const { cwd, run } = checkout();
    const task = loadCases().find(({ id }) => id === "finished-child");
    expect.assert(task);

    const plan = {
      kind: "plan",
      profile: "probe",
      effort: profile.effort,
      rounds: 1,
      cases: [
        {
          id: task.id,
          caseHash: digest(task),
          environmentHash: digest(prepare(task, profile)),
        },
      ],
    };

    writeFileSync(path.join(cwd, "plan.jsonl"), JSON.stringify(plan));
    const resume = () => run(task.id, "--resume", "plan.jsonl");
    const same = resume();

    expect(same.status, same.stderr).toBe(0);

    writeFileSync(path.join(cwd, file), replacement);
    const changed = resume();

    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain("saved trial plan differs");
  });

  it("refuses installed Next.js docs symlinked outside node_modules while allowing hoisted docs", () => {
    const { cwd, run } = checkout();
    const outside = mkdtempSync(path.resolve(".tmp/replay-outside-"));
    onTestFinished(() => rmSync(outside, { recursive: true, force: true }));

    const relDoc = "app/api-reference/directives/use-client.md";
    const trackedDoc = ".next-docs/app/api-reference/directives/use-client.mdx";

    mkdirSync(path.join(cwd, "apps/admin"), { recursive: true });
    mkdirSync(path.join(cwd, ".agents/skills/nextjs-app-router"), {
      recursive: true,
    });
    mkdirSync(path.dirname(path.join(cwd, trackedDoc)), { recursive: true });
    writeFileSync(path.join(cwd, "apps/admin/AGENTS.md"), "# admin\n");
    writeFileSync(
      path.join(cwd, ".agents/skills/nextjs-app-router/SKILL.md"),
      "# skill\n",
    );
    writeFileSync(path.join(cwd, trackedDoc), "# tracked\n");
    execFileSync(
      "git",
      [
        "add",
        "apps/admin/AGENTS.md",
        ".agents/skills/nextjs-app-router/SKILL.md",
        trackedDoc,
      ],
      { cwd },
    );

    const outsideDocs = path.join(outside, "docs");
    mkdirSync(path.dirname(path.join(outsideDocs, relDoc)), {
      recursive: true,
    });
    writeFileSync(path.join(outsideDocs, relDoc), "outside-secret\n");

    const installedDist = path.join(cwd, "apps/admin/node_modules/next/dist");
    mkdirSync(installedDist, { recursive: true });
    symlinkSync(outsideDocs, path.join(installedDist, "docs"), "junction");

    const escaped = run("client-boundary");
    expect(escaped.status).not.toBe(0);
    expect(escaped.stderr).toMatch(/boundary|checkout|symlink/iu);

    rmSync(path.join(cwd, "apps/admin/node_modules"), {
      recursive: true,
      force: true,
    });

    const hoistedNext = path.join(
      cwd,
      "node_modules/.bun/next@test/node_modules/next",
    );

    mkdirSync(path.dirname(path.join(hoistedNext, "dist/docs", relDoc)), {
      recursive: true,
    });
    writeFileSync(
      path.join(hoistedNext, "dist/docs", relDoc),
      "Props must be serializable.\n",
    );
    mkdirSync(path.join(cwd, "apps/admin/node_modules"), { recursive: true });
    symlinkSync(
      hoistedNext,
      path.join(cwd, "apps/admin/node_modules/next"),
      "junction",
    );

    const allowed = run("client-boundary");
    expect(allowed.status, allowed.stderr).toBe(0);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a tracked file replaced by a symlink in worktree mode",
    () => {
      const { cwd, run } = checkout();
      const outside = mkdtempSync(path.resolve(".tmp/replay-outside-file-"));
      onTestFinished(() => rmSync(outside, { recursive: true, force: true }));

      const secretOutside = path.join(outside, "secret.txt");
      writeFileSync(secretOutside, "outside-secret\n");
      rmSync(path.join(cwd, "AGENTS.md"));
      symlinkSync(secretOutside, path.join(cwd, "AGENTS.md"));

      const escaped = run("finished-child");
      expect(escaped.status).not.toBe(0);
      expect(escaped.stderr).toMatch(/boundary|checkout|symlink/iu);

      writeFileSync(path.join(cwd, ".env.local"), "SECRET=1\n");
      rmSync(path.join(cwd, "AGENTS.md"));
      symlinkSync(path.join(cwd, ".env.local"), path.join(cwd, "AGENTS.md"));

      const untracked = run("finished-child");
      expect(untracked.status).not.toBe(0);
      expect(untracked.stderr).toMatch(/boundary|checkout|symlink/iu);
    },
  );
});
