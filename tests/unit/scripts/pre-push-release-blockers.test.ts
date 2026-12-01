import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runPrePush } from "../../../scripts/git/pre-push.mjs";

const COMMIT = "a".repeat(40);
const OTHER = "c".repeat(40);
const PRODUCTION_PUSH = `refs/heads/develop ${COMMIT} refs/heads/production ${"b".repeat(40)}\n`;
const FEATURE_PUSH = `refs/heads/feature/x ${COMMIT} refs/heads/feature/x ${"b".repeat(40)}\n`;
const VERDICT = "/tmp/release-verdict/checks.json";
const RELEASE = {
  ASYM_RELEASE_PRODUCTION_PUSH: "1",
  ASYM_RELEASE_PRODUCTION_REASON: "release aaaaaaaaaaaa to production",
  ASYM_RELEASE_PRODUCTION_COMMIT: COMMIT,
  ASYM_RELEASE_PRODUCTION_VERDICT: VERDICT,
};
const REFUSAL =
  "release:production refused: 1 open release-blocker issue(s) in Asymmetric-al/core";
const PROFILE = ["run", "ci:preflight", "--", "--full"];
const LAST_READ = [
  "run",
  "verify:release-required-checks",
  "--",
  "--commit",
  COMMIT,
  "--same-as",
  VERDICT,
];

type Options = {
  profile?: number;
  lastRead?: number;
  blocked?: boolean;
  checkouts?: Array<{ head: string; dirty: boolean }>;
};

function push(
  input: string,
  env: Record<string, string>,
  {
    profile = 0,
    lastRead = 0,
    blocked = false,
    checkouts = [{ head: COMMIT, dirty: false }],
  }: Options = {},
) {
  const order: string[] = [];
  const commands: string[][] = [];
  const probes: Array<[string, string]> = [];
  const runCommand = vi.fn((_command: string, args: string[]) => {
    commands.push(args);
    const isProfile = args[1] === "ci:preflight";
    order.push(isProfile ? "profile" : "checks");
    return { status: isProfile ? profile : lastRead };
  });
  const checkReleaseBlockers = vi.fn((_options: { stage: string }) => {
    order.push("blockers");
    if (blocked) throw new Error(REFUSAL);
  });
  let reads = 0;
  const readCheckout = vi.fn(() => {
    order.push("checkout");
    const answer = checkouts[Math.min(reads, checkouts.length - 1)]!;
    reads += 1;
    return answer;
  });
  const writeProbe = vi.fn((file: string, text: string) => {
    probes.push([file, text]);
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const status = runPrePush({
      input,
      env,
      runCommand,
      checkReleaseBlockers,
      readCheckout,
      writeProbe,
    });
    return {
      status,
      order,
      commands,
      probes,
      checkReleaseBlockers,
      printed: errors.mock.calls.flat().join("\n"),
    };
  } finally {
    errors.mockRestore();
    logs.mockRestore();
  }
}

describe("the push hook's release push: one profile on the checked commit, then the whole verdict again (AL-2671)", () => {
  it("checks the checkout, runs the full profile once, checks the checkout again, then reads the required checks, the pull request and the blockers", () => {
    const result = push(PRODUCTION_PUSH, RELEASE);
    expect(result.status).toBe(0);
    expect(result.order).toEqual([
      "checkout",
      "profile",
      "checkout",
      "checks",
      "blockers",
    ]);
    expect(result.commands).toEqual([PROFILE, LAST_READ]);
    expect(result.checkReleaseBlockers).toHaveBeenCalledWith({
      stage: "after the push's full profile",
    });
  });

  it("refuses when the required checks or the pull request changed while the profile ran", () => {
    const result = push(PRODUCTION_PUSH, RELEASE, { lastRead: 1 });
    expect(result.status).toBe(1);
    expect(result.order).toEqual(["checkout", "profile", "checkout", "checks"]);
    expect(result.printed).toMatch(/\[pre-push\] blocked: .*required checks/);
  });

  it("refuses when a blocker was labelled while the profile ran, and prints which", () => {
    const result = push(PRODUCTION_PUSH, RELEASE, { blocked: true });
    expect(result.status).toBe(1);
    expect(result.printed).toContain(`[pre-push] blocked: ${REFUSAL}`);
  });

  it("passes a failed profile's status back without any further read", () => {
    const result = push(PRODUCTION_PUSH, RELEASE, { profile: 3 });
    expect(result.status).toBe(3);
    expect(result.order).toEqual(["checkout", "profile"]);
  });

  it.each<[string, Array<{ head: string; dirty: boolean }>, string[]]>([
    [
      "the checkout is at another commit before the profile",
      [{ head: OTHER, dirty: false }],
      ["checkout"],
    ],
    [
      "the checkout has uncommitted changes before the profile",
      [{ head: COMMIT, dirty: true }],
      ["checkout"],
    ],
    [
      "the checkout moved while the profile ran",
      [
        { head: COMMIT, dirty: false },
        { head: OTHER, dirty: false },
      ],
      ["checkout", "profile", "checkout"],
    ],
  ])("refuses when %s", (_label, checkouts, order) => {
    const result = push(PRODUCTION_PUSH, RELEASE, { checkouts });
    expect(result.status).toBe(1);
    expect(result.order).toEqual(order);
    expect(result.printed).toMatch(
      /would test other files than the push sends/,
    );
  });

  it("refuses a release push that names no first reading of the checks", () => {
    const { ASYM_RELEASE_PRODUCTION_VERDICT: _dropped, ...env } = RELEASE;
    const result = push(PRODUCTION_PUSH, env);
    expect(result.status).toBe(1);
    expect(result.order).toEqual([]);
    expect(result.printed).toMatch(/ASYM_RELEASE_PRODUCTION_VERDICT/);
  });

  it("answers the release command's probe and refuses the push, running nothing", () => {
    const result = push(PRODUCTION_PUSH, {
      ...RELEASE,
      ASYM_RELEASE_PRODUCTION_PROBE: "/tmp/release-probe/answer.json",
    });
    expect(result.status).toBe(1);
    expect(result.order).toEqual([]);
    expect(result.probes).toEqual([
      ["/tmp/release-probe/answer.json", JSON.stringify({ commit: COMMIT })],
    ]);
  });

  it("refuses a probe on a push that is not the release command's push to production, and answers nothing", () => {
    const result = push(FEATURE_PUSH, {
      ASYM_RELEASE_PRODUCTION_PROBE: "/tmp/release-probe/answer.json",
    });
    expect(result.status).toBe(1);
    expect(result.order).toEqual([]);
    expect(result.probes).toEqual([]);
  });

  it("reads nothing more for a push that does not target production", () => {
    const result = push(FEATURE_PUSH, RELEASE);
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["profile"]);
  });

  it("leaves the emergency push independent of the GitHub API: the full profile, and no read", () => {
    const result = push(PRODUCTION_PUSH, {
      ASYM_PRODUCTION_PUSH_BYPASS_REASON: "restore previous production deploy",
    });
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["profile"]);
    expect(result.commands).toEqual([PROFILE]);
  });
});

describe("the push hook's own blocker read fails closed", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });

  it("refuses the release push when gh cannot be run, with the reader it uses by default", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "pre-push-no-gh-"));
    dirs.push(empty);
    vi.stubEnv("PATH", empty);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const status = runPrePush({
        input: PRODUCTION_PUSH,
        env: RELEASE,
        runCommand: () => ({ status: 0 }),
        readCheckout: () => ({ head: COMMIT, dirty: false }),
      });
      expect(status).toBe(1);
      expect(errors.mock.calls.flat().join("\n")).toMatch(
        /could not verify release blockers/,
      );
    } finally {
      errors.mockRestore();
      logs.mockRestore();
    }
  });
});
