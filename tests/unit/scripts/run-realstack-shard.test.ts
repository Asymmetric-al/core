import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  discoverExplicitDatabaseSuites,
  discoverProgramSuites,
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
  });

  it("runs vitest with --no-file-parallelism, strips VITEST_MAX_WORKERS, and rejects empty shards", () => {
    const workflow = `jobs:
  migrate:
    steps:
      - run: bun x vitest run tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts
  migrate-release:
    steps:
      - run: bun x vitest run tests/unit/scripts/release/release-database.realstack.test.ts
`;

    const root = makeTempRepo({
      ".github/workflows/ci-integration.yml": workflow,
      "tests/unit/acceptance/issue-1/a.realstack.acceptance.test.ts": "",
      "tests/unit/scripts/release/release-database.realstack.test.ts": "",
      "tests/unit/acceptance/issue-2/only.realstack.acceptance.test.ts": "",
    });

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
});
