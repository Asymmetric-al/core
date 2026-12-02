import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { aptFixture, runnerImageAptFiles } from "./support/github-apt-fixture";

const scratch: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ci-install-"));
  scratch.push(root);
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ devDependencies: { canvas: "3.2.3" } }),
  );
  const bin = join(root, "bin");
  mkdirSync(bin);
  const command = (name: string, body: string) =>
    writeFileSync(join(bin, name), "#!/bin/bash\nset -eu\n" + body, {
      mode: 0o755,
    });
  function run(
    script: string,
    args: string[] = [],
    env: Record<string, string> = {},
  ) {
    return spawnSync("bash", [resolve("scripts/github", script), ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        RUNNER_TEMP: root,
        ...env,
      },
    });
  }
  return { root, command, run };
}

afterEach(() => {
  for (const path of scratch.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe.skipIf(process.platform !== "linux")("CI dependency installs", () => {
  it.each([
    ["0", 1, 0],
    ["1 0", 2, 0],
    ["1 7", 2, 7],
  ] as const)(
    "bounds Chromium attempts with exit sequence %s",
    (statuses, attempts, status) => {
      const { root, command, run } = fixture();
      mkdirSync(join(root, "scripts/github"), { recursive: true });
      writeFileSync(
        join(root, "scripts/github/prepare-apt.sh"),
        'test "$APT_USE_IMAGE_MIRROR" = 1 && apt-get update',
      );
      command("apt-get", 'echo "$*" >> apt.calls');
      command(
        "bunx",
        `test "$*" = "--no-install playwright install --with-deps chromium"
echo browser >> attempts
set -- ${statuses}
[ "$(wc -l < attempts)" -eq 1 ] && exit "$1"
exit "$2"`,
      );
      expect(run("install-chromium.sh").status).toBe(status);
      expect(
        readFileSync(join(root, "attempts"), "utf8").trim().split("\n"),
      ).toHaveLength(attempts);
      if (attempts === 2)
        expect(readFileSync(join(root, "apt.calls"), "utf8")).toBe("update\n");
    },
  );

  it("refreshes the qualified runner mirror on an install retry", () => {
    const result = aptFixture(runnerImageAptFiles).run({
      unreachableHosts: [],
      env: { APT_USE_IMAGE_MIRROR: "1" },
    });
    expect(result.status).toBe(0);
    expect(result.updateUris.join(" ")).toMatch(/azure\.archive\.ubuntu\.com/);
  });

  it("refuses an unqualified image mirror", () => {
    const result = aptFixture({}).run({ env: { APT_USE_IMAGE_MIRROR: "1" } });
    expect(result.status).not.toBe(0);
  });

  it.each([22, 0])(
    "refuses a failed fetch or unverified canvas archive (curl %s)",
    (status) => {
      const { command, run } = fixture();
      command("curl", `echo garbage; exit ${status}`);
      const result = run("canvas-prebuild.sh", ["stage"]);
      expect(result.status).toBe(status || 1);
    },
  );

  it("requires the pinned installed binary before a job uses canvas", () => {
    const { root, run } = fixture();
    mkdirSync(join(root, "node_modules/canvas/build/Release"), {
      recursive: true,
    });
    writeFileSync(
      join(root, "node_modules/canvas/build/Release/canvas.node"),
      "local build",
    );
    expect(run("canvas-prebuild.sh", ["verify"]).status).toBe(1);
  });
});
