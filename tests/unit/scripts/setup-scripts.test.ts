import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadDatabaseAction } from "../helpers/workflow-yaml";
import { runUnitTests } from "../../../scripts/verify/unit-tests.mjs";

const repoRoot = process.cwd();

function readScript(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

describe("setup script contracts", () => {
  it("checks Bun before creating the Mission Control environment even when installation is skipped", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cloud-setup-"));
    const cloud = "scripts/dev/setup-mission-control-cloud.mjs";

    try {
      for (const file of [
        ".bun-version",
        "package.json",
        cloud,
        "scripts/lib/invoked-directly.mjs",
        "scripts/verify/bun-version.mjs",
        "scripts/verify/bun-lock-drift.mjs",
      ]) {
        const target = path.join(dir, file);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(file, target);
      }

      const run = (env: NodeJS.ProcessEnv) =>
        spawnSync(
          process.execPath,
          [cloud, "--skip-install", "--skip-skills-verify"],
          { cwd: dir, encoding: "utf-8", env },
        );

      const mismatch = run({
        ...process.env,
        npm_config_user_agent: "bun/1.4.5",
      });

      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain("1.4.5");
      expect(existsSync(path.join(dir, ".env.local"))).toBe(false);

      writeFileSync(
        path.join(dir, "bun.lock"),
        '{"lockfileVersion":1,"workspaces":{}}',
      );

      const drift = spawnSync(
        process.execPath,
        [cloud, "--skip-skills-verify"],
        {
          cwd: dir,
          encoding: "utf-8",
        },
      );

      expect(drift.status).toBe(1);
      expect(drift.stderr).toContain("bun.lock");
      expect(existsSync(path.join(dir, ".env.local"))).toBe(false);

      const good = run(process.env);
      expect(good.status, good.stderr).toBe(0);
      expect(existsSync(path.join(dir, ".env.local"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a setup binary different from the runtime verified on PATH", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/verify/bun-version.mjs", "--runtime", process.execPath],
      { encoding: "utf-8" },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("setup executable");
    expect(result.stderr).toContain(process.versions.node);
  });

  it("guards the migration composite before the frozen install", () => {
    const { steps } = loadDatabaseAction().runs;

    const install = steps.find((step) => step.name === "Install dependencies");
    expect(install).toEqual({
      name: "Install dependencies",
      shell: "bash",
      run: [
        "node scripts/verify/bun-version.mjs --runtime",
        "bun ci --no-cache --backend=copyfile",
        "bash scripts/github/canvas-prebuild.sh verify",
        "",
      ].join("\n"),
    });
  });

  it("forwards the nested PowerShell entry point's switches and exit code", () => {
    const script = readScript("scripts/setup/index.ps1");
    expect(script).toContain("[switch]$SkipInstall");
    expect(script).toMatch(
      /& \(Join-Path \$PSScriptRoot '\.\.\/setup\.ps1'\) @PSBoundParameters\s+exit \$LASTEXITCODE\s*$/,
    );
  });

  it("keeps PowerShell setup on native script commands instead of routing Windows paths through Bash", () => {
    const script = readScript("scripts/setup.ps1");

    expect(script).toContain("Require-Command 'node'");
    expect(script).toContain(
      "$bunExecutable = & bun --print 'process.execPath'",
    );
    expect(script).toContain("& node scripts/verify/node-version.mjs");
    expect(script).toContain(
      "& node scripts/verify/bun-version.mjs --runtime $bunExecutable",
    );
    expect(script).toContain("& node scripts/verify/bun-version.mjs");
    expect(script).toContain("& node scripts/verify/bun-lock-drift.mjs");
    expect(script).toContain("& $bunExecutable install --frozen-lockfile");
    expect(script).toContain("& $bunExecutable run skills:verify");
    expect(script).toContain("& supabase --version 2>&1");
    expect(script).toContain("$previousErrorActionPreference");
    expect(script).toContain("[Console]::Error.WriteLine");
    expect(script).not.toContain("bun-version.sh");
    expect(script).not.toContain("supabase --version 2>$null");
    expect(script).not.toContain("Write-Error");
  });

  it("checks Node before Unix setup invokes Node-backed verification scripts", () => {
    const script = readScript("scripts/setup/index.sh");

    expect(script).toContain("require_cmd bun");
    expect(script).toContain("require_cmd node");
    expect(script).toContain(
      'bun_executable="$(bun --print process.execPath)"',
    );
    expect(script).toContain(
      'node "$ROOT_DIR/scripts/verify/bun-version.mjs" --runtime "$bun_executable"',
    );
    expect(script).toContain('"$bun_executable" install --frozen-lockfile');
    expect(script).toContain(
      'node "$ROOT_DIR/scripts/verify/bun-lock-drift.mjs"',
    );
    expect(script).toContain(
      'node "$ROOT_DIR/scripts/verify/node-version.mjs"',
    );
    expect(script.indexOf("require_cmd node")).toBeLessThan(
      script.indexOf('bash "$ROOT_DIR/scripts/verify/bun-version.sh"'),
    );
    expect(
      script.indexOf('node "$ROOT_DIR/scripts/verify/node-version.mjs"'),
    ).toBeLessThan(
      script.indexOf('bash "$ROOT_DIR/scripts/verify/bun-version.sh"'),
    );
  });

  it("keeps the Windows unit-test preflight on the cross-platform Bun version script", () => {
    const spawn = vi
      .fn()
      .mockReturnValueOnce({ error: new Error("Node dispatch unavailable") })
      .mockReturnValueOnce({ status: 0 })
      .mockReturnValueOnce({ status: 0 });

    expect(runUnitTests("win32", spawn)).toBe(0);
    expect(spawn).toHaveBeenNthCalledWith(
      1,
      process.execPath,
      [path.join(repoRoot, "scripts/verify/bun-version.mjs")],
      { shell: false, stdio: "inherit" },
    );
    expect(spawn).toHaveBeenNthCalledWith(
      2,
      "bun",
      ["run", "verify:bun-version"],
      { shell: false, stdio: "inherit" },
    );
    expect(spawn.mock.calls[2]?.[0]).toBe(process.execPath);
    expect(spawn.mock.calls[2]?.[1]).toHaveProperty(
      [0],
      path.join(repoRoot, "node_modules/vitest/vitest.mjs"),
    );
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it("checks all PowerShell prerequisites before running external verification", () => {
    const script = readScript("scripts/setup.ps1");
    const bunIndex = script.indexOf("Require-Command 'bun'");
    const nodeIndex = script.indexOf("Require-Command 'node'");

    const nodeVersionIndex = script.indexOf(
      "& node scripts/verify/node-version.mjs",
    );

    const gitIndex = script.indexOf("Require-Command 'git'");

    const verifyBunIndex = script.indexOf(
      "& node scripts/verify/bun-version.mjs",
    );

    expect(bunIndex).toBeGreaterThanOrEqual(0);
    expect(nodeIndex).toBeGreaterThanOrEqual(0);
    expect(nodeVersionIndex).toBeGreaterThanOrEqual(0);
    expect(gitIndex).toBeGreaterThanOrEqual(0);
    expect(verifyBunIndex).toBeGreaterThanOrEqual(0);
    expect(bunIndex).toBeLessThan(verifyBunIndex);
    expect(nodeIndex).toBeLessThan(verifyBunIndex);
    expect(nodeVersionIndex).toBeLessThan(verifyBunIndex);
    expect(gitIndex).toBeLessThan(verifyBunIndex);
  });
});
