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
  it("reads the checked configs of the typecheck:programs script", () => {
    expect(configs).toEqual([
      "tsconfig.root.json",
      "scripts/tsconfig.json",
      "tooling/tsconfig.json",
      "tests/fixtures/base-ui-compliance/tsconfig.json",
      "tests/unit/acceptance/issue-2364/tsconfig.json",
      "tests/unit/packages/api/projection/tsconfig.json",
      "tests/unit/packages/api/principal/tsconfig.json",
      "tests/unit/apps/admin/tsconfig.json",
      "tests/unit/apps/donor/tsconfig.json",
      "tests/unit/apps/missionary/tsconfig.json",
      "tests/unit/packages/ui/tsconfig.json",
      "tests/unit/cms/tsconfig.json",
      "tests/tsconfig.browser.json",
      "tests/tsconfig.node.json",
      "tests/tsconfig.application.json",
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
