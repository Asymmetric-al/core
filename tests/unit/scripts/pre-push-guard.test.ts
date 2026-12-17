import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  EMERGENCY_BYPASS_ENV,
  RELEASE_PUSH_ENV,
  RELEASE_REASON_ENV,
  evaluatePrePushGuard,
  parsePrePushUpdates,
} from "../../../scripts/git/pre-push-guard.mjs";

const updatesSchema = z.array(
  z.strictObject({
    localRef: z.string(),
    localSha: z.string(),
    remoteRef: z.string(),
    remoteSha: z.string(),
  }),
);

function parseUpdates(input: string) {
  return updatesSchema.parse(parsePrePushUpdates(input));
}

describe("production pre-push guard", () => {
  it("blocks direct pushes to production outside the release command", () => {
    const updates = parseUpdates(
      "refs/heads/production abc123 refs/heads/production def456\n",
    );

    expect(evaluatePrePushGuard({ updates, env: {} })).toMatchObject({
      allowed: false,
      reason: "direct push to production is blocked",
    });
  });

  it("allows production pushes from the release command with a reason", () => {
    const updates = parseUpdates(
      "refs/heads/develop abc123 refs/heads/production def456\n",
    );

    expect(
      evaluatePrePushGuard({
        updates,
        env: {
          [RELEASE_PUSH_ENV]: "1",
          [RELEASE_REASON_ENV]: "release abc123 to production",
        },
      }),
    ).toMatchObject({
      allowed: true,
      reason: "production release command: release abc123 to production",
    });
  });

  it("allows non-production branch pushes", () => {
    const updates = parseUpdates(
      "refs/heads/feature/test abc123 refs/heads/feature/test def456\n",
    );

    expect(evaluatePrePushGuard({ updates, env: {} })).toMatchObject({
      allowed: true,
      reason: "no push targets production",
    });
  });

  it("requires a concrete emergency bypass reason", () => {
    const updates = parseUpdates(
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
