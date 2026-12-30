import { execFileSync } from "node:child_process";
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
import { repositoryGitEnvironment } from "../git/environment.mjs";

export const root = import.meta.url.startsWith("file:")
  ? path.resolve(import.meta.dirname, "../..")
  : process.cwd();

export const policyFiles = [
  "oxlint.config.mts",
  "tooling/quality/parity-rules.json",
  "tooling/eslint-config/comment-classification.mjs",
  "scripts/lib/quality-base.mjs",
  "scripts/lib/read-comments.mjs",
  "scripts/lib/source-comments.mjs",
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

const repairFiles = [
  "tooling/quality/fix.mts",
  "tooling/quality/format.mts",
  "oxfmt.config.mts",
  "scripts/lib/format-options.mts",
  ".prettierignore",
  ".gitignore",
  "package.json",
];

function createWorkspace(repair) {
  const directory = mkdtempSync(path.join(tmpdir(), "quality-policy-"));

  try {
    symlinkSync(
      path.join(root, "node_modules"),
      path.join(directory, "node_modules"),
      "junction",
    );

    const files = [...policyFiles, ...launcherFiles];

    if (repair) {
      files.push(...repairFiles);
      execFileSync("git", ["init", "--quiet"], {
        cwd: directory,
        env: repositoryGitEnvironment(),
      });
    } else {
      writeFileSync(
        path.join(directory, "package.json"),
        '{ "private": true }\n',
      );
    }

    for (const file of files) {
      const destination = path.join(directory, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(path.join(root, file), destination);
    }

    return directory;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });

    throw error;
  }
}

export function policyFixture() {
  return createWorkspace(false);
}

export function createFixFixture() {
  return createWorkspace(true);
}
