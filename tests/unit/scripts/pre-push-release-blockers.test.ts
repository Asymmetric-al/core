import { describe, expect, it, vi } from "vitest";

import { runPrePush } from "../../../scripts/git/pre-push.mjs";

const PRODUCTION_PUSH = `refs/heads/develop ${"a".repeat(40)} refs/heads/production ${"b".repeat(40)}\n`;
const FEATURE_PUSH = `refs/heads/feature/x ${"a".repeat(40)} refs/heads/feature/x ${"b".repeat(40)}\n`;
const RELEASE = {
  ASYM_RELEASE_PRODUCTION_PUSH: "1",
  ASYM_RELEASE_PRODUCTION_REASON: "release cccccccccccc to production",
};
const REFUSAL =
  "release:production refused: 1 open release-blocker issue(s) in Asymmetric-al/core";

function push(
  input: string,
  env: Record<string, string>,
  { profile = 0, blocked = false } = {},
) {
  const order: string[] = [];
  const runCommand = vi.fn(() => {
    order.push("profile");
    return { status: profile };
  });
  const checkReleaseBlockers = vi.fn((_options: { stage: string }) => {
    order.push("blockers");
    if (blocked) throw new Error(REFUSAL);
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const status = runPrePush({
      input,
      env,
      runCommand,
      checkReleaseBlockers,
    });
    return {
      status,
      order,
      checkReleaseBlockers,
      printed: errors.mock.calls.flat().join("\n"),
    };
  } finally {
    errors.mockRestore();
    logs.mockRestore();
  }
}

describe("the push hook reads release blockers again after the release's one full profile (AL-2671)", () => {
  it("reads them once, after the profile passed, for a push the release command makes", () => {
    const result = push(PRODUCTION_PUSH, RELEASE);
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["profile", "blockers"]);
    expect(result.checkReleaseBlockers).toHaveBeenCalledWith({
      stage: "after the push's full profile",
    });
  });

  it("refuses the push when a blocker was labelled while the profile ran, and prints which", () => {
    const result = push(PRODUCTION_PUSH, RELEASE, { blocked: true });
    expect(result.status).toBe(1);
    expect(result.order).toEqual(["profile", "blockers"]);
    expect(result.printed).toContain(`[pre-push] blocked: ${REFUSAL}`);
  });

  it("passes a failed profile's status back without reading blockers", () => {
    const result = push(PRODUCTION_PUSH, RELEASE, { profile: 3 });
    expect(result.status).toBe(3);
    expect(result.order).toEqual(["profile"]);
  });

  it("reads no blocker for a push that does not target production", () => {
    const result = push(FEATURE_PUSH, RELEASE);
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["profile"]);
  });

  it("leaves the emergency push independent of the GitHub API: it runs the full profile and reads no blocker", () => {
    const result = push(PRODUCTION_PUSH, {
      ASYM_PRODUCTION_PUSH_BYPASS_REASON: "restore previous production deploy",
    });
    expect(result.status).toBe(0);
    expect(result.order).toEqual(["profile"]);
  });
});
