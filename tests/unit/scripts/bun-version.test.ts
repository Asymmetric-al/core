import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const fixtureRoots = new Set<string>();

afterEach(() => {
  for (const root of fixtureRoots) {
    rmSync(root, { recursive: true, force: true });
  }

  fixtureRoots.clear();
});

function createTempFixture(prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  fixtureRoots.add(root);

  return root;
}

const repoRoot = process.cwd();
const scriptPath = path.join(repoRoot, "scripts", "verify", "bun-version.sh");

const { packageManager: expectedPackageManager } = z
  .object({ packageManager: z.string() })
  .parse(
    JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8")),
  );

const bashSystemPath =
  "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function toBashPath(filePath: string): string {
  if (process.platform !== "win32") {
    return filePath;
  }

  return filePath
    .replaceAll("\\", "/")
    .replace(
      /^([A-Za-z]):/,
      (_, drive: string) => `/mnt/${drive.toLowerCase()}`,
    );
}

function resolveBunPath(): string {
  const execPathBase = path.basename(process.execPath).toLowerCase();

  if (execPathBase === "bun" || execPathBase === "bun.exe") {
    return process.execPath;
  }

  const command = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(command, ["bun"], { encoding: "utf-8" });
  const firstMatch = result.stdout?.split(/\r?\n/).find(Boolean);

  if (!firstMatch) {
    throw new Error("Unable to resolve bun on PATH for bun-version test");
  }

  return firstMatch.trim();
}

function runGuard(env: Partial<NodeJS.ProcessEnv> = {}) {
  const bunPath = resolveBunPath();
  const bashBunDir = toBashPath(path.dirname(bunPath));

  return spawnSync("bash", [scriptPath], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PATH: `${bashBunDir}:${bashSystemPath}:${process.env.PATH ?? ""}`,
      ...env,
    },
    encoding: "utf-8",
  });
}

function canRunBunVersionGuard(): boolean {
  try {
    const bunPath = resolveBunPath();
    const bashBunDir = toBashPath(path.dirname(bunPath));

    const result = spawnSync(
      "bash",
      ["-c", "command -v bun >/dev/null 2>&1 && bun --version >/dev/null"],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          PATH: `${bashBunDir}:${bashSystemPath}:${process.env.PATH ?? ""}`,
        },
        encoding: "utf-8",
      },
    );

    return result.status === 0;
  } catch {
    return false;
  }
}

const bashCanRunBun = canRunBunVersionGuard();
const fakeBunCanShadowPath = process.platform !== "win32" && bashCanRunBun;

describe("bun version guard", () => {
  it.runIf(bashCanRunBun)(
    "accepts the installed Bun when it matches packageManager",
    () => {
      const result = runGuard();

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(
        `Bun version OK: ${expectedPackageManager}`,
      );
      expect(result.stderr).toBe("");
    },
    30_000,
  );

  it.runIf(fakeBunCanShadowPath)(
    "fails fast when the Bun binary does not match packageManager",
    () => {
      const fakeBinDir = createTempFixture("fake-bun-");
      const bashFakeBinDir = toBashPath(fakeBinDir);
      const realBun = toBashPath(resolveBunPath());

      writeFileSync(
        path.join(fakeBinDir, "bun"),
        [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          `if [[ "\${1:-}" == "--version" ]]; then`,
          '  echo "1.3.4"',
          "  exit 0",
          "fi",
          'exec "$REAL_BUN" "$@"',
        ].join("\n"),
        { mode: 0o755 },
      );

      const result = runGuard({
        PATH: `${bashFakeBinDir}:${bashSystemPath}:${process.env.PATH ?? ""}`,
        REAL_BUN: realBun,
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("error: Bun version mismatch.");
      expect(result.stderr).toContain(
        `expected (package.json packageManager): ${expectedPackageManager}`,
      );
      expect(result.stderr).toContain(
        "installed (bun --version):              bun@1.3.4",
      );
    },
    30_000,
  );

  it.runIf(fakeBunCanShadowPath)(
    "captures the invoking shell's Bun before a Node shim changes PATH",
    () => {
      const shadow = createTempFixture("runtime-before-node-");
      writeFileSync(path.join(shadow, "bun"), "#!/bin/sh\necho 1.4.5\n", {
        mode: 0o755,
      });
      writeFileSync(
        path.join(shadow, "node"),
        '#!/bin/sh\nexport PATH="$CLEAN_PATH"\nexec "$REAL_NODE" "$@"\n',
        { mode: 0o755 },
      );

      const result = runGuard({
        CLEAN_PATH: process.env.PATH,
        REAL_NODE: process.execPath,
        PATH: `${shadow}:${bashSystemPath}`,
      });

      expect(result.status).toBe(1);
      expect(result.stderr).toContain("1.4.5");
    },
  );

  it.runIf(fakeBunCanShadowPath)(
    "refuses a broken PATH shim even when a matching home installation exists",
    () => {
      const fakeBinDir = createTempFixture("fake-bun-");
      const bunInstallDir = createTempFixture("bun-install-");
      const bunInstallBinDir = path.join(bunInstallDir, "bin");
      const bashFakeBinDir = toBashPath(fakeBinDir);
      const realBun = toBashPath(resolveBunPath());
      mkdirSync(bunInstallBinDir);

      writeFileSync(
        path.join(fakeBinDir, "bun"),
        [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          `if [[ "\${1:-}" == "--version" ]]; then`,
          "  exit 1",
          "fi",
          "exit 42",
        ].join("\n"),
        { mode: 0o755 },
      );
      writeFileSync(
        path.join(bunInstallBinDir, "bun"),
        [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          `if [[ "\${1:-}" == "--version" ]]; then`,
          `  echo "${expectedPackageManager.replace(/^bun@/, "")}"`,
          "  exit 0",
          "fi",
          'exec "$REAL_BUN" "$@"',
        ].join("\n"),
        { mode: 0o755 },
      );

      const result = runGuard({
        BUN_INSTALL: toBashPath(bunInstallDir),
        PATH: `${bashFakeBinDir}:${bashSystemPath}:${process.env.PATH ?? ""}`,
        REAL_BUN: realBun,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("not installed or not on PATH");
    },
    30_000,
  );
});

// Pin-contract and CLI/symlink coverage lives in bun-pin-sync.test.ts so
// Windows `scripts/verify/unit-tests.mjs` still runs it. This file stays
// bash-spawn only because that runner excludes it on Windows.
