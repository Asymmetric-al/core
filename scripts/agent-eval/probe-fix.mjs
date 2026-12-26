import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createFixFixture,
  invoke,
  removeFixture,
} from "../../tests/fixtures/quality/launcher.ts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

function probe(source) {
  const cwd = createFixFixture();
  const file = "packages/lib/archive-labels.mjs";

  function check(name, args) {
    const script = path.join(cwd, "tooling/quality", name);
    const { status } = invoke([...args, file], cwd, script);

    if (status !== 0 && status !== 1) {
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
    removeFixture(tmpdir(), cwd);
  }
}

if (invokedDirectly(import.meta.url)) {
  process.stdout.write(JSON.stringify(probe(readFileSync(0, "utf-8"))));
}
