import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import {
  allSteps,
  loadWorkflowDocument,
  workflowJobs,
} from "../helpers/workflow-yaml";

describe("Local Supabase Stack workflow: the generated database types check (#3298)", () => {
  const workflowPath = ".github/workflows/local-supabase.yml";

  const job = workflowJobs(loadWorkflowDocument(workflowPath), workflowPath)[
    "local-supabase"
  ];

  const typesStep = job
    ? allSteps(job).find((s) => String(s.run).includes("db:types --check"))
    : undefined;

  const check = "bun run db:types --check";

  function runTypesStep(outcomes: ("pass" | "stale" | "fail")[]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "local-supabase-types-"));
    const logFile = path.join(dir, "calls.log");
    const countFile = path.join(dir, "count");
    writeFileSync(logFile, "");
    writeFileSync(countFile, "0");
    writeFileSync(
      path.join(dir, "bun"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `printf 'bun %s\\n' "$*" >> "${logFile}"`,
        `idx="$(cat "${countFile}")"`,
        `echo "$((idx + 1))" > "${countFile}"`,
        `read -r -a outcomes <<< "\${TYPES_OUTCOMES}"`,
        `case "\${outcomes[$idx]:-fail}" in`,
        "  pass) exit 0 ;;",
        `  stale) echo "Error: Generated Supabase types are stale" >&2; exit 1 ;;`,
        `  *) echo "supabase-cli.mjs failed (1)" >&2; exit 1 ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(dir, "sleep"),
      [
        "#!/usr/bin/env bash",
        `printf 'sleep %s\\n' "$*" >> "${logFile}"`,
        "",
      ].join("\n"),
    );
    chmodSync(path.join(dir, "bun"), 0o755);
    chmodSync(path.join(dir, "sleep"), 0o755);

    try {
      assert.isDefined(typesStep?.run);

      const result = spawnSync("bash", ["-c", typesStep.run], {
        encoding: "utf-8",
        env: {
          PATH: `${dir}:${process.env.PATH ?? ""}`,
          RUNNER_TEMP: dir,
          TYPES_OUTCOMES: outcomes.join(" "),
        },
      });

      return {
        status: result.status,
        stderr: result.stderr,
        calls: readFileSync(logFile, "utf-8").split("\n").filter(Boolean),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("runs in bash with a time limit and nothing that excuses a failure", () => {
    expect(typesStep).toBeDefined();
    expect(typesStep?.shell).toBe("bash");
    expect(typesStep?.["timeout-minutes"]).toBe(10);
    expect(typesStep?.["continue-on-error"]).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "passes at once when the committed types are current",
    () => {
      const res = runTypesStep(["pass"]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails at once on stale types and says how to regenerate them",
    () => {
      const res = runTypesStep(["stale", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check]);
      expect(res.stderr).toContain("bun run db:types");
    },
  );

  it.skipIf(process.platform === "win32")(
    "waits and tries again after a failure that is not stale types",
    () => {
      const res = runTypesStep(["fail", "pass"]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([check, "sleep 15", check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails after three attempts with waits of 15 and 30 seconds",
    () => {
      const res = runTypesStep(["fail", "fail", "fail", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check, "sleep 15", check, "sleep 30", check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails on stale types found on a later attempt",
    () => {
      const res = runTypesStep(["fail", "stale", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check, "sleep 15", check]);
    },
  );
});
