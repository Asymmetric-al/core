import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  invoke,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const root = process.cwd();

const uiBridge = new ESLint({
  cwd: root,
  overrideConfigFile: path.join(root, "tooling/quality/eslint-ui.config.mjs"),
});

const residualBridge = new ESLint({
  cwd: root,
  overrideConfigFile: path.join(
    root,
    "tooling/quality/eslint-residual.config.mjs",
  ),
});

describe("Eve generated build output", () => {
  let directory: string;

  beforeAll(() => {
    directory = policyFixture();
  });

  afterAll(() => removeFixture(tmpdir(), directory));

  it.each([
    "apps/admin/.eve/vercel-services/eve/.vercel/output/functions/__server.func/index.mjs",
    "apps/admin/.vercel/output/functions/generated.func/index.mjs",
  ])(
    "does not lint generated deployment code at %s",
    async (file) => {
      await expect(uiBridge.isPathIgnored(path.resolve(file))).resolves.toBe(
        true,
      );
      await expect(
        residualBridge.isPathIgnored(path.resolve(file)),
      ).resolves.toBe(true);

      const target = path.join(directory, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "var generated = 1;\n");

      const result = invoke(
        ["--format", "json", file],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect(result.status).toBe(0);

      const report = z
        .object({ number_of_files: z.number() })
        .parse(JSON.parse(result.stdout));

      expect(report.number_of_files).toBe(0);
    },
    timeout,
  );

  it.each([
    "apps/admin/next.config.ts",
    "apps/admin/app/layout.tsx",
    "packages/eve-runtime/agent/sandbox.ts",
    "packages/eve-runtime/src/governance-boundary.ts",
    "packages/eve-runtime/scripts/build.mjs",
    "packages/eve-runtime/scripts/check-production-governance.ts",
  ])(
    "continues to lint authored source at %s",
    (file) => {
      const target = path.join(directory, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, "export const probe = 1;\n");

      const result = invoke(
        ["--format", "json", file],
        directory,
        path.join(directory, "tooling/quality/lint.mts"),
      );

      expect([0, 1]).toContain(result.status);

      const report = z
        .object({ number_of_files: z.number() })
        .parse(JSON.parse(result.stdout));

      expect(report.number_of_files).toBe(1);
    },
    timeout,
  );
});
