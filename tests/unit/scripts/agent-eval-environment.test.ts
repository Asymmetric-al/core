import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
});
