import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  emptyWorkspaceProblem,
  main,
  oracleEnvironment,
  oracleVitestArguments,
  parseRunArguments,
} from "../../../scripts/oracles/run.mjs";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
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
    const files = {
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
    expect(oracleEnvironment({}, false)).toEqual({ ORACLE_SEED: "20261204" });
  });

  it("keeps a seed the caller set, so a replay line works", () => {
    expect(oracleEnvironment({ ORACLE_SEED: "7" }, false)).toEqual({
      ORACLE_SEED: "7",
    });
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
    expect(oracleEnvironment({ ORACLE_RUNS_MULTIPLIER: "50" }, true)).toEqual({
      ORACLE_RUNS_MULTIPLIER: "50",
    });
  });
});

describe("arguments", () => {
  it("reads workspaces, the explore flag and what follows -- for Vitest", () => {
    expect(
      parseRunArguments(["packages/api", "--explore", "--", "-t", "money"]),
    ).toEqual({
      workspaces: ["packages/api"],
      explore: true,
      unread: [],
      passthrough: ["-t", "money"],
    });
  });

  it("runs every oracle workspace when none is named", () => {
    expect(parseRunArguments([])).toEqual({
      workspaces: [],
      explore: false,
      unread: [],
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
      ranFile: string | null,
    ) => {
      runs.push({ dir: workspace.dir, seed: env.ORACLE_SEED, passthrough });

      if (ranFile !== null) {
        writeFileSync(ranFile, "1");
      }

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

  it.each([
    ["process.exit(3)", 1],
    ['process.kill(process.pid, "SIGKILL")', 1],
    ["process.exit(0)", 0],
  ])(
    "starts Vitest in the workspace with the seed and the arguments, and reads its end (%s) as %i",
    async (ending, status) => {
      quietConsole();
      const root = repository({ "packages/a": ["a.oracle.ts"] });
      const vitest = path.join(root, "node_modules/vitest/vitest.mjs");
      const seen = path.join(root, "seen.json");
      mkdirSync(path.dirname(vitest), { recursive: true });
      writeFileSync(
        vitest,
        `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.cwd(), process.env.ORACLE_SEED, ...process.argv.slice(2)]));
writeFileSync(process.env.CORE_ORACLE_RAN_FILE, "1");
${ending};
`,
      );

      await expect(
        main(["--", "--bail", "1"], {
          root,
          env: { ...process.env, ORACLE_SEED: "7" },
        }),
      ).resolves.toBe(status);
      expect(JSON.parse(readFileSync(seen, "utf-8"))).toEqual([
        realpathSync(path.join(root, "packages/a")),
        "7",
        "run",
        "--config",
        "vitest.oracle.config.mjs",
        "--reporter=default",
        `--reporter=${path.join(repositoryRoot, "scripts/oracles/lib/ran-reporter.mjs")}`,
        "--bail",
        "1",
      ]);
    },
  );

  const fakeVitest = (root: string) => {
    const vitest = path.join(root, "node_modules/vitest/vitest.mjs");
    mkdirSync(path.dirname(vitest), { recursive: true });
    writeFileSync(
      vitest,
      `import { readFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
const at = argv.indexOf("-t");
const [passed, failed] = argv[at + 1] === "money" ? JSON.parse(readFileSync("ran.json", "utf-8")) : [0, 0];
if (argv.some((one) => one.startsWith("--reporter=") && one.endsWith("ran-reporter.mjs"))) {
  writeFileSync(process.env.CORE_ORACLE_RAN_FILE, String(passed + failed));
}
process.exit(failed);
`,
    );
  };

  const filteredRun = (ran: Record<string, [number, number]>) => {
    const root = repository(
      Object.fromEntries(Object.keys(ran).map((dir) => [dir, ["a.oracle.ts"]])),
    );

    fakeVitest(root);

    for (const [dir, counts] of Object.entries(ran)) {
      writeFileSync(path.join(root, dir, "ran.json"), JSON.stringify(counts));
    }

    return root;
  };

  it("is 1 when no law ran with the arguments that were given", async () => {
    const errors = quietConsole();
    const root = filteredRun({ "packages/a": [1, 0], "packages/b": [1, 0] });

    await expect(
      main(["packages/a", "--", "-t", "misspelled"], {
        root,
        env: { ...process.env },
      }),
    ).resolves.toBe(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith(
      "oracles: FAIL no law ran with these arguments, so nothing was checked",
    );
  });

  it("is 0 when only the first selected workspace holds the law, and it passes", async () => {
    const errors = quietConsole();
    const root = filteredRun({ "packages/a": [1, 0], "packages/b": [0, 0] });

    await expect(
      main(["packages/a", "packages/b", "--", "-t", "money"], {
        root,
        env: { ...process.env },
      }),
    ).resolves.toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it.each([
    [["-t", "exact"], 0],
    [["-t", "misspelled"], 1],
    [["--test-name-pattern", "misspelled"], 1],
    [["--t=misspelled"], 1],
    [["-t", "exact", "--reporter=json", "--outputFile=own.json"], 0],
    [["-t", "exact", "--", "ignored"], 0],
  ])(
    "reads the end of a real Vitest run with %j as %i",
    async (filter, answer) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      const root = repository({ "packages/a": ["a.oracle.ts"] });
      const workspace = path.join(root, "packages/a");
      symlinkSync(
        path.join(repositoryRoot, "node_modules"),
        path.join(root, "node_modules"),
        "junction",
      );
      writeFileSync(
        path.join(workspace, "vitest.oracle.config.mjs"),
        `export default { test: { include: ["tests/oracles/*.oracle.ts"] } };\n`,
      );
      writeFileSync(
        path.join(workspace, "tests/oracles/a.oracle.ts"),
        `import { expect, it } from "vitest";\nit("exact", () => expect(1).toBe(1));\n`,
      );

      await expect(
        main(["packages/a", "--", "--no-fsModuleCache", ...filter], {
          root,
          env: { ...process.env },
        }),
      ).resolves.toBe(answer);
      expect(existsSync(path.join(workspace, "own.json"))).toBe(
        filter.includes("--outputFile=own.json"),
      );
    },
    60_000,
  );

  it.each([["--testNamePattern=money"], ["-t", "money"], ["--verbose"]])(
    "is 1 for %s before --, and runs nothing",
    async (...argv) => {
      const errors = quietConsole();
      const { runs, run } = runner();

      await expect(
        main(argv, { root: twoWorkspaces(), env: {}, run }),
      ).resolves.toBe(1);
      expect(runs).toEqual([]);
      expect(errors.mock.calls).toEqual([
        [
          `oracles: cannot read ${argv[0]}; name a workspace before the Vitest arguments: bun run test:oracles <workspace> -- -t <property id>`,
        ],
      ]);
    },
  );

  it("is 0 when a law in any selected workspace matches the name filter and passes", async () => {
    const errors = quietConsole();
    const root = filteredRun({ "packages/a": [0, 0], "packages/b": [1, 0] });

    await expect(
      main(["--", "-t", "money"], { root, env: { ...process.env } }),
    ).resolves.toBe(0);
    expect(errors).not.toHaveBeenCalled();
  });

  it("is 1 without the filter message when the matching law fails", async () => {
    const errors = quietConsole();
    const root = filteredRun({ "packages/a": [0, 1] });

    await expect(
      main(["--", "-t", "money"], { root, env: { ...process.env } }),
    ).resolves.toBe(1);
    expect(errors).not.toHaveBeenCalled();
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
