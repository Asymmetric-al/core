import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  collectGitHubWorkflowBunPinDrift,
  isGitHubWorkflowFile,
  readEnginesNode,
  readExpectedVersion,
  runtimeMismatch,
} from "../../../scripts/verify/bun-version.mjs";

const fixtureRoots = new Set<string>();

afterEach(() => {
  for (const root of fixtureRoots) {
    rmSync(root, { recursive: true, force: true });
  }

  fixtureRoots.clear();
});

const repositoryRoot = process.cwd();

const verifierSourcePath = path.join(
  repositoryRoot,
  "scripts",
  "verify",
  "bun-version.mjs",
);

const VERIFIED_STABLE_BUN = "1.5.0";
const PINNED_TURBO = "2.11.17";

const WORKFLOW_DIR = path.join(repositoryRoot, ".github", "workflows");

function readPackageJson() {
  return z
    .object({
      packageManager: z.string(),
      devDependencies: z.record(z.string(), z.string()),
      engines: z.object({ node: z.string() }),
    })
    .parse(
      JSON.parse(
        readFileSync(path.join(repositoryRoot, "package.json"), "utf-8"),
      ),
    );
}

function countMatches(source: string, pattern: RegExp): number {
  return source.match(pattern)?.length ?? 0;
}

function writePinFixture(options: {
  packageManager: string;
  bunVersion?: string | null;
}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bun-version-mjs-"));
  fixtureRoots.add(dir);
  writeFileSync(
    path.join(dir, "package.json"),
    `${JSON.stringify({ packageManager: options.packageManager }, null, 2)}\n`,
  );

  if (options.bunVersion !== null && options.bunVersion !== undefined) {
    writeFileSync(path.join(dir, ".bun-version"), `${options.bunVersion}\n`);
  }

  return dir;
}

function writeIsolatedVerifier(options: {
  packageManager: string;
  bunVersion?: string | null;
}) {
  const isolatedRoot = writePinFixture(options);
  const scriptDir = path.join(isolatedRoot, "scripts", "verify");
  mkdirSync(scriptDir, { recursive: true });
  const scriptPath = path.join(scriptDir, "bun-version.mjs");
  copyFileSync(verifierSourcePath, scriptPath);
  mkdirSync(path.join(isolatedRoot, "scripts", "lib"), { recursive: true });
  copyFileSync(
    path.join(repositoryRoot, "scripts/lib/invoked-directly.mjs"),
    path.join(isolatedRoot, "scripts/lib/invoked-directly.mjs"),
  );

  return { repoRoot: isolatedRoot, scriptPath };
}

function writeIsolatedWorkflow(
  repoRoot: string,
  bunVersion: string,
  fileName = "ci.yml",
) {
  const workflowDir = path.join(repoRoot, ".github", "workflows");
  mkdirSync(workflowDir, { recursive: true });
  writeFileSync(
    path.join(workflowDir, fileName),
    [
      "name: ci",
      "on: push",
      "env:",
      `  BUN_VERSION: "${bunVersion}"`,
      "jobs:",
      "  check:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - uses: oven-sh/setup-bun@v2",
      "        with:",
      `          bun-version: \${{ env.BUN_VERSION }}`,
      "",
    ].join("\n"),
  );
}

function spawnVerifier(scriptPath: string, env?: Partial<NodeJS.ProcessEnv>) {
  return spawnSync(process.execPath, [scriptPath], {
    encoding: "utf-8",
    env: env ? { ...process.env, ...env } : process.env,
  });
}

function expectedScriptPrefix(app: string, scriptName: string) {
  if (app === "admin" && scriptName === "build") {
    return /^node \.\.\/\.\.\/scripts\/cms\/check-payload-database-config\.mjs && next /;
  }

  if (scriptName === "dev") {
    return new RegExp(
      String.raw`^node \.\./\.\./scripts/dev/next-dev\.mjs ${app} \d+$`,
      "u",
    );
  }

  return /^next /;
}

describe("Bun toolchain pin sync", () => {
  const packageJson = readPackageJson();

  it("readExpectedVersion returns the verified stable pin", () => {
    expect(readExpectedVersion(repositoryRoot)).toBe(VERIFIED_STABLE_BUN);
    expect(packageJson.packageManager).toBe(`bun@${VERIFIED_STABLE_BUN}`);
  });

  it("keeps every first-party GitHub Actions BUN_VERSION on the same pin", () => {
    const workflowFiles = readdirSync(WORKFLOW_DIR).filter(
      (name) => isGitHubWorkflowFile(name) === true,
    );

    const bunPins: string[] = [];

    for (const fileName of workflowFiles) {
      const workflow = readFileSync(path.join(WORKFLOW_DIR, fileName), "utf-8");
      const matches = [...workflow.matchAll(/^\s*BUN_VERSION:\s*"([^"]+)"/gm)];

      for (const match of matches) {
        bunPins.push(`${fileName}:${match[1]}`);
      }
    }

    expect(bunPins.length).toBeGreaterThan(0);
    expect(
      collectGitHubWorkflowBunPinDrift(repositoryRoot, VERIFIED_STABLE_BUN),
    ).toEqual([]);
  });

  it("pins every oven-sh/setup-bun step to env.BUN_VERSION", () => {
    const workflowFiles = readdirSync(WORKFLOW_DIR).filter(
      (name) => isGitHubWorkflowFile(name) === true,
    );

    let scannedWorkflows = 0;

    for (const fileName of workflowFiles) {
      const workflow = readFileSync(path.join(WORKFLOW_DIR, fileName), "utf-8");

      const setupBunCount = countMatches(
        workflow,
        /uses:\s*oven-sh\/setup-bun@/g,
      );

      if (setupBunCount === 0) {
        continue;
      }

      scannedWorkflows += 1;
    }

    expect(scannedWorkflows).toBeGreaterThan(0);
    expect(
      collectGitHubWorkflowBunPinDrift(repositoryRoot, VERIFIED_STABLE_BUN),
    ).toEqual([]);
    expect(isGitHubWorkflowFile("ci.yml")).toBe(true);
    expect(isGitHubWorkflowFile("ci.yaml")).toBe(true);
    expect(isGitHubWorkflowFile("README.md")).toBe(false);
  });

  it("keeps first-party Vercel apps on the Node Functions runtime (allowing admin's pre-build Payload TLS check before next build, WP6 part 2a)", () => {
    const appRoots = ["admin", "donor", "missionary"] as const;

    for (const app of appRoots) {
      const vercelConfig = z
        .object({
          bunVersion: z.string().optional(),
          installCommand: z.string().nullish(),
          buildCommand: z.string().nullish(),
        })
        .parse(
          JSON.parse(
            readFileSync(
              path.join(repositoryRoot, "apps", app, "vercel.json"),
              "utf-8",
            ),
          ),
        );

      const buildCommand = vercelConfig.buildCommand ?? "";

      expect(
        vercelConfig.bunVersion,
        `${app} vercel.json bunVersion (Functions runtime opt-in)`,
      ).toBeUndefined();
      expect(vercelConfig.installCommand, `${app} installCommand`).toBe(
        `bunx bun@${VERIFIED_STABLE_BUN} install --cwd ../.. --frozen-lockfile`,
      );
      expect(vercelConfig.installCommand).not.toContain("--save-text-lockfile");
      expect(buildCommand).toBe(
        `cd ../.. && bunx bun@${VERIFIED_STABLE_BUN} run build:${app}`,
      );
      expect(buildCommand, `${app} buildCommand`).not.toMatch(/--bun\b/);

      const appPackage = z
        .object({ scripts: z.record(z.string(), z.string()) })
        .parse(
          JSON.parse(
            readFileSync(
              path.join(repositoryRoot, "apps", app, "package.json"),
              "utf-8",
            ),
          ),
        );

      for (const scriptName of ["dev", "build", "start"] as const) {
        const script = appPackage.scripts?.[scriptName] ?? "";
        expect(script, `${app} scripts.${scriptName}`).not.toMatch(/--bun\b/);

        const prefix = expectedScriptPrefix(app, scriptName);

        expect(script, `${app} scripts.${scriptName}`).toMatch(prefix);
      }
    }
  });

  it("keeps the installed Turborepo pin at the lockfile v1 parser", () => {
    expect(packageJson.devDependencies?.turbo).toBe(PINNED_TURBO);
  });
});

describe("bun-version.mjs pin contract", () => {
  it("accepts a matching stable pin", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.4.0",
    });

    expect(readExpectedVersion(root)).toBe("1.4.0");
  });

  it("accepts a matching pin that used a leading v", () => {
    const root = writePinFixture({
      packageManager: "bun@v1.4.0",
      bunVersion: "v1.4.0",
    });

    expect(readExpectedVersion(root)).toBe("1.4.0");
  });

  it("rejects a canary packageManager pin", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0-canary.20260820.1",
      bunVersion: "1.4.0-canary.20260820.1",
    });

    expect(() => readExpectedVersion(root)).toThrow(/stable bun@x\.y\.z/);
  });

  it("rejects an rc packageManager pin", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0-rc.1",
      bunVersion: "1.4.0-rc.1",
    });

    expect(() => readExpectedVersion(root)).toThrow(/stable bun@x\.y\.z/);
  });

  it("rejects a beta packageManager pin", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0-beta.1",
      bunVersion: "1.4.0-beta.1",
    });

    expect(() => readExpectedVersion(root)).toThrow(/stable bun@x\.y\.z/);
  });

  it("rejects a missing .bun-version file", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: null,
    });

    expect(() => readExpectedVersion(root)).toThrow(/missing \.bun-version/);
  });

  it("rejects a .bun-version that does not match packageManager", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.3.14",
    });

    expect(() => readExpectedVersion(root)).toThrow(
      /\.bun-version \(1\.3\.14\) does not match packageManager bun@1\.4\.0/,
    );
  });

  it("reports a mismatched GitHub workflow BUN_VERSION before the process check", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.4.0",
    });

    try {
      writeIsolatedWorkflow(root, "9.9.9", "ci.yaml");

      expect(collectGitHubWorkflowBunPinDrift(root, "1.4.0")).toEqual([
        "ci.yaml BUN_VERSION is 9.9.9, expected 1.4.0",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not require workflow files when the fixture has none", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.4.0",
    });

    try {
      expect(collectGitHubWorkflowBunPinDrift(root, "1.4.0")).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("workflow setup-bun step ownership", () => {
  function drift(source: string) {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.4.0",
    });

    try {
      mkdirSync(path.join(root, ".github", "workflows"), { recursive: true });
      writeFileSync(path.join(root, ".github", "workflows", "ci.yml"), source);

      return collectGitHubWorkflowBunPinDrift(root, "1.4.0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  const prefix =
    'env:\n  BUN_VERSION: "1.4.0"\njobs:\n  check:\n    runs-on: ubuntu-latest\n';

  const pinnedStep = `      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: \${{ env.BUN_VERSION }}\n`;

  const badStep =
    '      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: "9.9.9"\n';

  it("validates a local composite at each caller with its own inherited Bun pin", () => {
    const root = writePinFixture({
      packageManager: "bun@1.4.0",
      bunVersion: "1.4.0",
    });

    const workflow = path.join(root, ".github/workflows/ci.yml");

    const action = path.join(
      root,
      ".github/actions/setup-migration-database/action.yml",
    );

    const call =
      "    steps:\n      - uses: ./.github/actions/setup-migration-database\n";

    mkdirSync(path.dirname(workflow), { recursive: true });
    mkdirSync(path.dirname(action), { recursive: true });
    writeFileSync(workflow, prefix + call);
    const header = "runs:\n  using: composite\n  steps:\n";
    writeFileSync(action, header + badStep);
    expect(
      collectGitHubWorkflowBunPinDrift(root, "1.4.0").join("\n"),
    ).toContain("setup-migration-database");
    writeFileSync(action, header + pinnedStep);
    expect(collectGitHubWorkflowBunPinDrift(root, "1.4.0")).toEqual([]);
    writeFileSync(
      workflow,
      `jobs:\n  check:\n    runs-on: ubuntu-latest\n${call}`,
    );
    expect(
      collectGitHubWorkflowBunPinDrift(root, "1.4.0").join("\n"),
    ).toContain("no BUN_VERSION");
    writeFileSync(
      action,
      `${header}      - uses: ./.github/actions/setup-migration-database\n`,
    );
    expect(
      collectGitHubWorkflowBunPinDrift(root, "1.4.0").join("\n"),
    ).toContain("cycle");
  });

  it("rejects a wrong setup pin masked by a commented env pin", () => {
    expect(
      drift(
        `${prefix}    steps:\n${
          badStep
        }# bun-version: \${{ env.BUN_VERSION }}\n`,
      ),
    ).not.toEqual([]);
  });

  it("rejects a wrong setup pin masked by an unrelated action input", () => {
    expect(
      drift(
        `${prefix}    steps:\n${
          badStep
        }      - uses: example/action@v1\n        with:\n          bun-version: \${{ env.BUN_VERSION }}\n`,
      ),
    ).not.toEqual([]);
  });

  it("does not take another job's BUN_VERSION as the setup job's environment", () => {
    expect(
      drift(
        `jobs:\n  unrelated:\n    env:\n      BUN_VERSION: "1.4.0"\n    runs-on: ubuntu-latest\n    steps: []\n  check:\n    runs-on: ubuntu-latest\n    steps:\n${
          pinnedStep
        }`,
      ),
    ).not.toEqual([]);
  });

  it("rejects a shadowing job environment with a different quoted pin", () => {
    expect(
      drift(
        `${prefix}    env:\n      BUN_VERSION: '9.9.9'\n    steps:\n${
          pinnedStep
        }`,
      ),
    ).not.toEqual([]);
  });

  it("rejects a shadowing setup-step environment with a different unquoted pin", () => {
    expect(
      drift(
        `${prefix}    steps:\n${
          pinnedStep
        }        env:\n          BUN_VERSION: 9.9.9\n`,
      ),
    ).not.toEqual([]);
  });

  it("checks quoted action references rather than skipping their setup step", () => {
    expect(
      drift(
        `${prefix}    steps:\n${badStep.replace(
          "oven-sh/setup-bun@v2",
          '"oven-sh/setup-bun@v2"',
        )}`,
      ),
    ).not.toEqual([]);
  });

  it("checks every setup step even when a comment balances the old counts", () => {
    expect(
      drift(
        `${prefix}    steps:\n${pinnedStep}${
          badStep
        }# bun-version: \${{ env.BUN_VERSION }}\n`,
      ),
    ).not.toEqual([]);
  });

  it("does not read a run-script string as an environment declaration", () => {
    expect(
      drift(
        `jobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: |\n          BUN_VERSION: "1.4.0"\n${
          pinnedStep
        }`,
      ),
    ).not.toEqual([]);
  });

  it.each(["'1.4.0'", "1.4.0"])(
    "accepts a canonical YAML scalar pin %s",
    (value) => {
      expect(
        drift(`${prefix.replace('"1.4.0"', value)}    steps:\n${pinnedStep}`),
      ).toEqual([]);
    },
  );

  it("accepts correctly scoped job and step env indirection", () => {
    expect(
      drift(
        `jobs:\n  check:\n    runs-on: ubuntu-latest\n    env:\n      BUN_VERSION: "1.4.0"\n    steps:\n${
          pinnedStep
        }        env:\n          BUN_VERSION: "1.4.0"\n`,
      ),
    ).toEqual([]);
  });

  it("supports YAML aliases for the workflow environment", () => {
    expect(
      drift(
        `${prefix.replace(
          "env:",
          "env: &toolchain",
        )}    env: *toolchain\n    steps:\n${pinnedStep}`,
      ),
    ).toEqual([]);
  });

  it("fails closed for malformed workflow YAML", () => {
    expect(drift("jobs: [\n")).not.toEqual([]);
  });
});

describe("bun-version.mjs CLI", () => {
  it("checks workspace manifest drift without installed dependencies", () => {
    const { repoRoot } = writeIsolatedVerifier({
      packageManager: `bun@${VERIFIED_STABLE_BUN}`,
      bunVersion: VERIFIED_STABLE_BUN,
    });

    const script = "scripts/verify/bun-lock-drift.mjs";
    copyFileSync(script, path.join(repoRoot, script));
    const manifest = { name: "app", dependencies: { example: "1.0.0" } };
    mkdirSync(path.join(repoRoot, "apps/app"), { recursive: true });
    writeFileSync(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ name: "core", workspaces: ["apps/*"] }),
    );
    const app = path.join(repoRoot, "apps/app/package.json");
    writeFileSync(app, JSON.stringify(manifest));
    writeFileSync(
      path.join(repoRoot, "bun.lock"),
      JSON.stringify({
        lockfileVersion: 1,
        workspaces: { "": { name: "core" }, "apps/app": manifest },
      }),
    );
    const verified = spawnVerifier(path.join(repoRoot, script));
    expect(verified.status, verified.stderr).toBe(0);
    writeFileSync(
      app,
      JSON.stringify({ ...manifest, dependencies: { example: "2.0.0" } }),
    );
    const drift = spawnVerifier(path.join(repoRoot, script));
    expect(drift.status).toBe(1);
    expect(drift.stderr).toContain("apps/app/package.json");
  });

  it.each(["normal", "runtime"])(
    "rejects a mismatched Bun runner after a Node shim changes PATH (%s)",
    (mode) => {
      const flags = mode === "runtime" ? ["--runtime"] : [];

      const result = spawnSync(
        process.execPath,
        [verifierSourcePath, ...flags],
        {
          encoding: "utf-8",
          env: {
            ...process.env,
            npm_config_user_agent: "bun/1.4.5 npm/? node/v26.3.0",
          },
        },
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("1.4.5");
      expect(result.stderr).toContain(VERIFIED_STABLE_BUN);
    },
  );

  it("validates workflow pins before dependency installation", () => {
    const { repoRoot, scriptPath } = writeIsolatedVerifier({
      packageManager: `bun@${VERIFIED_STABLE_BUN}`,
      bunVersion: VERIFIED_STABLE_BUN,
    });

    try {
      rmSync(path.join(repoRoot, "node_modules"), {
        recursive: true,
        force: true,
      });
      writeIsolatedWorkflow(repoRoot, VERIFIED_STABLE_BUN);

      const result = spawnVerifier(scriptPath);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `Bun version OK: bun@${VERIFIED_STABLE_BUN}`,
      );
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  it("exits 0 when invoked with the real script path and matching pins", () => {
    const result = spawnVerifier(verifierSourcePath);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `Bun version OK: bun@${VERIFIED_STABLE_BUN}`,
    );
  });

  it.skipIf(process.platform === "win32")(
    "still runs main when invoked through a symlink",
    () => {
      const linkPath = path.join(
        tmpdir(),
        `bun-version-link-${Date.now()}.mjs`,
      );

      symlinkSync(verifierSourcePath, linkPath);

      try {
        const result = spawnVerifier(linkPath);

        expect(result.status).toBe(0);
        expect(result.stdout).toContain(
          `Bun version OK: bun@${VERIFIED_STABLE_BUN}`,
        );
        expect(result.stdout).not.toBe("");
      } finally {
        unlinkSync(linkPath);
      }
    },
  );

  it("exits 2 when the isolated pin files are not a stable x.y.z", () => {
    const { scriptPath } = writeIsolatedVerifier({
      packageManager: "bun@1.4.0-rc.1",
      bunVersion: "1.4.0-rc.1",
    });

    const result = spawnVerifier(scriptPath);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/stable bun@x\.y\.z/);
  });

  it("exits 1 when an isolated matching pin disagrees with installed Bun", () => {
    const { scriptPath } = writeIsolatedVerifier({
      packageManager: "bun@0.0.1",
      bunVersion: "0.0.1",
    });

    const result = spawnVerifier(scriptPath);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("error: Bun version mismatch.");
  });

  it("exits 2 when an isolated workflow BUN_VERSION disagrees with the package pin", () => {
    const { repoRoot, scriptPath } = writeIsolatedVerifier({
      packageManager: `bun@${VERIFIED_STABLE_BUN}`,
      bunVersion: VERIFIED_STABLE_BUN,
    });

    try {
      writeIsolatedWorkflow(repoRoot, "9.9.9");

      const result = spawnVerifier(scriptPath);

      expect(result.status).toBe(2);
      expect(result.stderr).toContain("9.9.9");
      expect(result.stderr).toMatch(/workflow|BUN_VERSION/i);
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe("bun-version.mjs --runtime (AL-2671, release 7)", () => {
  const nodeRange = readPackageJson().engines.node;

  const required = `but this repository requires Bun ${VERIFIED_STABLE_BUN} (package.json packageManager) and Node.js ${nodeRange} (package.json engines).`;

  function fakeRuntimeDir(versions: Record<string, string>): string {
    const dir = mkdtempSync(path.join(tmpdir(), "fake-runtime-"));
    fixtureRoots.add(dir);

    for (const [command, version] of Object.entries(versions)) {
      writeFileSync(
        path.join(dir, command),
        [
          "#!/bin/sh",
          'if [ "$1" = "--version" ]; then',
          `  echo "${version}"`,
          "  exit 0",
          "fi",
          "exit 1",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
    }

    return dir;
  }

  function spawnRuntimeCheck(scriptPath: string, pathPrefix?: string) {
    return spawnSync(process.execPath, [scriptPath, "--runtime"], {
      encoding: "utf-8",
      env: pathPrefix
        ? {
            ...process.env,
            PATH: `${pathPrefix}${path.delimiter}${process.env.PATH ?? ""}`,
          }
        : process.env,
    });
  }

  it.skipIf(process.platform === "win32")(
    "verifies the selected PATH install regardless of alternate Bun candidates",
    () => {
      const shadow = fakeRuntimeDir({ bun: "1.4.5" });

      const actual = spawnSync("bun", ["--print", "process.execPath"], {
        encoding: "utf-8",
      }).stdout.trim();

      const failed = spawnVerifier(verifierSourcePath, {
        BUN_BINARY: actual,
        PATH: `${shadow}${path.delimiter}${process.env.PATH}`,
      });

      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("1.4.5");

      const passed = spawnVerifier(verifierSourcePath, {
        BUN_BINARY: path.join(shadow, "bun"),
      });

      expect(passed.status).toBe(0);

      const missing = spawnVerifier(verifierSourcePath, {
        BUN_BINARY: actual,
        PATH: fakeRuntimeDir({}),
      });

      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("not installed or not on PATH");
    },
  );

  it("reads the Node.js range from package.json engines", () => {
    expect(readEnginesNode(repositoryRoot)).toBe(nodeRange);
    expect(nodeRange).toMatch(/^>=\d+\.\d+\.\d+ <\d+$/);
  });

  it.each([undefined, ">=24", "^24.22.3", ">=24.22.3 <25 || >=26"])(
    "refuses an engines.node range it cannot read exactly: %s",
    (range) => {
      const root = writePinFixture({
        packageManager: "bun@1.4.0",
        bunVersion: "1.4.0",
      });

      writeFileSync(
        path.join(root, "package.json"),
        `${JSON.stringify({ packageManager: "bun@1.4.0", engines: range === undefined ? undefined : { node: range } })}\n`,
      );

      expect(() => readEnginesNode(root)).toThrow(/engines\.node/);
    },
  );

  it.each(["24.22.3", "v24.22.3", "24.22.4", "24.23.0"])(
    "accepts the pinned Bun with Node.js %s",
    (node) => {
      expect(
        runtimeMismatch({
          bun: "1.4.3",
          bunPin: "1.4.3",
          node,
          nodeRange: ">=24.22.3 <25",
        }),
      ).toBeNull();
    },
  );

  it.each<[string, string | null, string | null, string, string]>([
    [
      "the Supabase CLI's Bun, as in release 7",
      "1.3.10",
      "24.22.3",
      "Bun 1.3.10",
      "Node.js 24.22.3",
    ],
    ["a newer Bun", "1.4.4", "24.22.3", "Bun 1.4.4", "Node.js 24.22.3"],
    ["no Bun on PATH", null, "24.22.3", "no Bun", "Node.js 24.22.3"],
    [
      "a Node.js below the floor",
      "1.4.3",
      "v24.22.2",
      "Bun 1.4.3",
      "Node.js 24.22.2",
    ],
    [
      "the next Node.js major",
      "1.4.3",
      "25.0.0",
      "Bun 1.4.3",
      "Node.js 25.0.0",
    ],
    [
      "an older Node.js major",
      "1.4.3",
      "22.22.0",
      "Bun 1.4.3",
      "Node.js 22.22.0",
    ],
    [
      "a pre-release Node.js",
      "1.4.3",
      "24.22.3-rc.1",
      "Bun 1.4.3",
      "Node.js 24.22.3-rc.1",
    ],
    ["no Node.js on PATH", "1.4.3", null, "Bun 1.4.3", "no Node.js"],
  ])(
    "names the versions found and required in one sentence for %s",
    (_case, bun, node, foundBun, foundNode) => {
      expect(
        runtimeMismatch({
          bun,
          bunPin: "1.4.3",
          node,
          nodeRange: ">=24.22.3 <25",
        }),
      ).toBe(
        `Found ${foundBun} and ${foundNode} on PATH, but this repository requires Bun 1.4.3 (package.json packageManager) and Node.js >=24.22.3 <25 (package.json engines).`,
      );
    },
  );

  it("passes with the Bun and Node.js on this PATH", () => {
    const result = spawnRuntimeCheck(verifierSourcePath);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Runtime OK: Bun ${VERIFIED_STABLE_BUN}`);
  });

  it.skipIf(process.platform === "win32")(
    "stops with one sentence when the Supabase CLI's Bun 1.3.10 is first on PATH",
    () => {
      const result = spawnRuntimeCheck(
        verifierSourcePath,
        fakeRuntimeDir({ bun: "1.3.10", node: "v24.22.3" }),
      );

      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe(
        `Found Bun 1.3.10 and Node.js 24.22.3 on PATH, ${required}\n`,
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "reads node --version from PATH, not the Node.js that runs the check",
    () => {
      const result = spawnRuntimeCheck(
        verifierSourcePath,
        fakeRuntimeDir({ bun: VERIFIED_STABLE_BUN, node: "v24.21.0" }),
      );

      expect(result.status).toBe(1);
      expect(result.stderr).toBe(
        `Found Bun ${VERIFIED_STABLE_BUN} and Node.js 24.21.0 on PATH, ${required}\n`,
      );
    },
  );

  it("exits 2 when package.json has no engines.node to check against", () => {
    const { scriptPath } = writeIsolatedVerifier({
      packageManager: `bun@${VERIFIED_STABLE_BUN}`,
      bunVersion: VERIFIED_STABLE_BUN,
    });

    const result = spawnRuntimeCheck(scriptPath);

    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/engines\.node/);
  });
});
