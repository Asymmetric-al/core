import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { summarizeDeploymentImpact } from "../../../scripts/release/production.mjs";
import {
  createReleaseSandbox,
  removeReleaseSandboxes,
} from "../helpers/release-sandbox";
import type { DuringTheGate } from "../helpers/release-sandbox";

const linux = process.platform !== "win32";
const DISCIPLINE = ["run", "verify:deployment-discipline"];
const PROFILE = ["run", "ci:preflight", "--", "--full"];

const pushes = (calls: string[][]) =>
  calls.filter((args) => args.includes("push"));

const impactOf = (commit: string) => [
  "diff",
  "--name-only",
  "-z",
  `origin/production...${commit}`,
  "--",
];

afterEach(removeReleaseSandboxes);

describe("production release: the push is the commit the gates ran on (AL-2671, the last cut)", () => {
  it.skipIf(!linux)(
    "runs develop's gates in develop's order, computes the impact for the commit, pushes it by its name, and the hook runs the full profile again at the push",
    () => {
      const box = createReleaseSandbox();
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE, PROFILE]);
      expect(box.gitCalls()).toContainEqual(impactOf(box.head));
      expect(pushes(box.gitCalls())).toEqual([
        ["push", "origin", `${box.head}^{commit}:refs/heads/production`],
      ]);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "pushes the commit object: a local branch that carries the commit's full id as its name and points elsewhere does not stand in for it",
    () => {
      const box = createReleaseSandbox({ branchNamedAsTheCommit: true });
      expect(box.elsewhere).toMatch(/^[0-9a-f]{40}$/);
      expect(box.elsewhere).not.toBe(box.head);
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.gitCalls()).toContainEqual(impactOf(box.head));
      expect(box.production()).not.toBe(box.elsewhere);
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
      "HEAD is at another commit when the gates have ended",
      "commit",
      /\(HEAD is [0-9a-f]{40}, not [0-9a-f]{40}\)/,
    ],
    [
      "a tracked file differs from the commit when the gates have ended",
      "edit-tracked",
      /\(the index or a tracked file differs from it\)/,
    ],
  ])(
    "refuses at its end check and pushes nothing when %s",
    (_label, duringTheGate, message) => {
      const box = createReleaseSandbox({ duringTheGate });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /the checkout is no longer the commit the gates ran on/,
      );
      expect(result.output).toMatch(message);
      expect(result.output).toMatch(/Nothing was pushed\./);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
      expect(box.gitCalls()).toContainEqual(impactOf(box.head));
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "releases when the gates only left an untracked file behind",
    () => {
      const box = createReleaseSandbox({ duringTheGate: "leave-untracked" });
      const result = box.release();
      expect(result.status, result.output).toBe(0);
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "a dry run runs the command's gates, names the commit it would push, and makes no push of any kind",
    () => {
      const box = createReleaseSandbox();
      const result = box.release(["--dry-run"]);
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, PROFILE]);
      expect(result.output).toContain(
        `==> dry run: git push origin ${box.head}^{commit}:refs/heads/production`,
      );
      expect(result.output).not.toContain("HEAD:production");
      expect(pushes(box.gitCalls())).toEqual([]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );
});

describe("production release summary", () => {
  it("requests full preflight when releasing from develop", () => {
    expect(readFileSync("scripts/release/production.mjs", "utf-8")).toContain(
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
