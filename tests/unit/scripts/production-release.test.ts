import { readFileSync } from "node:fs";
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
  expect.any(String),
];
const lastRead = (commit: string) => [
  "run",
  "verify:release-required-checks",
  "--",
  "--commit",
  commit,
  "--same-as",
  expect.any(String),
];
const PROFILE = ["run", "ci:preflight", "--", "--full"];

afterEach(removeReleaseSandboxes);

describe("production release: one local full profile, at the push (AL-2671)", () => {
  it.skipIf(!linux)(
    "with an active hook: reads the checks, pushes the checked commit, and the hook runs the full profile exactly once and reads the checks again",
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
      expect(box.production()).toBe(box.head);
    },
  );

  it.skipIf(!linux)(
    "a dry run runs every gate and the hook's proof, names the commit it would push, and runs no profile",
    () => {
      const box = createReleaseSandbox();
      const result = box.release("--dry-run");
      expect(result.status, result.output).toBe(0);
      expect(box.bunCalls()).toEqual([DISCIPLINE, firstRead(box.head)]);
      expect(result.output).toContain(
        `==> dry run: git push origin ${box.head}:refs/heads/production`,
      );
      expect(result.output).not.toContain("HEAD:production");
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux).each([
    ["no pre-push hook is installed", "none"],
    ["the hook exits without running, as with HUSKY=0", "silent"],
  ] as const)(
    "refuses, and runs no profile and no push, when %s",
    (_label, hook) => {
      const box = createReleaseSandbox({ hook });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /the pre-push hook did not run for a push from this checkout/,
      );
      expect(box.bunCalls()).toEqual([DISCIPLINE, firstRead(box.head)]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "refuses before any gate when the remote does not push to Asymmetric-al/core on github.com, without printing its address",
    () => {
      const address =
        "https://user:credential@github.example.com/Asymmetric-al/core.git";
      const box = createReleaseSandbox({ pushUrl: address });
      const result = box.release("--dry-run");
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(
        /pushes only to Asymmetric-al\/core on github\.com/,
      );
      expect(result.output).not.toContain("credential");
      expect(box.bunCalls()).toEqual([]);
    },
  );

  it
    .skipIf(!linux)
    .each([
      "git@github.com:Asymmetric-al/core.git",
      "ssh://git@github.com/Asymmetric-al/core",
    ])("accepts the remote address %s", (pushUrl) => {
    const box = createReleaseSandbox({ pushUrl });
    const result = box.release("--dry-run");
    expect(result.status, result.output).toBe(0);
  });

  it.skipIf(!linux)(
    "refuses when the checkout moves after the checks were read: neither commit reaches production",
    () => {
      const box = createReleaseSandbox({
        moveHeadAt: "verify:release-required-checks",
      });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).toMatch(/the checkout moved/);
      expect(box.bunCalls()).toEqual([DISCIPLINE, firstRead(box.head)]);
      expect(box.production()).toBe(box.productionBefore);
    },
  );

  it.skipIf(!linux)(
    "stops before the summary and the push when the required checks are not green",
    () => {
      const box = createReleaseSandbox({
        failingScript: "verify:release-required-checks",
      });
      const result = box.release();
      expect(result.status, result.output).not.toBe(0);
      expect(result.output).not.toContain("# Production Release Summary");
      expect(result.output).not.toMatch(/==> pushing /u);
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
