import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, onTestFinished, test } from "vitest";

test.skipIf(process.platform === "win32")(
  "SIGTERM during parallel usage checks removes both projects and leaves only the plan on POSIX",
  () => {
    const root = mkdtempSync(path.join(tmpdir(), "cancel-eval-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const temp = path.join(root, "tmp");
    mkdirSync(temp);
    const plan = { kind: "plan", profile: "test", rounds: 3 };
    const output = path.join(root, "report.jsonl");
    const started = path.join(root, "started");
    writeFileSync(started, "");
    writeFileSync(
      path.join(root, "provider-usage"),
      `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.HOME + "/started", "x");
setTimeout(() => process.exit(1), 12_000);`,
      { mode: 0o700 },
    );

    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { statSync, watch } from "node:fs";
import { runLiveTrial, runTrials } from "./scripts/agent-eval/run.mjs";
process.execPath = process.env.HOME + "/node";
const started = process.env.HOME + "/started";
const watcher = watch(started, () => {
  if (statSync(started).size === 2) {
    watcher.close();
    process.kill(process.pid, "SIGTERM");
  }
});
await runTrials({
  plan: ${JSON.stringify(plan)}, output: ${JSON.stringify(output)},
  inputs: [{ task: { id: "cancel" }, environment: { files: {}, settings: {} } }],
  jobs: 2, previous: [], runTrial: runLiveTrial
});`,
      ],
      {
        encoding: "utf-8",
        env: {
          CORE_AGENT_EVAL_CODEX_INSTANCE: "codex_test",
          HOME: root,
          TMPDIR: temp,
          PATH: [path.dirname(process.execPath), process.env.PATH].join(
            path.delimiter,
          ),
        },
        timeout: 15_000,
        killSignal: "SIGKILL",
      },
    );

    expect(result.signal, result.stderr).toBe("SIGTERM");
    expect(readFileSync(output, "utf-8")).toBe(`${JSON.stringify(plan)}\n`);
    expect(readFileSync(started, "utf-8")).toBe("xx");
    expect(readdirSync(temp)).toEqual([]);
  },
);
