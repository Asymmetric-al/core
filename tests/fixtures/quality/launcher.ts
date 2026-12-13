import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

export const root = import.meta.url.startsWith("file:")
  ? resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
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
  "scripts/verify/lint-pending.mts",
  "tests/fixtures/base-ui-compliance/tsconfig.json",
];

export const launcher = join(root, "tooling/quality/lint.mts");
export const timeout = 120_000;

export const bin = (name: string) =>
  `${name}${process.platform === "win32" ? ".exe" : ""}`;

export function removeFixture(parent: string, directory: string) {
  if (dirname(resolve(directory)) !== resolve(parent)) {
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
  const directory = mkdtempSync(join(tmpdir(), "quality-policy-"));
  symlinkSync(
    join(root, "node_modules"),
    join(directory, "node_modules"),
    "junction",
  );

  for (const file of [
    ...policyFiles,
    "tooling/quality/lint.mts",
    "tooling/quality/pending.json",
  ]) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    copyFileSync(join(root, file), join(directory, file));
  }

  return directory;
}

const reportSchema = z.object({
  number_of_files: z.number(),
  diagnostics: z.array(
    z.object({
      filename: z.string(),
      code: z.string(),
      message: z.string(),
      help: z.string().nullish(),
    }),
  ),
});

export function lintSamples(
  directory: string,
  files: ReadonlyMap<string, string>,
  status: 0 | 1,
) {
  for (const [file, content] of files) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), content);
  }

  const result = invoke(
    ["--format", "json", ...files.keys()],
    directory,
    join(directory, "tooling/quality/lint.mts"),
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
