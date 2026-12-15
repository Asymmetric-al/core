import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as contributionOperations from "../../../../packages/api/src/admin/contribution-operations";

const RETIRED_BACKEND_FILES = [
  "packages/api/src/admin/contribution-operations/approval-notifications.ts",
  "packages/api/src/admin/contribution-operations/approval-notification-email.ts",
  "packages/api/src/admin/contribution-operations/notifications/policy.ts",
  "packages/api/src/admin/contribution-operations/notifications/send.ts",
  "packages/api/src/admin/contribution-operations/notifications/store.ts",
  "packages/api/src/admin/contribution-operations/notifications/templates.ts",
] as const;

const RETIRED_PANEL_FILE =
  "apps/admin/app/(app)/contributions/correction-approval-panel.tsx";

const POSTED_PANEL_FILE =
  "apps/admin/app/(app)/contributions/posted-gift-approval-panel.tsx";

const BARREL_FILE = "packages/api/src/admin/contribution-operations/index.ts";

const RETIRED_RUNTIME_EXPORTS = [
  "ensureCorrectionApprovalWorkflow",
  "evaluatePendingApprovalSla",
  "planApprovalNotifications",
  "processCorrectionApprovalSla",
  "recordCorrectionApprovalOutcome",
  "resolveApprovalNotificationSettings",
  "resolveApproverNotificationPreference",
  "getContributionNotificationPolicy",
  "isContributionNotificationSuppressionReasonRequired",
  "sendContributionCorrectionNotification",
  "logContributionNotificationEvent",
  "sendContributionCorrectionNotificationFromSupabase",
  "isContributionCorrectionTemplateFamily",
  "isContributionCorrectionTemplateVariantForFamily",
  "resolveContributionCorrectionTemplateVariant",
  "validateContributionCorrectionTemplate",
] as const;

const RETIRED_TYPE_EXPORTS = [
  "ApprovalNotificationSettings",
  "ApprovalNotificationSettingsRow",
  "ApproverNotificationPreference",
  "PendingApprovalSlaState",
  "PlannedApprovalNotification",
  "ContributionNotificationDecision",
  "ContributionNotificationMode",
  "ContributionCorrectionNotificationEvent",
  "ContributionCorrectionNotificationInput",
  "ContributionCorrectionNotificationLogResult",
  "ContributionCorrectionNotificationSettings",
  "ContributionCorrectionNotificationTaskInput",
  "ContributionCorrectionNotificationTemplate",
  "ContributionCorrectionTemplateVariantRef",
] as const;

describe("AL-2681: legacy correction notifications, approval email, and legacy approval panel are deleted", () => {
  it("removes all six legacy correction notification and approval email modules", () => {
    const remaining = RETIRED_BACKEND_FILES.filter((file) => existsSync(file));
    expect(remaining).toEqual([]);
  });

  it("removes the legacy correction approval panel while preserving the posted gift approval panel", () => {
    expect(existsSync(RETIRED_PANEL_FILE)).toBe(false);
    expect(existsSync(POSTED_PANEL_FILE)).toBe(true);
  });

  it("exports none of the retired notification or approval-notification symbols from contribution-operations/index.ts", () => {
    const leakedRuntime = RETIRED_RUNTIME_EXPORTS.filter((name) =>
      Object.hasOwn(contributionOperations, name),
    );

    expect(leakedRuntime).toEqual([]);

    const barrelSource = readFileSync(BARREL_FILE, "utf-8");

    expect(barrelSource).not.toContain("./approval-notifications");
    expect(barrelSource).not.toContain("./notifications/");

    const leakedNames = [
      ...RETIRED_RUNTIME_EXPORTS,
      ...RETIRED_TYPE_EXPORTS,
    ].filter((name) => new RegExp(`\\b${name}\\b`).test(barrelSource));

    expect(leakedNames).toEqual([]);
  });

  it("leaves no automation label naming the deleted correction notification sender anywhere in the API source", () => {
    const search = spawnSync(
      "git",
      [
        "grep",
        "-l",
        "-z",
        "-w",
        "-F",
        "-e",
        "sendContributionCorrectionNotification",
        "--",
        "packages/api/src/*.ts",
        "packages/api/src/*.tsx",
      ],
      { encoding: "utf-8" },
    );

    expect(search.status, search.stderr).toBe(1);
    expect(search.stdout.split("\0").filter(Boolean)).toEqual([]);
  });
});
