import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, expect, test } from "vitest";
import { z } from "zod";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const config = readFileSync(path.join(root, "openspec/config.yaml"), "utf-8");

const cli = path.join(
  root,
  "node_modules/@fission-ai/openspec/bin/openspec.js",
);

const fixtures: string[] = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    rmSync(fixture, { recursive: true, force: true });
  }
});

function setup() {
  const fixture = mkdtempSync(path.join(tmpdir(), "core-lifecycle-"));
  fixtures.push(fixture);
  const change = path.join(fixture, "openspec/changes/scoped-change");
  const delta = path.join(change, "specs/workflow");
  mkdirSync(delta, { recursive: true });
  writeFileSync(
    path.join(delta, "spec.md"),
    "## ADDED Requirements\n\n### Requirement: Review evidence\n\nThe workflow MUST report the verified tasks.\n\n#### Scenario: Handoff\n\n- **WHEN** the assigned slice completes\n- **THEN** its verified tasks are reported\n",
  );
  const configFile = path.join(fixture, "openspec/config.yaml");
  writeFileSync(configFile, config);
  const tasksFile = path.join(change, "tasks.md");
  writeFileSync(
    tasksFile,
    "- [x] 1.1 First slice\n- [ ] 1.2 Remaining slice\n",
  );

  function run(...args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd: fixture,
      encoding: "utf-8",
      env: {
        ...process.env,
        OPENSPEC_TELEMETRY: "0",
        XDG_CONFIG_HOME: path.join(fixture, ".config"),
        XDG_DATA_HOME: path.join(fixture, ".local"),
      },
    });

    if (result.error) {
      throw result.error;
    }

    expect(result.stdout.trim(), result.stderr).not.toBe("");

    return {
      status: result.status,
      data: z.record(z.string(), z.unknown()).parse(JSON.parse(result.stdout)),
    };
  }

  function instructions(operation: string) {
    return run("instructions", operation, "--change", "scoped-change");
  }

  return { configFile, tasksFile, run, instructions };
}

test("provides scoped guidance and separate acceptance checks without changing the active tasks", () => {
  const { instructions, tasksFile } = setup();
  const tasks = readFileSync(tasksFile, "utf-8");

  const action = (id: string) => [{ id, mode: "auto" }];

  expect(instructions("apply")).toMatchObject({
    status: 0,
    data: {
      progress: { complete: 1, remaining: 1 },
      lifecycle: {
        before: action("reconcile-scope"),
        completed: action("review-handoff"),
      },
    },
  });
  expect(instructions("archive")).toMatchObject({
    status: 0,
    data: {
      lifecycle: {
        before: action("check-acceptance"),
        completed: action("report-archive"),
      },
    },
  });
  expect(readFileSync(tasksFile, "utf-8")).toBe(tasks);
});

test("exposes configuration errors even when the operation read succeeds, and reloads a repaired config", () => {
  const { configFile, instructions, run } = setup();
  writeFileSync(
    configFile,
    config.replace("on: change.apply.before", "on: unknown.hook"),
  );
  expect(instructions("apply")).toMatchObject({
    status: 0,
    data: {
      lifecycleError: { issues: [expect.stringContaining("unknown.hook")] },
    },
  });
  const invalid = run("validate", "--all", "--strict");
  expect(invalid.status).toBe(1);
  expect(invalid.data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "lifecycle", valid: false }),
    ]),
  );
  writeFileSync(configFile, config);
  const valid = run("validate", "--all", "--strict");
  expect(valid.status).toBe(0);
  expect(valid.data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "lifecycle", valid: true }),
    ]),
  );
});

test("exposes a lifecycle error on the completion read and again on resume until repaired", () => {
  const { tasksFile, configFile, instructions } = setup();

  const lifecycle = z
    .object({ completed: z.array(z.object({ id: z.string() })) })
    .parse(instructions("apply").data.lifecycle);

  expect(lifecycle.completed[0]?.id).toBe("review-handoff");
  writeFileSync(
    tasksFile,
    "- [x] 1.1 First slice\n- [x] 1.2 Remaining slice\n",
  );
  writeFileSync(
    configFile,
    config.replace("on: change.apply.before", "on: unknown.hook"),
  );

  for (const checkpoint of ["final read", "resumed read"]) {
    expect(instructions("apply"), checkpoint).toMatchObject({
      status: 0,
      data: {
        state: "all_done",
        progress: { total: 2, complete: 2, remaining: 0 },
        lifecycleError: { issues: [expect.stringContaining("unknown.hook")] },
      },
    });
  }

  writeFileSync(configFile, config);
  const repaired = instructions("apply");
  expect(repaired.data.lifecycleError).toBeUndefined();
  expect(repaired.data).toMatchObject({
    state: "all_done",
    progress: { total: 2, complete: 2, remaining: 0 },
    lifecycle: {
      completed: [expect.objectContaining({ id: "review-handoff" })],
    },
  });
});

test("distinguishes a prose-only tracking file from completed tracked work", () => {
  const { tasksFile, run, instructions } = setup();
  const change = path.dirname(tasksFile);
  writeFileSync(
    path.join(change, "proposal.md"),
    "## Why\n\nProvide review evidence.\n",
  );
  writeFileSync(
    path.join(change, "design.md"),
    "## Decisions\n\nName the verified task.\n",
  );
  writeFileSync(tasksFile, "Evidence awaits independent review.\n");
  expect(run("status", "--change", "scoped-change")).toMatchObject({
    status: 0,
    data: { isComplete: true },
  });
  expect(run("validate", "--all", "--strict").status).toBe(0);
  expect(instructions("apply")).toMatchObject({
    status: 0,
    data: {
      taskTrackingConfigured: true,
      state: "blocked",
      progress: { total: 0, complete: 0, remaining: 0 },
      tasks: [],
    },
  });
  writeFileSync(tasksFile, "- [x] 1.1 Report the verified task\n");
  expect(instructions("apply")).toMatchObject({
    status: 0,
    data: {
      taskTrackingConfigured: true,
      state: "all_done",
      progress: { total: 1, complete: 1, remaining: 0 },
    },
  });
});
