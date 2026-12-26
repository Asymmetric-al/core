import "../helpers/isolated-next-config";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const requireFromRepo = createRequire(path.join(process.cwd(), "package.json"));
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function loadAfterAppDirectory(
  override?: string,
  compile = false,
  fixtureMode = false,
  stub = fixtureMode,
) {
  const root = mkdtempSync(path.join(os.tmpdir(), "core-workspace-env-"));
  temporaryRoots.push(root);
  const app = path.join(root, "apps", "admin");
  mkdirSync(app, { recursive: true });
  writeFileSync(
    path.join(root, ".env.local"),
    "CORE_ENV_LOADER_FIXTURE=from-workspace\n",
  );
  writeFileSync(
    path.join(root, ".env.development"),
    "CORE_ENV_DEV_FIXTURE=development-value\n",
  );

  if (fixtureMode) {
    writeFileSync(
      path.join(app, ".env.local"),
      "CORE_APP_ENV_FIXTURE=from-app\n",
    );
  }

  const loaderPath = path.join(process.cwd(), "scripts/load-workspace-env.mjs");

  if (compile) {
    writeFileSync(
      path.join(app, "next.config.ts"),
      `import { loadWorkspaceEnvironment } from ${JSON.stringify(loaderPath)};
       loadWorkspaceEnvironment(${JSON.stringify(root)});
       export default {};`,
    );
  }

  const source = `
    import { pathToFileURL } from 'node:url';
    const [app,root,nextEnvPath,loaderPath,compiler]=process.argv.slice(1);
    const {default: nextEnv}=await import(pathToFileURL(nextEnvPath));
    nextEnv.loadEnvConfig(app,true);
    if (compiler) {
      const {transpileConfig}=await import(pathToFileURL(compiler));
      const {join}=await import("node:path");
      await transpileConfig({dir:app,nextConfigPath:join(app,"next.config.ts")});
    } else {
      const {loadWorkspaceEnvironment}=await import(pathToFileURL(loaderPath));
      loadWorkspaceEnvironment(root);
    }
    console.log(JSON.stringify({appValue:process.env.CORE_APP_ENV_FIXTURE,value:process.env.CORE_ENV_LOADER_FIXTURE ?? null,development:process.env.CORE_ENV_DEV_FIXTURE ?? null,ambient:process.env.CORE_ENV_AMBIENT_FIXTURE}));
  `;

  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      source,
      app,
      root,
      requireFromRepo.resolve("@next/env"),
      loaderPath,
      compile
        ? requireFromRepo.resolve(
            "next/dist/build/next-config-ts/transpile-config.js",
            { paths: [path.join(process.cwd(), "apps/admin")] },
          )
        : "",
    ],
    {
      encoding: "utf-8",
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "development",
        E2E_SUPABASE_STUB_URL: stub ? "http://127.0.0.1:24397" : undefined,
        ASYM_USE_CI_ENV_DEFAULTS: fixtureMode ? "1" : undefined,
        CORE_ENV_AMBIENT_FIXTURE: "keep-shell-value",
        CORE_ENV_LOADER_FIXTURE: override || undefined,
      },
    },
  );

  expect(result.status, result.stderr).toBe(0);

  return z
    .looseObject({
      value: z.string().nullable(),
      development: z.string().nullable(),
      ambient: z.string(),
    })
    .parse(JSON.parse(result.stdout));
}

describe("workspace environment loading", () => {
  it("keeps machine dotenv values out of tests importing the Next configuration", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-config-unit-"));
    temporaryRoots.push(root);
    writeFileSync(
      path.join(root, ".env.test.local"),
      "CORE_CONFIG_UNIT_PROBE=from-file\n",
    );

    const { loadWorkspaceEnvironment } =
      await import("../../../scripts/load-workspace-env.mjs");

    const before = process.env.CORE_CONFIG_UNIT_PROBE;

    loadWorkspaceEnvironment(root);
    expect(process.env.CORE_CONFIG_UNIT_PROBE).toBe(before);
  });

  it("keeps app and workspace files out when Next compiles a stub build", () => {
    expect(loadAfterAppDirectory(undefined, true, true)).toEqual({
      value: null,
      development: null,
      ambient: "keep-shell-value",
    });
  });

  it("keeps the usual workspace load for wrapped builds without a stub", () => {
    expect(loadAfterAppDirectory(undefined, true, true, false)).toEqual({
      value: "from-workspace",
      development: "development-value",
      ambient: "keep-shell-value",
    });
  });

  it("loads the workspace when Next compiles next.config.ts to CommonJS", () => {
    expect(loadAfterAppDirectory(undefined, true)).toEqual({
      value: "from-workspace",
      development: "development-value",
      ambient: "keep-shell-value",
    });
  });

  it("loads the workspace env after Next has cached an empty app directory", () => {
    expect(loadAfterAppDirectory()).toEqual({
      value: "from-workspace",
      development: "development-value",
      ambient: "keep-shell-value",
    });
  });

  it("preserves explicitly provided deployment or CI variables", () => {
    expect(loadAfterAppDirectory("provided-by-process")).toEqual({
      value: "provided-by-process",
      development: "development-value",
      ambient: "keep-shell-value",
    });
  });
});
