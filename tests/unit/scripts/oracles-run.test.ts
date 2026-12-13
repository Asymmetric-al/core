import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  coreReplayLine,
  emptyWorkspaceProblem,
  main,
  oracleEnvironment,
  oracleVitestArguments,
  parseRunArguments,
} from "../../../scripts/oracles/run.mjs";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }

  vi.restoreAllMocks();
});

function repository(workspaces: Record<string, string[]>) {
  const root = mkdtempSync(path.join(os.tmpdir(), "oracle-run-"));
  roots.push(root);

  for (const [dir, oracleFiles] of Object.entries(workspaces)) {
    const files: Record<string, string> = {
      [`${dir}/package.json`]: '{ "name": "fixture" }\n',
      [`${dir}/vitest.oracle.config.mjs`]: "export default {};\n",
      ...Object.fromEntries(
        oracleFiles.map((name) => [`${dir}/tests/oracles/${name}`, "\n"]),
      ),
    };

    for (const [file, content] of Object.entries(files)) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }

  return root;
}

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

  it("drops a seed left in the caller's environment, so exploring is not one seed repeated", () => {
    expect(oracleEnvironment({ ORACLE_SEED: "7", PATH: "/bin" }, true)).toEqual(
      { PATH: "/bin", ORACLE_RUNS_MULTIPLIER: "10" },
    );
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

  it("rewrites the PowerShell replay line Windows prints, keeping its environment assignments", () => {
    expect(
      coreReplayLine(
        "Replay (PowerShell): $env:ORACLE_SEED='20261204'; $env:ORACLE_PATH='0:0:1'; vitest run -t 'money.parse.exact-units random seed'",
        "packages/api",
      ),
    ).toBe(
      "Core replay (PowerShell): $env:ORACLE_SEED='20261204'; $env:ORACLE_PATH='0:0:1'; bun run test:oracles packages/api -- -t 'money.parse.exact-units random seed'",
    );
  });

  it("rewrites the cmd replay line Windows prints, keeping its set commands", () => {
    expect(
      coreReplayLine(
        'Replay (cmd): set "ORACLE_SEED=20261204" && set "ORACLE_PATH=0:0:1" && vitest run -t "money.parse.exact-units random seed"',
        "packages/api",
      ),
    ).toBe(
      'Core replay (cmd): set "ORACLE_SEED=20261204" && set "ORACLE_PATH=0:0:1" && bun run test:oracles packages/api -- -t "money.parse.exact-units random seed"',
    );
  });

  it("rewrites the rerun line Windows prints for each shell", () => {
    expect(
      coreReplayLine("Rerun (PowerShell): -t 'fixed seed'", "packages/auth"),
    ).toBe(
      "Core rerun (PowerShell): bun run test:oracles packages/auth -- -t 'fixed seed'",
    );
    expect(
      coreReplayLine('Rerun (cmd): -t "fixed seed"', "packages/auth"),
    ).toBe(
      'Core rerun (cmd): bun run test:oracles packages/auth -- -t "fixed seed"',
    );
  });

  it("adds nothing to a cmd line that only points at the PowerShell line", () => {
    expect(
      coreReplayLine(
        "Replay (cmd): use the PowerShell line for this name",
        "packages/api",
      ),
    ).toBeNull();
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

describe("the run's exit status", () => {
  type Run = { dir: string; seed: string | undefined; passthrough: string[] };

  function runner(failing: string[] = []) {
    const runs: Run[] = [];

    const run = async (
      _root: string,
      workspace: { dir: string },
      env: Record<string, string | undefined>,
      passthrough: string[],
    ) => {
      runs.push({ dir: workspace.dir, seed: env.ORACLE_SEED, passthrough });

      return failing.includes(workspace.dir) ? 1 : 0;
    };

    return { runs, run };
  }

  const quietConsole = () => {
    vi.spyOn(console, "log").mockImplementation(() => {});

    return vi.spyOn(console, "error").mockImplementation(() => {});
  };

  const twoWorkspaces = () =>
    repository({
      "packages/a": ["a.oracle.ts"],
      "packages/b": ["b.oracle.ts"],
    });

  it("is 0 when every workspace passes, each run with the repository seed", async () => {
    quietConsole();
    const { runs, run } = runner();
    await expect(
      main([], { root: twoWorkspaces(), env: {}, run }),
    ).resolves.toBe(0);
    expect(runs).toEqual([
      { dir: "packages/a", seed: "20261204", passthrough: [] },
      { dir: "packages/b", seed: "20261204", passthrough: [] },
    ]);
  });

  it("is 1 when one workspace fails, and the later one still runs", async () => {
    quietConsole();
    const { runs, run } = runner(["packages/a"]);
    await expect(
      main([], { root: twoWorkspaces(), env: {}, run }),
    ).resolves.toBe(1);
    expect(runs.map((one) => one.dir)).toEqual(["packages/a", "packages/b"]);
  });

  it("runs only the workspace that was named and hands Vitest what follows --", async () => {
    quietConsole();
    const { runs, run } = runner();

    const status = await main(["packages/b", "--", "-t", "money"], {
      root: twoWorkspaces(),
      env: { ORACLE_SEED: "7" },
      run,
    });

    expect(status).toBe(0);
    expect(runs).toEqual([
      { dir: "packages/b", seed: "7", passthrough: ["-t", "money"] },
    ]);
  });

  it("is 1 for a path that is no oracle workspace, and runs nothing", async () => {
    const errors = quietConsole();
    const { runs, run } = runner();

    const status = await main(["packages/none"], {
      root: twoWorkspaces(),
      env: {},
      run,
    });

    expect(status).toBe(1);
    expect(runs).toEqual([]);
    expect(errors.mock.calls).toEqual([
      ["oracles: no oracle workspace at packages/none"],
    ]);
  });

  it("is 1 when the repository holds no oracle workspace", async () => {
    const errors = quietConsole();
    const { run } = runner();
    await expect(
      main([], { root: repository({}), env: {}, run }),
    ).resolves.toBe(1);
    expect(errors.mock.calls).toEqual([["oracles: no oracle workspace found"]]);
  });

  it("is 1 for a workspace with a configuration and no oracle file, and still runs the others", async () => {
    const errors = quietConsole();
    const { runs, run } = runner();

    const root = repository({
      "packages/a": [],
      "packages/b": ["b.oracle.ts"],
    });

    await expect(main([], { root, env: {}, run })).resolves.toBe(1);
    expect(runs.map((one) => one.dir)).toEqual(["packages/b"]);
    expect(errors.mock.calls).toEqual([
      [
        "oracles: FAIL packages/a: vitest.oracle.config.mjs is present and tests/oracles holds no oracle file",
      ],
    ]);
  });

  it("does not pin a seed for an exploring run", async () => {
    quietConsole();
    const { runs, run } = runner();

    const status = await main(["--explore"], {
      root: twoWorkspaces(),
      env: {},
      run,
    });

    expect(status).toBe(0);
    expect(runs.map((one) => one.seed)).toEqual([undefined, undefined]);
  });
});
