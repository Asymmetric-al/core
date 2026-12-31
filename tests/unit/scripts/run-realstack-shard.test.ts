import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import SUITE_SECONDS from "../../../scripts/github/realstack-suite-seconds.json";
import {
  discoverExplicitDatabaseSuites,
  discoverProgramSuites,
  OTHER_SUITE_SECONDS,
  parseShardSpec,
  runShard,
  selectShardFiles,
} from "../../../scripts/github/run-realstack-shard.mjs";

const tempDirs: string[] = [];

function makeTempRepo(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "realstack-shard-"));
  tempDirs.push(root);

  for (const [relativePath, content] of Object.entries(files)) {
    const full = path.join(root, relativePath);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, "utf-8");
  }

  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseShardSpec", () => {
  it("parses valid <shard>/<total> specifications", () => {
    expect(parseShardSpec("1/6")).toEqual({ shard: 1, total: 6 });
    expect(parseShardSpec("6/6")).toEqual({ shard: 6, total: 6 });
  });

  it.each(["", "0/6", "7/6", "1/0", "abc", "1/6 extra", "-1/6"])(
    "rejects invalid spec %j",
    (spec) => {
      expect(() => parseShardSpec(spec)).toThrow(/Invalid shard|exceeds total/);
    },
  );
});

describe("discoverExplicitDatabaseSuites and discoverProgramSuites", () => {
  const workflow = `jobs:
  migrate:
    steps:
      - name: Verify tenant isolation (real stack)
        run: bun x vitest run --no-file-parallelism tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts
  migrate-release:
    steps:
      - name: Verify release
        run: bun x vitest run tests/unit/scripts/release/release-database.realstack.test.ts
  migrate-program-1:
    steps:
      - name: Shard 1
        run: node scripts/github/run-realstack-shard.mjs 1/2
`;

  it("extracts explicit suites from migrate and migrate-release and excludes them from program discovery", () => {
    const explicit = discoverExplicitDatabaseSuites(workflow);

    expect([...explicit].sort()).toEqual([
      "tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts",
      "tests/unit/scripts/release/release-database.realstack.test.ts",
    ]);

    const root = makeTempRepo({
      ".github/workflows/ci-integration.yml": workflow,
      "tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts": "",
      "tests/unit/scripts/release/release-database.realstack.test.ts": "",
      "tests/unit/acceptance/issue-2/b.realstack.acceptance.test.ts": "",
      "tests/unit/acceptance/issue-3/c.realstack.acceptance.test.ts": "",
      "tests/unit/acceptance/issue-3/plain.acceptance.test.ts": "",
    });

    expect(discoverProgramSuites(root)).toEqual([
      "tests/unit/acceptance/issue-2/b.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-3/c.realstack.acceptance.test.ts",
    ]);
  });

  it("fails closed when an explicit database job is missing or has no suites", () => {
    expect(() => discoverExplicitDatabaseSuites("jobs:\n  other:\n")).toThrow(
      /Missing database job 'migrate'/,
    );
    expect(() =>
      discoverExplicitDatabaseSuites(
        "jobs:\n  migrate:\n    steps:\n      - run: echo ok\n  migrate-release:\n    steps:\n      - run: echo ok\n",
      ),
    ).toThrow(/No explicit real-database suites found/);
  });
});

describe("selectShardFiles and runShard", () => {
  it("partitions files deterministically across shards without duplicates or omissions", () => {
    const files = ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"];
    const shard1 = selectShardFiles(files, 1, 2);
    const shard2 = selectShardFiles(files, 2, 2);

    expect(shard1).toEqual(["a.ts", "c.ts", "e.ts"]);
    expect(shard2).toEqual(["b.ts", "d.ts"]);
    expect([...shard1, ...shard2].sort()).toEqual(files);
    expect(selectShardFiles(files.toReversed(), 1, 2)).toEqual(shard1);
  });

  it("gives each file, the slowest first, to the shard that has the least to do", () => {
    const seconds = new Map([
      ["a.ts", 1],
      ["b.ts", 2],
      ["c.ts", 3],
      ["d.ts", 9],
      ["e.ts", 4],
    ]);

    const shard = (index: number) =>
      selectShardFiles([...seconds.keys()], index, 2, seconds);

    expect(shard(1)).toEqual(["a.ts", "d.ts"]);
    expect(shard(2)).toEqual(["b.ts", "c.ts", "e.ts"]);
  });

  it("spreads the measured suites evenly over the six shards", () => {
    const measured = new Map(Object.entries(SUITE_SECONDS));
    const suites = discoverProgramSuites();

    const shards = [1, 2, 3, 4, 5, 6].map((shard) =>
      selectShardFiles(suites, shard, 6),
    );

    const work = shards.map((files) =>
      files.reduce(
        (sum, file) => sum + (measured.get(file) ?? OTHER_SUITE_SECONDS),
        0,
      ),
    );

    expect(shards.flat().toSorted()).toEqual(suites);
    expect(Math.max(...work) - Math.min(...work)).toBeLessThanOrEqual(
      OTHER_SUITE_SECONDS,
    );
  });

  const repoWithOneProgramSuite = () =>
    makeTempRepo({
      ".github/workflows/ci-integration.yml": `jobs:
  migrate:
    steps:
      - run: bun x vitest run tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts
  migrate-release:
    steps:
      - run: bun x vitest run tests/unit/scripts/release/release-database.realstack.test.ts
`,
      "tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts": "",
      "tests/unit/scripts/release/release-database.realstack.test.ts": "",
      "tests/unit/acceptance/issue-2/only.realstack.acceptance.test.ts": "",
    });

  it("runs vitest with --no-file-parallelism, strips VITEST_MAX_WORKERS, and rejects empty shards", () => {
    const root = repoWithOneProgramSuite();

    const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];

    const status = runShard({
      spec: "1/1",
      root,
      env: { PATH: "/usr/bin", VITEST_MAX_WORKERS: "8" },
      run: (
        cmd: string,
        args: string[],
        options: { env: NodeJS.ProcessEnv },
      ) => {
        calls.push({ cmd, args, env: options.env });

        return { status: 0 };
      },
    });

    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(1)).toEqual([
      "run",
      "--no-file-parallelism",
      "tests/unit/acceptance/issue-2/only.realstack.acceptance.test.ts",
    ]);
    expect(calls[0]?.env.VITEST_MAX_WORKERS).toBeUndefined();

    expect(() =>
      runShard({
        spec: "2/2",
        root,
        run: () => ({ status: 0 }),
      }),
    ).toThrow(/matched no test files/);
  });

  it("fails when a suite fails, when the run was cut off and when it never started", () => {
    const root = repoWithOneProgramSuite();

    const ended = (result: { status: number | null; error?: Error }) =>
      runShard({ spec: "1/1", root, run: () => result });

    expect(ended({ status: 1 })).toBe(1);
    expect(ended({ status: null })).toBe(1);
    expect(() =>
      ended({ status: null, error: new Error("spawn failed") }),
    ).toThrow("spawn failed");
  });
});
