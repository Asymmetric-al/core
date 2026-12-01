import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { summarizeDeploymentImpact } from "../../../scripts/release/production.mjs";
import {
  createReleaseSandbox,
  removeReleaseSandboxes,
  REPO_ROOT,
} from "../helpers/release-sandbox";

const linux = process.platform !== "win32";
const DISCIPLINE = ["run", "verify:deployment-discipline"];
const firstRead = (commit: string) => [
  "run",
  "verify:release-required-checks",
  "--",
  "--commit",
  commit,
  "--write-verdict",
  expect.stringMatching(/core-release-proof-[^/]+\/first-reading\.json$/),
];
const lastRead = (commit: string) => [
  "run",
  "verify:release-required-checks",
  "--",
  "--commit",
  commit,
  "--same-as",
  expect.stringMatching(/core-release-proof-[^/]+\/first-reading\.json$/),
];
const PROFILE = ["run", "ci:preflight", "--", "--full"];
const pushes = (calls: string[][]) =>
  calls.filter((args) => args[0] === "push");

afterEach(removeReleaseSandboxes);

describe("production release: the command runs the one full local profile (AL-2671, fix round 2)", () => {
  it.skipIf(!linux)(
    "R1 and R2: the command runs the profile once before the push, the hook does not run it again for that push, and the hook reads the checks and the blockers last",
    () => {
      const box = createReleaseSandbox();
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      const calls = box.bunCalls();
      expect(calls).toEqual([
        DISCIPLINE,
        firstRead(box.head),
        PROFILE,
        lastRead(box.head),
      ]);
      expect(calls[1]![6]).toBe(calls[3]![6]);
      expect(result.output).toMatch(
        /\[pre-push\] the release command ran the full profile on [0-9a-f]{40} at .*: this push does not run it again/,
      );
      expect(result.output).toMatch(
        /release blockers \(at the push\): none open/,
      );
      expect(pushes(box.gitCalls())).toEqual([
        ["push", "origin", `${box.head}:refs/heads/production`],
      ]);
      expect(box.production()).toBe(box.head);
      expect(existsSync(path.dirname(calls[1]![6]!))).toBe(false);
    },
  );

  it.skipIf(!linux).each([
    [
      "no pre-push hook is installed, as with HUSKY=0 or another hooks path",
      {},
    ],
    ["HUSKY=0 is in the environment", { HUSKY: "0" }],
  ])("R1: still runs the profile once and releases when %s", (_label, more) => {
    const box = createReleaseSandbox({ hook: "none" });
    const result = box.release([], more);
    expect(result.status, result.output).toBe(0);
    expect(box.bunCalls()).toEqual([DISCIPLINE, firstRead(box.head), PROFILE]);
    expect(box.production()).toBe(box.head);
  });

  it.skipIf(!linux)(
    "R2: a hook that does not find the proof behaves as on develop: it runs the profile itself and reads nothing more",
    () => {
      const box = createReleaseSandbox({ hook: "proof-removed" });
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([
        DISCIPLINE,
        firstRead(box.head),
        PROFILE,
        PROFILE,
      ]);
      expect(result.output).not.toMatch(/release blockers \(at the push\)/);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "R1: a failing profile stops the release before the summary and the push",
    () => {
      const box = createReleaseSandbox({ failingScript: "ci:preflight" });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(box.bunCalls()).toEqual([
        DISCIPLINE,
        firstRead(box.head),
        PROFILE,
      ]);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "R1: refuses when the checkout moved while the profile ran: the profile did not test the commit, and neither commit reaches production",
    () => {
      const box = createReleaseSandbox({ moveHeadAt: "ci:preflight" });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /the checkout moved while the full profile ran/,
      );
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "R5: the reader refuses early, before the profile runs",
    () => {
      const box = createReleaseSandbox({
        failingScript: "verify:release-required-checks",
      });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, firstRead(box.head)]);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "R6: a dry run runs every gate, the profile among them, names the commit it would push, and makes no push of any kind",
    () => {
      const box = createReleaseSandbox();
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([
        DISCIPLINE,
        firstRead(box.head),
        PROFILE,
      ]);
      expect(result.output).toContain(
        `==> dry run: git push origin ${box.head}:refs/heads/production`,
      );
      expect(result.output).not.toContain("HEAD:production");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)("refuses a commit that production already has", () => {
    const box = createReleaseSandbox();
    expect(box.release().status).toBe(0);
    const again = box.release();
    expect(again.status, again.output).not.toBe(0);
    expect(again.output).toMatch(/production already is at/);
  });

  it("names the script the release command and the hook run", () => {
    const scripts = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
    ).scripts as Record<string, string>;
    expect(scripts["verify:release-required-checks"]).toBe(
      "node scripts/release/required-checks.mjs",
    );
  });
});

describe("production release: where the push goes (AL-2671, fix round 2, R6)", () => {
  it.skipIf(!linux)(
    "refuses before any gate when the remote is not Asymmetric-al/core on github.com, without printing its address",
    () => {
      const address =
        "https://user:credential@github.example.com/Asymmetric-al/core.git";
      const box = createReleaseSandbox({ address });
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /pushes to Asymmetric-al\/core on github\.com only/,
      );
      expect(result.output).not.toContain("credential");
      expect(box.bunCalls()).toEqual([]);
    },
  );

  it.skipIf(!linux)("accepts the HTTPS address that names port 443", () => {
    const box = createReleaseSandbox({
      address: "https://github.com:443/Asymmetric-al/core.git",
    });
    const result = box.release(["--dry-run"]);
    expect(result.status, result.output).toBe(0);
  });

  it.skipIf(!linux)(
    "accepts an SSH address when the SSH client says it connects to github.com",
    () => {
      const box = createReleaseSandbox({
        address: "git@github.com:Asymmetric-al/core.git",
        sshConnectsTo: "github.com",
      });
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).toBe(0);
    },
  );

  it.skipIf(!linux).each([
    ["the SSH client would connect to another host", "github.example.com"],
    ["no SSH client can be asked", ""],
  ])(
    "refuses an SSH address when %s, and says to use the HTTPS address",
    (_label, sshConnectsTo) => {
      const box = createReleaseSandbox({
        address: "git@github.com:Asymmetric-al/core.git",
        sshConnectsTo,
      });
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /Use https:\/\/github\.com\/Asymmetric-al\/core\.git for it/,
      );
      expect(box.bunCalls()).toEqual([]);
    },
  );
});

describe("production release summary", () => {
  it("summarizes app-only and shared deployment impact", () => {
    expect(
      summarizeDeploymentImpact(["apps/admin/app/(app)/page.tsx"]),
    ).toEqual([
      expect.objectContaining({ app: "admin", build: true }),
      expect.objectContaining({ app: "donor", build: false }),
      expect.objectContaining({ app: "missionary", build: false }),
    ]);

    expect(summarizeDeploymentImpact(["packages/env/src/schema.ts"])).toEqual([
      expect.objectContaining({ app: "admin", build: true }),
      expect.objectContaining({ app: "donor", build: true }),
      expect.objectContaining({ app: "missionary", build: true }),
    ]);
  });
});
