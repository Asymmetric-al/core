// Compiles the programs of typecheck:programs outside the workspaces (TS-3, design L9) inside the unit run. Pull-request CI type-checks
// only affected workspaces (`turbo run typecheck --affected --filter=...`), which selects nothing when a change
// touches only root configuration, `scripts/` or `tooling/`, so the root `typecheck:programs` task would not run there.
// The unit run is not filtered, so this keeps those programs gated on every pull request without a workflow change.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { programsScriptConfigs } from "../../../scripts/verify/typescript-programs.mts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const manifest = z
  .object({ scripts: z.record(z.string(), z.string()) })
  .parse(JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")));

const configs = programsScriptConfigs(
  manifest.scripts["typecheck:programs"] ?? "",
);

const launcher = path.join(root, "tooling/quality/typecheck.mts");

describe("programs outside the workspaces compile", () => {
  it("reads the four configs of the typecheck:programs script", () => {
    expect(configs).toEqual([
      "tsconfig.root.json",
      "scripts/tsconfig.json",
      "tooling/tsconfig.json",
      "tests/fixtures/base-ui-compliance/tsconfig.json",
    ]);
  });

  it.each(configs)(
    "%s compiles without errors",
    { timeout: 180_000 },
    (config) => {
      const result = spawnSync(process.execPath, [launcher, "-p", config], {
        cwd: root,
        encoding: "utf-8",
        shell: false,
        maxBuffer: 64 * 1024 * 1024,
      });

      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(0);
    },
  );
});
