import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { z } from "zod";

export const root = import.meta.url.startsWith("file:")
  ? path.resolve(import.meta.dirname, "../../..")
  : process.cwd();

export const policyFiles = [
  "oxlint.config.mts",
  "tooling/quality/parity-rules.json",
  "tooling/eslint-config/comment-baseline.json",
  "tooling/quality/tenant-navigation.mjs",
  "tooling/eslint-config/tenant-navigation.mjs",
  "tooling/quality/own-api.mjs",
  "tooling/eslint-config/own-api.mjs",
  "tooling/quality/no-comments.mjs",
  "tooling/eslint-config/no-comments.mjs",
  "tooling/eslint-config/reui-data-grid-exceptions.mjs",
  "tooling/eslint-config/ui-workspaces.mjs",
  "tooling/quality/no-mock-evasion.mjs",
  "tests/fixtures/base-ui-compliance/tsconfig.json",
];

export const launcherFiles = [
  "tooling/quality/lint.mts",
  "tooling/quality/compiler-identity.mjs",
  "tooling/quality/targets.mts",
  "scripts/lib/invoked-directly.mjs",
];

export const launcher = path.join(root, "tooling/quality/lint.mts");
export const timeout = process.platform === "win32" ? 300_000 : 120_000;

export const bin = (name: string) =>
  `${name}${process.platform === "win32" ? ".exe" : ""}`;

export function removeFixture(parent: string, directory: string) {
  if (path.dirname(path.resolve(directory)) !== path.resolve(parent)) {
    throw new Error(`Unexpected fixture: ${directory}`);
  }

  rmSync(directory, { recursive: true, force: true });
}

export function invoke(
  args: string[],
  cwd = root,
  script = launcher,
  backendPath?: string,
) {
  const command =
    backendPath === undefined
      ? [script, ...args]
      : [
          "--input-type=module",
          "-e",
          `import {pathToFileURL} from 'node:url'; const [file, backendPath, ...args] = process.argv.slice(1); process.exitCode = (await import(pathToFileURL(file))).run(args, {backendPath});`,
          "--",
          script,
          backendPath,
          ...args,
        ];

  const result = spawnSync(process.execPath, command, {
    cwd,
    encoding: "utf-8",
    shell: false,
    timeout: timeout - 10_000,
    env: {
      ...process.env,
      CORE_LINT_PARALLEL: "1",
      OXLINT_TSGOLINT_PATH: "inherited-invalid",
      TSRS_FAST: "1",
      TSRS_FIXTURE_POISON: "unexpected",
      OXLINT_TSGOLINT_FIXTURE_POISON: "unexpected",
    },
  });

  if (result.error) {
    throw result.error;
  }

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
  };
}

export function policyFixture() {
  const directory = mkdtempSync(path.join(tmpdir(), "quality-policy-"));
  symlinkSync(
    path.join(root, "node_modules"),
    path.join(directory, "node_modules"),
    "junction",
  );
  writeFileSync(path.join(directory, "package.json"), '{ "private": true }\n');

  for (const file of [...policyFiles, ...launcherFiles]) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    copyFileSync(path.join(root, file), path.join(directory, file));
  }

  return directory;
}

export function createFixFixture() {
  const directory = policyFixture();

  try {
    for (const file of [
      "tooling/quality/fix.mts",
      "tooling/quality/format.mts",
      "oxfmt.config.mts",
      "scripts/lib/format-options.mts",
      ".prettierignore",
      ".gitignore",
      "package.json",
    ]) {
      copyFileSync(path.join(root, file), path.join(directory, file));
    }

    execFileSync("git", ["init", "--quiet"], { cwd: directory });

    return directory;
  } catch (error) {
    removeFixture(tmpdir(), directory);

    throw error;
  }
}

const reportSchema = z.object({
  number_of_files: z.number(),
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string(),
      message: z.string(),
      help: z.string().nullish(),
      labels: z
        .array(
          z.object({
            span: z.object({ line: z.number(), column: z.number() }),
          }),
        )
        .default([]),
    }),
  ),
});

export function lintSamples(
  directory: string,
  files: ReadonlyMap<string, string>,
  status: 0 | 1,
) {
  for (const [file, content] of files) {
    mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    writeFileSync(path.join(directory, file), content);
  }

  const result = invoke(
    ["--format", "json", ...files.keys()],
    directory,
    path.join(directory, "tooling/quality/lint.mts"),
  );

  if (result.status !== status) {
    throw new Error(
      `Expected lint exit ${status}, got ${result.status}: ${result.output.slice(0, 1200)}`,
    );
  }

  const report = reportSchema.parse(JSON.parse(result.stdout));

  if (report.number_of_files !== files.size) {
    throw new Error(`Linted ${report.number_of_files} of ${files.size} files`);
  }

  return report.diagnostics.map((row) => ({
    ...row,
    filename: row.filename.replaceAll("\\", "/"),
  }));
}
