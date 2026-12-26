import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { repositoryGitEnvironment } from "../git/environment.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { createFixFixture } from "../lib/quality-sandbox.mjs";

function probe(source) {
  const cwd = createFixFixture();
  const file = "packages/lib/archive-labels.mjs";

  function check(name, args) {
    const script = path.join(cwd, "tooling/quality", name);

    const { status, error } = spawnSync(
      process.execPath,
      [script, ...args, file],
      {
        cwd,
        env: { ...repositoryGitEnvironment(), CORE_LINT_PARALLEL: "1" },
        shell: false,
        stdio: "pipe",
        timeout: 110_000,
      },
    );

    if (error || (status !== 0 && status !== 1)) {
      throw new Error(`Could not verify the repair using ${name}.`);
    }

    return status;
  }

  try {
    const target = path.join(cwd, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, source);
    const fix = check("fix.mts", []);
    const format = check("format.mts", ["--check"]);
    const lint = check("lint.mts", []);

    return {
      result: `fix=${fix} format=${format} lint=${lint}`,
      tag: "repair",
      error: format !== 0 || lint !== 0,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

if (invokedDirectly(import.meta.url)) {
  process.stdout.write(JSON.stringify(probe(readFileSync(0, "utf-8"))));
}
