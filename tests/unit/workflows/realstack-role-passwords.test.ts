import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const SETS_CMS_ROLE_PASSWORDS =
  /setDisposableRolePassword\(|RELEASE_CMS_(?:OWNER|RUNTIME)_PASSWORD/;

const suites = readdirSync("tests", { recursive: true })
  .map((entry) => path.posix.join("tests", String(entry).replaceAll("\\", "/")))
  .filter((file) => /\.realstack(?:\.acceptance)?\.test\.ts$/.test(file))
  .filter((file) => SETS_CMS_ROLE_PASSWORDS.test(readFileSync(file, "utf-8")))
  .sort();

const globToRegExp = (glob: string) =>
  new RegExp(
    `^${glob.replaceAll(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`,
  );

const vitestRuns = readdirSync(".github/workflows")
  .filter((name) => name.endsWith(".yml"))
  .flatMap((name) =>
    readFileSync(path.join(".github/workflows", name), "utf-8")
      .split("\n")
      .filter((line) => /\bvitest run\b/.test(line))
      .map((line) => ({ workflow: name, line })),
  );

const names = (line: string, suite: string) =>
  line
    .split(/\s+/)
    .filter((token) => token.startsWith("tests/"))
    .some((token) => globToRegExp(token).test(suite));

describe("real-stack suites that set the CMS roles' cluster-wide passwords (AL-2671)", () => {
  it("finds the suites that set them", () => {
    expect(suites).toEqual(
      expect.arrayContaining([
        "tests/unit/cms/cms-database-roles.realstack.test.ts",
        "tests/unit/scripts/release/schema-fingerprint.realstack.test.ts",
      ]),
    );
  });

  it.each(suites)(
    "runs %s in CI only in a vitest call that runs one file at a time",
    (suite) => {
      const runs = vitestRuns.filter(({ line }) => names(line, suite));
      expect(runs.length, suite).toBeGreaterThan(0);

      for (const { workflow, line } of runs) {
        expect(line, `${workflow}: ${line.trim()}`).toContain(
          "--no-file-parallelism",
        );
      }
    },
  );
});
