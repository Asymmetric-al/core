import { describe, expect, it } from "vitest";

import {
  EMERGENCY_BYPASS_ENV,
  RELEASE_COMMIT_ENV,
  RELEASE_PUSH_ENV,
  RELEASE_REASON_ENV,
  evaluatePrePushGuard,
  parsePrePushUpdates,
} from "../../../scripts/git/pre-push-guard.mjs";

const CHECKED = "a".repeat(40);
const MOVED = "c".repeat(40);
const releasePush = (sha: string) =>
  parsePrePushUpdates(
    `refs/heads/develop ${sha} refs/heads/production ${"b".repeat(40)}\n`,
  );
const releaseEnv = (commit?: string) => ({
  [RELEASE_PUSH_ENV]: "1",
  [RELEASE_REASON_ENV]: "release aaaaaaaaaaaa to production",
  ...(commit === undefined ? {} : { [RELEASE_COMMIT_ENV]: commit }),
});

describe("production pre-push guard", () => {
  it("blocks direct pushes to production outside the release command", () => {
    const updates = parsePrePushUpdates(
      "refs/heads/production abc123 refs/heads/production def456\n",
    );

    expect(evaluatePrePushGuard({ updates, env: {} })).toMatchObject({
      allowed: false,
      reason: "direct push to production is blocked",
    });
  });

  it("allows the release command's push of the commit it checked", () => {
    expect(
      evaluatePrePushGuard({
        updates: releasePush(CHECKED),
        env: releaseEnv(CHECKED),
      }),
    ).toMatchObject({
      allowed: true,
      reason: "production release command: release aaaaaaaaaaaa to production",
    });
  });

  it("refuses a release push that sends another commit than the one the command checked", () => {
    const verdict = evaluatePrePushGuard({
      updates: releasePush(MOVED),
      env: releaseEnv(CHECKED),
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toContain(MOVED);
    expect(verdict.reason).toContain(CHECKED);
  });

  it.each([undefined, "", "HEAD", CHECKED.slice(0, 12)])(
    "refuses the release marker without the full commit the command checked (%j)",
    (commit) => {
      const verdict = evaluatePrePushGuard({
        updates: releasePush(CHECKED),
        env: releaseEnv(commit),
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain(RELEASE_COMMIT_ENV);
    },
  );

  it("refuses a release push that deletes production", () => {
    expect(
      evaluatePrePushGuard({
        updates: releasePush("0".repeat(40)),
        env: releaseEnv(CHECKED),
      }).allowed,
    ).toBe(false);
  });

  it("allows non-production branch pushes", () => {
    const updates = parsePrePushUpdates(
      "refs/heads/feature/test abc123 refs/heads/feature/test def456\n",
    );

    expect(evaluatePrePushGuard({ updates, env: {} })).toMatchObject({
      allowed: true,
      reason: "no push targets production",
    });
  });

  it("requires a concrete emergency bypass reason", () => {
    const updates = parsePrePushUpdates(
      "refs/heads/production abc123 refs/heads/production def456\n",
    );

    expect(
      evaluatePrePushGuard({
        updates,
        env: { [EMERGENCY_BYPASS_ENV]: "restore production deploy" },
      }),
    ).toMatchObject({
      allowed: true,
      reason: "emergency production push bypass: restore production deploy",
    });

    expect(
      evaluatePrePushGuard({
        updates,
        env: { [EMERGENCY_BYPASS_ENV]: " " },
      }),
    ).toMatchObject({ allowed: false });
  });
});
