import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const FORMAT = "oxfmt --no-error-on-unmatched-pattern --disable-nested-config";
const PACKAGE_JSON_PATH = "package.json";
const PRE_COMMIT_HOOK_PATH = ".husky/pre-commit";

type PackageJson = {
  scripts: Record<string, string>;
  "lint-staged": Record<string, string[]>;
};

function isOxfmtCommand(command: string): boolean {
  return command.split(" ")[0] === "oxfmt";
}

const packageJson = JSON.parse(
  readFileSync(PACKAGE_JSON_PATH, "utf8"),
) as PackageJson;
const lintStagedConfig = packageJson["lint-staged"];
const preCommitHook = readFileSync(PRE_COMMIT_HOOK_PATH, "utf8");

const globsRunningOxfmt = Object.entries(lintStagedConfig)
  .filter(([, commands]) => commands.some(isOxfmtCommand))
  .map(([glob]) => glob);

describe("format gate contract", () => {
  // The full preflight profile and the required CI `format` job run
  // `bun run format:check` over the whole repo (a push checks only changed
  // files), so an enumerated allowlist lets files under tests/, scripts/, and
  // repo-root paths commit unformatted and fail later.
  it("runs Oxfmt over every staged file, not an enumerated allowlist", () => {
    expect(globsRunningOxfmt).toEqual(["*"]);
  });

  it("ignores staged files Oxfmt cannot parse instead of failing the commit", () => {
    const commands = lintStagedConfig["*"].filter(isOxfmtCommand);

    expect(commands).toHaveLength(1);
    expect(commands[0]).toBe(`${FORMAT} --check`);
    expect(
      lintStagedConfig["{apps,packages,tooling}/**/*.{ts,tsx,js,jsx,mjs,cjs}"],
    ).toEqual(["node tooling/eslint-config/lint.mjs"]);
  });

  it("uses the root Oxc configuration and classic editor SDK without save fixes", () => {
    expect(
      JSON.parse(readFileSync(".vscode/extensions.json", "utf-8")),
    ).toEqual({
      recommendations: ["oxc.oxc-vscode"],
    });
    expect(
      JSON.parse(readFileSync(".vscode/settings.json", "utf-8")),
    ).toMatchObject({
      "editor.defaultFormatter": "oxc.oxc-vscode",
      "editor.formatOnSave": false,
      "editor.codeActionsOnSave": {
        "source.fixAll": "never",
        "source.fixAll.oxc": "never",
        "source.fixAll.eslint": "never",
        "source.organizeImports": "never",
      },
      "oxc.fmt.configPath": "oxfmt.config.mts",
      "oxc.fmt.disableNestedConfig": true,
      "oxc.configPath": "oxlint.config.mts",
      "oxc.disableNestedConfig": true,
      "eslint.enable": false,
      "prettier.enable": false,
      "typescript.tsdk": "node_modules/typescript/lib",
    });
  });

  it("has no direct Prettier dependency", () => {
    for (const section of [
      "devDependencies",
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      expect(packageJson).not.toHaveProperty([section, "prettier"]);
    }
  });

  it("keeps the full-profile and CI format check repo-wide", () => {
    expect(packageJson.scripts["format:check"]).toBe(`${FORMAT} --check`);
    expect(packageJson.scripts.format).toBe(`${FORMAT} --write`);
  });

  // Both globs match code under apps/, packages/, and tooling/, and lint-staged
  // runs separate globs concurrently by default.
  it("runs lint-staged tasks sequentially so ESLint and Oxfmt cannot race", () => {
    expect(preCommitHook).toContain(
      "--concurrent false --no-stash --fail-on-changes --no-hide-partially-staged",
    );
  });
});
