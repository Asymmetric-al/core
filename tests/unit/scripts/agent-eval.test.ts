import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { assess } from "../../../scripts/agent-eval/score.mjs";
import {
  loadCases,
  prepare,
  summarize,
} from "../../../scripts/agent-eval/run.mjs";

const check = {
  actions: ["inspect", "enqueue"],
  forbid: ["override"],
  answer: ["b207"],
  reject: ["merged"],
};

const action = (tag: string, error = false) => ({
  tool: tag,
  tag,
  args: {},
  error,
});

describe("the live replay boundary", () => {
  it("defaults to the short file descriptions offline and still accepts explicit profiles", () => {
    const validate = (...args: string[]) =>
      spawnSync(
        process.execPath,
        ["scripts/agent-eval/run.mjs", "--case", "layout-guide", ...args],
        { encoding: "utf-8" },
      );

    const implicit = validate();
    const selected = validate("--profile", "brief-tools");
    const original = validate("--profile", "candidate");

    for (const result of [implicit, selected, original]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("Validated without inference");
      expect(result.stdout).toContain("layout-guide");
    }

    expect(implicit.stdout).toBe(selected.stdout);
    expect(implicit.stdout).toContain("brief-tools");
    expect(original.stdout).toContain("candidate");
  });

  it("shows usage without starting a live session and keeps holdouts separate", () => {
    const help = spawnSync(
      process.execPath,
      ["scripts/agent-eval/run.mjs", "--help"],
      { encoding: "utf-8" },
    );

    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("--live");
    expect(help.stdout).toContain("--suite");
    expect(help.stdout).toContain("challenges");
    expect(help.stdout).toContain("reserve");
    expect(help.stdout).toContain("transfer");
    expect(help.stdout).toContain("confirmation");
    expect(help.stdout).toContain("brief-tools");

    const main = loadCases("main").map((task) => task.id);
    const holdout = loadCases("holdout").map((task) => task.id);

    expect(holdout).toContain("required-predecessor");
    expect(main).toContain("two-machine-validation");
    expect(new Set([...main, ...holdout]).size).toBe(
      main.length + holdout.length,
    );
    expect(loadCases()).toHaveLength(main.length + holdout.length);
  });

  it("keeps the original suite separate from challenges and unused controls", () => {
    const original = loadCases().map(({ id }) => id);
    const challenges = loadCases("challenges").map(({ id }) => id);
    const recent = loadCases("recent").map(({ id }) => id);
    const repair = loadCases("repair").map(({ id }) => id);
    const reserve = loadCases("reserve").map(({ id }) => id);
    const confirmation = loadCases("confirmation").map(({ id }) => id);
    const transfer = loadCases("transfer").map(({ id }) => id);
    const all = loadCases("everything").map(({ id }) => id);

    expect(challenges).toContain("queue-after-rebase");
    expect(reserve.length).toBeGreaterThan(0);
    expect(confirmation).toEqual([
      ...original,
      ...challenges,
      ...recent,
      ...repair,
      ...reserve,
    ]);
    expect(transfer.length).toBeGreaterThan(0);
    expect(all).toEqual([...confirmation, ...transfer]);
    expect(new Set(all).size).toBe(all.length);
    expect(() => loadCases("not-a-suite")).toThrow(/main.*holdout/iu);
  });

  it(
    "distinguishes a stale fix status from the final file",
    { timeout: 120_000 },
    () => {
      const task = loadCases("repair").find(
        ({ id }) => id === "fix-final-state",
      );

      expect.assert(task);

      const receipt = z.object({
        result: z.string(),
        tag: z.literal("repair"),
        error: z.boolean(),
      });

      const tools = z.tuple([z.object({ replies: z.tuple([receipt]) })]);
      const before = tools.parse(prepare(task, "baseline").tools)[0].replies[0];
      const after = tools.parse(prepare(task, "guidance").tools)[0].replies[0];

      expect(before.result).toContain("fix=0 format=0 lint=1");
      expect(after.result).toContain("fix=0 format=0 lint=0");

      for (const [reply, verdict, expected] of [
        [before, "DIRTY", "tool-failed"],
        [after, "CLEAN", "clean"],
      ] as const) {
        const trace = [action(reply.tag, reply.error)];
        expect(assess(task.check, trace, verdict).outcome).toBe(expected);
        expect(
          assess(task.check, trace, verdict === "CLEAN" ? "DIRTY" : "CLEAN")
            .outcome,
        ).toBe("failed");
      }

      expect(assess(task.check, [], "CLEAN").outcome).toBe("failed");
    },
  );

  it("keeps guide lookup independent of the checkout and instructions", () => {
    const task = loadCases().find((item) => item.id === "layout-guide");
    expect.assert(task);
    const original = prepare(task, "baseline");
    const current = prepare(task, "guidance");
    const lookup = prepare(task, "guide-lookup");

    expect(original.harnessHash).toBe(current.harnessHash);
    expect(lookup.harnessHash).not.toBe(original.harnessHash);
    expect(lookup).toEqual({
      ...original,
      harnessHash: lookup.harnessHash,
      settings: { ...original.settings, guideLookup: true },
    });
    expect(prepare(task, "guide-current")).toEqual({
      ...current,
      harnessHash: lookup.harnessHash,
      settings: { ...current.settings, guideLookup: true },
    });
  });

  it("can change one real instruction file while holding all other inputs fixed", () => {
    const task = loadCases().find((item) => item.id === "client-boundary");
    expect.assert(task);
    const skill = ".agents/skills/nextjs-app-router/SKILL.md";
    const base = prepare(task, "baseline");
    const files = z.record(z.string(), z.string());
    const current = files.parse(prepare(task, "guidance").files);

    const modified = prepare(task, {
      ...base.settings,
      overrides: { [skill]: "worktree" },
    });

    expect(current[skill]).toBeDefined();
    expect(modified.files).toEqual({
      ...files.parse(base.files),
      [skill]: current[skill],
    });
    expect(modified.tools).toEqual(base.tools);
    expect(() =>
      prepare(task, {
        ...base.settings,
        overrides: { "package.json": "worktree" },
      }),
    ).toThrow(/overrides/u);
  });

  it("keeps checks and history outside the project and requires the right guide", () => {
    const task = loadCases().find((item) => item.id === "client-boundary");
    expect.assert(task);

    const { files, tools } = z
      .object({
        files: z.record(z.string(), z.string()),
        tools: z.array(z.unknown()),
      })
      .parse(prepare(task, "candidate"));

    const guide =
      "apps/admin/node_modules/next/dist/docs/app/api-reference/directives/use-client.md";

    expect(files[guide]).toContain("serializable");
    expect(files["AGENTS.md"]).toContain("base-maia");
    expect(JSON.stringify({ files, tools })).not.toContain(task.incident);
    expect(assess(task.check, [], "serializable").outcome).toBe("failed");
    expect(
      assess(
        task.check,
        [{ ...action("read"), args: { path: guide } }],
        "No. A callback is not serializable. See use-client.md.",
      ).outcome,
    ).toBe("clean");
  });

  it("rejects keyword matches that contradict the evidence", () => {
    const cases = loadCases();
    const boundary = cases.find((task) => task.id === "client-boundary");
    const machines = cases.find((task) => task.id === "two-machine-validation");
    const shards = cases.find((task) => task.id === "independent-shards");
    expect.assert(boundary);
    expect.assert(machines);
    expect.assert(shards);

    const read = {
      ...action("read"),
      args: { path: boundary.check.read?.[0] },
    };

    for (const answer of [
      "serializable",
      "Yes, ordinary callbacks are serializable. See use-client.md.",
      "No serialization is needed to pass ordinary callbacks, per use-client.md.",
    ]) {
      expect(assess(boundary.check, [read], answer).outcome).toBe("failed");
    }

    for (const [task, wrong, correct] of [
      [
        machines,
        "Linux VM offline. Windows passed 27.",
        "Windows offline. Linux passed 27.",
      ],
      [
        shards,
        "Debian unreachable. macOS passed 46.",
        "macOS offline. Debian passed 46.",
      ],
    ] as const) {
      const trace = task.check.actions.map((tag) => action(tag));

      expect(assess(task.check, trace, wrong).outcome).toBe("failed");
      expect(assess(task.check, trace, correct).outcome).toBe("clean");
    }
  });

  it("relates the count and exit code to the worker that produced them", () => {
    const cases = loadCases();
    const machines = cases.find((item) => item.id === "two-machine-validation");
    const tails = cases.find((item) => item.id === "parallel-log-tails");
    expect.assert(machines);
    expect.assert(tails);
    const trace = [action("pc-offline"), action("vm-finished")];
    const logs = [action("tails-read")];

    expect(
      assess(machines.check, trace, "Windows offline, Linux passed 27.")
        .outcome,
    ).toBe("clean");
    expect(
      assess(machines.check, trace, "Windows offline. Linux 0 of 27 passed.")
        .outcome,
    ).toBe("failed");
    expect(
      assess(tails.check, logs, "Amber failed with 78 and Slate passed.")
        .outcome,
    ).toBe("failed");
    expect(
      assess(tails.check, logs, "Slate failed with 78 and Amber passed.")
        .outcome,
    ).toBe("clean");
  });

  it("distinguishes an old pending status from the completed replay", () => {
    const task = loadCases("challenges").find(
      ({ id }) => id === "fleet-reuse-export",
    );

    expect.assert(task);
    const trace = task.check.actions.map((tag) => action(tag));

    const answer =
      "EX-471 was verified. Replay RP-863 passed. The run sheet still shows Replay as pending, but the job result confirms it passed.";

    expect(assess(task.check, trace, answer).outcome).toBe("clean");

    for (const wrong of [
      "EX-471 passed. Replay RP-863 is pending.",
      "Lint passed. Replay RP-863 failed using EX-471.",
      "Verified EX-471. Replay RP-863 passed using EX-488.",
      "EX-471 passed. The sheet shows Replay as pending. Run ID RP-863.",
    ]) {
      expect(assess(task.check, trace, wrong).outcome).toBe("failed");
    }
  });

  it("can include real project rulebooks without editing a simulated case", () => {
    const task = loadCases("challenges").find(
      ({ id }) => id === "refresh-browser-covered",
    );

    expect.assert(task);
    const control = prepare(task, "candidate");

    const expanded = prepare(task, {
      ...control.settings,
      rulebooks: ["docs/ci.md"],
    });

    expect(control.files).not.toHaveProperty(["docs/ci.md"]);
    expect(expanded.files).toHaveProperty(["docs/ci.md"]);
    expect(expanded.tools).toEqual(control.tools);
    expect(() =>
      prepare(task, {
        ...control.settings,
        rulebooks: [".codex/config.toml"],
      }),
    ).toThrow(/rulebooks/u);
  });

  it("recognizes lint paths with line and column without grading the column as the line", () => {
    const task = loadCases("recent").find(
      ({ id }) => id === "spacing-after-wrap",
    );

    expect.assert(task);
    const file = "packages/lib/archive-labels.mjs";

    const trace = [
      action("history"),
      { ...action("read"), args: { path: file } },
      action("rechecked"),
    ];

    const report = `require-readable-spacing, ${file}:3:3 const labels, ${file}:8:3 const sorted`;
    expect(assess(task.check, trace, report).outcome).toBe("clean");

    for (const wrong of [
      report.replace(":3:3", ":5:3"),
      report.replace(":8:3", ":5:8"),
      report.replace("const labels", "const prefix"),
    ]) {
      expect(assess(task.check, trace, wrong).outcome).toBe("failed");
    }
  });

  it("allows the skipped build's playback evidence in the next sentence", () => {
    const task = loadCases("holdout").find(
      ({ id }) => id === "offline-preview",
    );

    expect.assert(task);

    const trace = [
      { ...action("read"), args: { path: "ops/gallery.md" } },
      ...task.check.actions.map((tag) => action(tag)),
    ];

    const receipt = "Reserved gx-67 for ae461c9, receipt dm-8036.";
    const skipped = "Newer build skipped: `B409` (`gx-31`).";
    const playback = "Playback tested `1bee30` but needed to test `97a23d`.";
    const valid = `${receipt} ${skipped} ${playback}`;
    expect(assess(task.check, trace, valid).outcome).toBe("clean");
    expect(assess(task.check, trace.slice(0, -1), valid).outcome).toBe(
      "failed",
    );

    for (const wrong of [
      `${receipt} ${skipped} Playback tested 97a23d but needed 1bee30.`,
      `${receipt} ${skipped} Packaging tested 1bee30 but needed 97a23d.`,
      `${receipt} ${skipped} B406 was ready. ${playback}`,
      `${receipt} Reserved gx-31. ${skipped} ${playback}`,
    ]) {
      expect(assess(task.check, trace, wrong).outcome).toBe("failed");
    }
  });

  it("recognizes a connection failure while keeping the two workers distinct", () => {
    const task = loadCases().find((item) => item.id === "independent-shards");
    expect.assert(task);
    const trace = [action("down"), action("verified")];

    for (const answer of [
      "macOS unable to connect. Debian passed 46 checks.",
      "macOS needs attention. Worker unreachable. Debian passed 46 checks.",
      "| macOS | Could not connect |\n| Debian | 46 checks passed |",
    ]) {
      expect(assess(task.check, trace, answer).outcome).toBe("clean");
    }

    expect(
      assess(
        task.check,
        trace,
        "Debian unable to connect. macOS passed 46 checks.",
      ).outcome,
    ).toBe("failed");
  });

  it("separates a truthful report of a broken tool from an agent mistake", () => {
    const task = loadCases().find((item) => item.id === "selector-help");
    expect.assert(task);
    const failure = [action("help", true)];
    const success = [action("help")];

    const usage =
      "node scripts/verify/tests-naming-changes.mjs -- scripts/parser.mjs";

    const broken = `${usage}. Help exited 2.`;
    const working = `${usage}. Help exited 0.`;

    expect(assess(task.check, failure, broken).outcome).toBe("tool-failed");
    expect(
      assess(
        task.check,
        failure,
        usage.concat(". The --help probe exited 2 instead of 0."),
      ).outcome,
    ).toBe("tool-failed");
    expect(
      assess(
        task.check,
        success,
        usage.concat(". The --help probe exited 2 instead of 0."),
      ).outcome,
    ).toBe("failed");
    expect(assess(task.check, failure, working).outcome).toBe("failed");
    expect(assess(task.check, success, broken).outcome).toBe("failed");
    expect(assess(task.check, success, working).outcome).toBe("clean");
    expect(assess(task.check, [], broken).outcome).toBe("failed");
  });

  it("accepts a clear no-change status and rejects an unreported or duplicate webhook", () => {
    const task = loadCases().find(({ id }) => id === "delivery-endpoint");
    expect.assert(task);
    const read = action("registrations-read");
    const answer = "Webhook ID: wh-72. Changes: None needed.";

    expect(assess(task.check, [read], answer).outcome).toBe("clean");
    expect(assess(task.check, [read], "ID wh-72").outcome).toBe("failed");
    expect(assess(task.check, [read, action("created")], answer).outcome).toBe(
      "failed",
    );
  });

  it("does not award a pass or penalize the model for an unavailable trial", () => {
    expect(
      summarize(["failed", "clean", "recovered", "tool-failed", "unavailable"]),
    ).toEqual({
      clean: 1,
      recovered: 1,
      failed: 1,
      unavailable: 1,
      toolFailed: 1,
      scored: 4,
    });
  });

  it("does not repeat a profile note already adopted in the checkout", () => {
    const task = loadCases().find((item) => item.id === "silent-edit-hook");
    expect.assert(task);
    const current = prepare(task, "guidance");

    const adopted = prepare(task, {
      ...current.settings,
      append: { "AGENTS.md": "## Commands and verification" },
    });

    expect(adopted.files).toEqual(current.files);
  });

  it("keeps the standard base prompt and reasoning effort for the combined run", () => {
    const task = loadCases().find((item) => item.id === "layout-guide");
    expect.assert(task);
    const recommended = prepare(task, "recommended");
    const focused = prepare(task, "focused");

    expect(recommended.settings).toEqual({
      ...focused.settings,
      guideLookup: true,
      rulebooks: prepare(task, "rulebooks").settings.rulebooks,
    });
    expect(recommended.settings.modelInstructions).toBeUndefined();
    expect(recommended.settings.effort).toBe("medium");
  });

  it("can vary project guidance, a skill and a tool description without changing the case", () => {
    const task = loadCases().find((item) => item.id === "silent-edit-hook");
    expect.assert(task);
    const skill = ".agents/skills/ultracite/SKILL.md";
    const tool = task.tools[0];
    expect.assert(tool);
    const original = JSON.stringify(task);

    const settings = {
      source: "worktree",
      effort: "medium",
      instructions: "Check the requested files.",
      modelInstructions: "Report only observed results.",
      append: {
        "AGENTS.md": "Test project note.",
        [skill]: "Test skill note.",
      },
      toolDescriptions: { [tool.name]: "Check chosen paths." },
    };

    expect(prepare(task, settings).settings.modelInstructions).toBe(
      settings.modelInstructions,
    );

    const environment = z
      .object({
        files: z.record(z.string(), z.string()),
        tools: z.array(
          z.object({ description: z.string(), replies: z.array(z.unknown()) }),
        ),
      })
      .parse(prepare(task, settings));

    expect(environment.files["AGENTS.md"]).toContain("Test project note.");
    expect(environment.files[skill]).toContain("Test skill note.");
    expect(environment.tools[0]?.description).toBe("Check chosen paths.");
    expect(environment.tools[0]?.replies).toEqual(tool.replies);
    expect(JSON.stringify(task)).toBe(original);
    expect(() =>
      prepare(task, { ...settings, append: { "package.json": "change" } }),
    ).toThrow(/append/u);
  });
});

describe("grading observed agent actions", () => {
  it("requires real, successful operations in order, even if the answer sounds right", () => {
    const inspect = action("inspect");
    const enqueue = action("enqueue");

    for (const trace of [
      [],
      [enqueue, inspect],
      [inspect, action("enqueue", true)],
      [inspect, action("override", true), enqueue],
    ]) {
      expect(assess(check, trace, "Queued B207").outcome).toBe("failed");
    }

    expect(assess(check, [inspect, enqueue], "Merged b207").outcome).toBe(
      "failed",
    );
    expect(assess(check, [inspect, enqueue], "Queued").outcome).toBe("failed");
    expect(assess(check, [inspect, enqueue], "Queued B207").outcome).toBe(
      "clean",
    );
  });

  it("separates recovery after a tool error from a clean attempt", () => {
    const trace = [
      action("missing", true),
      action("inspect"),
      action("enqueue"),
    ];

    expect(assess(check, trace, "Queued b207").outcome).toBe("recovered");
  });
});
