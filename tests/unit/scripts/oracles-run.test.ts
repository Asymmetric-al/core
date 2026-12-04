import { describe, expect, it } from "vitest";

import {
  coreReplayLine,
  emptyWorkspaceProblem,
  oracleEnvironment,
  oracleVitestArguments,
  parseRunArguments,
} from "../../../scripts/oracles/run.mjs";

describe("the routine oracle run is a function of the commit", () => {
  it("pins the repository seed when the caller sets none", () => {
    expect(oracleEnvironment({}, false).ORACLE_SEED).toBe("20261204");
  });

  it("keeps a seed the caller set, so a replay line works", () => {
    expect(oracleEnvironment({ ORACLE_SEED: "7" }, false).ORACLE_SEED).toBe(
      "7",
    );
  });

  it("leaves every other variable alone", () => {
    expect(
      oracleEnvironment({ PATH: "/bin", ORACLE_PATH: "0:1" }, false),
    ).toEqual({ PATH: "/bin", ORACLE_PATH: "0:1", ORACLE_SEED: "20261204" });
  });
});

describe("exploration draws fresh seeds and runs longer", () => {
  it("sets no seed and multiplies the run budget", () => {
    expect(oracleEnvironment({}, true)).toEqual({
      ORACLE_RUNS_MULTIPLIER: "10",
    });
  });

  it("keeps a multiplier the caller set", () => {
    expect(
      oracleEnvironment({ ORACLE_RUNS_MULTIPLIER: "50" }, true)
        .ORACLE_RUNS_MULTIPLIER,
    ).toBe("50");
  });
});

describe("arguments", () => {
  it("reads workspaces, the explore flag and what follows -- for Vitest", () => {
    expect(
      parseRunArguments(["packages/api", "--explore", "--", "-t", "money"]),
    ).toEqual({
      workspaces: ["packages/api"],
      explore: true,
      passthrough: ["-t", "money"],
    });
  });

  it("runs every oracle workspace when none is named", () => {
    expect(parseRunArguments([])).toEqual({
      workspaces: [],
      explore: false,
      passthrough: [],
    });
  });

  it("runs Vitest on the workspace's oracle configuration", () => {
    expect(oracleVitestArguments(["-t", "money"])).toEqual([
      "run",
      "--config",
      "vitest.oracle.config.mjs",
      "-t",
      "money",
    ]);
  });
});

describe("a failure prints a replay line that works from the repository root", () => {
  const pattern = String.raw`'^money\.parse\.exact-units(?: | > )random seed: no units$'`;

  it("rewrites the framework's replay line for the workspace", () => {
    expect(
      coreReplayLine(
        `Replay: ORACLE_SEED=20261204 ORACLE_PATH=0:0:1 ORACLE_PROPERTY='money.parse.exact-units' ORACLE_UNIT='random seed: no units' vitest run -t ${pattern}\u001B[39m`,
        "packages/api",
      ),
    ).toBe(
      `Core replay: ORACLE_SEED=20261204 ORACLE_PATH=0:0:1 ORACLE_PROPERTY='money.parse.exact-units' ORACLE_UNIT='random seed: no units' bun run test:oracles packages/api -- -t ${pattern}`,
    );
  });

  it("rewrites the framework's rerun line for the workspace", () => {
    expect(coreReplayLine(`Rerun: -t ${pattern}`, "packages/auth")).toBe(
      `Core rerun: bun run test:oracles packages/auth -- -t ${pattern}`,
    );
  });

  it("leaves every other line alone", () => {
    expect(coreReplayLine("Law: For every amount", "packages/api")).toBeNull();
  });
});

describe("a workspace with an oracle configuration and no oracle file", () => {
  it("fails with its own message instead of a Vitest run that finds nothing", () => {
    expect(
      emptyWorkspaceProblem({
        dir: "packages/auth",
        hasConfig: true,
        oracleFiles: [],
      }),
    ).toBe(
      "packages/auth: vitest.oracle.config.mjs is present and tests/oracles holds no oracle file",
    );
  });

  it("is not a problem once the workspace has an oracle file", () => {
    expect(
      emptyWorkspaceProblem({
        dir: "packages/api",
        hasConfig: true,
        oracleFiles: ["tests/oracles/money-units.oracle.ts"],
      }),
    ).toBeNull();
  });
});
