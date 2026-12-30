import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { runShard } from "../../../scripts/github/run-realstack-shard.mjs";

const SETS_CMS_ROLE_PASSWORDS =
  /setDisposableRolePassword\(|RELEASE_CMS_(?:OWNER|RUNTIME)_PASSWORD/;

const SHARD_RUN =
  /(?:^|[\s;&|])node\s+["']?scripts\/github\/run-realstack-shard\.mjs["']?\s+([^\s#;&|]+)/g;

const suites = readdirSync("tests", { recursive: true })
  .map((entry) => path.posix.join("tests", String(entry).replaceAll("\\", "/")))
  .filter((file) => /\.realstack(?:\.acceptance)?\.test\.ts$/.test(file))
  .filter((file) => SETS_CMS_ROLE_PASSWORDS.test(readFileSync(file, "utf-8")))
  .sort();

const globToRegExp = (glob: string) =>
  new RegExp(
    `^${glob.replaceAll(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", "[^/]*")}$`,
  );

const names = (line: string, suite: string) =>
  line
    .split(/\s+/)
    .filter((token) => token.startsWith("tests/"))
    .some((token) => globToRegExp(token).test(suite));

type CiVitestInvocation = {
  workflow: string;
  source: string;
  runsSuite: (suite: string) => boolean;
  noFileParallelism: boolean;
};

const expandShardRun = (
  workflow: string,
  line: string,
  spec: string,
): CiVitestInvocation => {
  let capturedArgs: string[] = [];

  runShard({
    spec,
    run: (_command: string, args: string[]) => {
      capturedArgs = args;

      return { status: 0 };
    },
  });

  const suiteSet = new Set(capturedArgs);

  return {
    workflow,
    source: `${line.trim()} (${capturedArgs.slice(0, 4).join(" ")})`,
    runsSuite: (suite) => suiteSet.has(suite),
    noFileParallelism: capturedArgs.includes("--no-file-parallelism"),
  };
};

const vitestRuns: CiVitestInvocation[] = readdirSync(".github/workflows")
  .filter((name) => name.endsWith(".yml"))
  .flatMap((name) =>
    readFileSync(path.join(".github/workflows", name), "utf-8")
      .split("\n")
      .flatMap((line): CiVitestInvocation[] => {
        if (/^\s*#/.test(line)) {
          return [];
        }

        const invocations: CiVitestInvocation[] = [];

        if (/\bvitest run\b/.test(line)) {
          invocations.push({
            workflow: name,
            source: line.trim(),
            runsSuite: (suite) => names(line, suite),
            noFileParallelism: line.includes("--no-file-parallelism"),
          });
        }

        for (const shardMatch of line.matchAll(SHARD_RUN)) {
          if (shardMatch[1]) {
            invocations.push(expandShardRun(name, line, shardMatch[1]));
          }
        }

        return invocations;
      }),
  );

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
      const runs = vitestRuns.filter((run) => run.runsSuite(suite));
      expect(runs.length, suite).toBeGreaterThan(0);

      for (const { workflow, source, noFileParallelism } of runs) {
        expect(noFileParallelism, `${workflow}: ${source}`).toBe(true);
      }
    },
  );
});
