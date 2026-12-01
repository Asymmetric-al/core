import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { summarizeDeploymentImpact } from "../../../scripts/release/production.mjs";
import {
  createReleaseSandbox,
  removeReleaseSandboxes,
  type DuringTheGate,
} from "../helpers/release-sandbox";

const linux = process.platform !== "win32";
const DISCIPLINE = ["run", "verify:deployment-discipline"];
const PROFILE = ["run", "ci:preflight", "--", "--full"];
const SKIPPED =
  /\[pre-push\] the release command ran the full profile on [0-9a-f]{40} at .*: this push does not run it again/g;
const pushes = (calls: string[][]) =>
  calls.filter((args) => args.includes("push"));

afterEach(removeReleaseSandboxes);

describe("production release: develop's gates, one full profile, and a proof for the hook (AL-2671, fix round 3)", () => {
  it.skipIf(!linux)(
    "runs develop's two gates in develop's order, pushes the commit by its name, and the hook does not run the profile again but reads the blockers once more",
    () => {
      const box = createReleaseSandbox();
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
      expect(result.output.match(SKIPPED)).toHaveLength(1);
      expect(result.output).toMatch(
        /release blockers \(at the push\): none open/,
      );
      expect(pushes(box.gitCalls())).toEqual([
        ["push", "origin", `${box.head}:refs/heads/production`],
      ]);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux).each([
    ["no pre-push hook is installed", {}],
    ["HUSKY=0 is in the environment", { HUSKY: "0" }],
  ])("still runs the profile once and releases when %s", (_label, more) => {
    const box = createReleaseSandbox({ hook: "none" });
    const result = box.release([], more);
    expect(result.status, result.output).toBe(0);
    expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
    expect(box.production()).toBe(box.head);
  });

  it.skipIf(!linux)(
    "a hook that does not find the proof behaves as on develop: it runs the profile itself and reads nothing more",
    () => {
      const box = createReleaseSandbox({ hook: "proof-removed" });
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE, PROFILE]);
      expect(result.output).not.toMatch(/release blockers \(at the push\)/);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "R3: the proof is for one remote: a mirror push that runs the same hook with the same environment and commit runs its own profile, and only the command's own push skips",
    () => {
      const box = createReleaseSandbox({ hook: "mirror-first" });
      expect(box.mirrored()).toBe(box.productionBefore);
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE, PROFILE]);
      expect(result.output.match(SKIPPED)).toHaveLength(1);
      expect(
        result.output.match(/release blockers \(at the push\): none open/g),
      ).toHaveLength(1);
      expect(box.mirrored()).toBe(box.head);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "a failing profile stops the release before the summary and the push",
    () => {
      const box = createReleaseSandbox({ failingScript: "ci:preflight" });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux).each<[string, DuringTheGate, RegExp]>([
    [
      "HEAD went to another commit and came back while the gate ran",
      "away-and-back",
      /HEAD moved while it ran, even if it is back \(checkout: moving from develop to \S+; checkout: moving from [0-9a-f]{40} to develop\)/,
    ],
    [
      "HEAD is at another commit when the gate ends",
      "commit",
      /HEAD moved while it ran, even if it is back \(commit: moved\)/,
    ],
    [
      "a tracked file differs from the commit when the gate ends",
      "edit-tracked",
      /at its end the index or tracked files differ from the commit/,
    ],
  ])(
    "R4: refuses, writes no proof and pushes nothing when %s",
    (_label, duringTheGate, message) => {
      const box = createReleaseSandbox({ duringTheGate });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /the gate did not run on the commit to release throughout/,
      );
      expect(result.output).toMatch(message);
      expect(result.output).toMatch(/Nothing was pushed\./);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "R4: releases when the gate only left an untracked file behind",
    () => {
      const box = createReleaseSandbox({ duringTheGate: "leave-untracked" });
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(result.output.match(SKIPPED)).toHaveLength(1);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "a dry run runs develop's gates, names the commit it would push, and makes no push of any kind",
    () => {
      const box = createReleaseSandbox();
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
      expect(result.output).toContain(
        `==> dry run: git push origin ${box.head}:refs/heads/production`,
      );
      expect(result.output).not.toContain("HEAD:production");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );
});

describe("production release summary", () => {
  it("requests full preflight when releasing from develop", () => {
    expect(readFileSync("scripts/release/production.mjs", "utf8")).toContain(
      '"ci:preflight",\n    "--",\n    "--full"',
    );
  });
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
