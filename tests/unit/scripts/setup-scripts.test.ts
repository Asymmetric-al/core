import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { runUnitTests } from "../../../scripts/verify/unit-tests.mjs";

const repoRoot = process.cwd();

function readScript(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

describe("setup script contracts", () => {
  it("keeps PowerShell setup on native script commands instead of routing Windows paths through Bash", () => {
    for (const scriptPath of ["scripts/setup.ps1", "scripts/setup/index.ps1"]) {
      const script = readScript(scriptPath);

      expect(script).toContain("Require-Command 'node'");
      expect(script).toContain("& bun run verify:node-version");
      expect(script).toContain("& bun run verify:bun-version");
      expect(script).toContain("& bun run skills:verify");
      expect(script).toContain("& supabase --version 2>&1");
      expect(script).toContain("$previousErrorActionPreference");
      expect(script).toContain("[Console]::Error.WriteLine");
      expect(script).not.toContain("bun-version.sh");
      expect(script).not.toContain("supabase --version 2>$null");
      expect(script).not.toContain("Write-Error");
    }
  });

  it("checks Node before Unix setup invokes Node-backed verification scripts", () => {
    const script = readScript("scripts/setup/index.sh");

    expect(script).toContain("require_cmd bun");
    expect(script).toContain("require_cmd node");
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
    for (const scriptPath of ["scripts/setup.ps1", "scripts/setup/index.ps1"]) {
      const script = readScript(scriptPath);
      const bunIndex = script.indexOf("Require-Command 'bun'");
      const nodeIndex = script.indexOf("Require-Command 'node'");
      const nodeVersionIndex = script.indexOf("& bun run verify:node-version");
      const gitIndex = script.indexOf("Require-Command 'git'");
      const verifyBunIndex = script.indexOf("& bun run verify:bun-version");

      expect(bunIndex).toBeGreaterThanOrEqual(0);
      expect(nodeIndex).toBeGreaterThanOrEqual(0);
      expect(nodeVersionIndex).toBeGreaterThanOrEqual(0);
      expect(gitIndex).toBeGreaterThanOrEqual(0);
      expect(verifyBunIndex).toBeGreaterThanOrEqual(0);
      expect(bunIndex).toBeLessThan(verifyBunIndex);
      expect(nodeIndex).toBeLessThan(verifyBunIndex);
      expect(nodeVersionIndex).toBeLessThan(verifyBunIndex);
      expect(gitIndex).toBeLessThan(verifyBunIndex);
    }
  });
});
