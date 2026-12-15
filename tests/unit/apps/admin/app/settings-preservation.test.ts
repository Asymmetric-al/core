import { describe, expect, it } from "vitest";

import {
  LAUNCH_PERMISSIONS,
  platformOperatorOption,
} from "../../../../../apps/admin/app/(app)/settings/eve/platform-owner-field";
import {
  FundsRequestError,
  UNAVAILABLE_TEXT as FUNDS_UNAVAILABLE_TEXT,
  errorText as fundsErrorText,
  isNoAccessError as isFundsNoAccessError,
} from "../../../../../apps/admin/app/(app)/settings/funds/funds-api";
import {
  connectResendSchema,
  testResendEmailSchema,
  toResendConnectPayload,
} from "../../../../../apps/admin/app/(app)/settings/integrations/resend/resend-form-schema";
import { DomainOnboardingError } from "../../../../../apps/admin/app/(app)/settings/sites/domain-onboarding-api";
import {
  SiteSettingsError,
  UNAVAILABLE_TEXT as SITES_UNAVAILABLE_TEXT,
  errorText as siteErrorText,
  isInvalidNameError,
  isNoAccessError as isSiteNoAccessError,
  stripNameEdges,
} from "../../../../../apps/admin/app/(app)/settings/sites/site-settings-api";
import {
  STAFF_ROLE_LABELS,
  readRouteRefusal,
  routeErrorText,
  staffRoleLabel,
  staffSubroleLabel,
} from "../../../../../apps/admin/app/(app)/settings/teams/staff-directory";

describe("settings lint repair preservation", () => {
  it("preserves funds, site settings, and domain onboarding error classes and predicates", () => {
    const fundsForbidden = new FundsRequestError(403, "Forbidden");
    const fundsServer = new FundsRequestError(500, "Failed");

    expect(fundsForbidden.status).toBe(403);
    expect(isFundsNoAccessError(fundsForbidden)).toBe(true);
    expect(isFundsNoAccessError(fundsServer)).toBe(false);
    expect(isFundsNoAccessError(new Error("other"))).toBe(false);
    expect(fundsErrorText(fundsForbidden)).toBe("Forbidden");
    expect(fundsErrorText(new Error("other"))).toBe(FUNDS_UNAVAILABLE_TEXT);

    const siteInvalid = new SiteSettingsError(400, "INVALID_NAME", "Bad name");
    const siteForbidden = new SiteSettingsError(403, null, "No access");

    expect(siteInvalid.status).toBe(400);
    expect(siteInvalid.code).toBe("INVALID_NAME");
    expect(isInvalidNameError(siteInvalid)).toBe(true);
    expect(isInvalidNameError(siteForbidden)).toBe(false);
    expect(isSiteNoAccessError(siteForbidden)).toBe(true);
    expect(siteErrorText(siteInvalid)).toBe("Bad name");
    expect(siteErrorText("raw")).toBe(SITES_UNAVAILABLE_TEXT);
    expect(stripNameEdges("  \u200BGrace Ministry\u200B  ")).toBe(
      "Grace Ministry",
    );

    const domainError = new DomainOnboardingError(
      409,
      "HOSTING_VERIFICATION",
      "Verify host",
      {
        label: "Verify with the hosting provider",
        recordName: "_vercel",
        recordValue: "vc-domain-verify=example",
      },
    );

    expect(domainError.status).toBe(409);
    expect(domainError.code).toBe("HOSTING_VERIFICATION");
    expect(domainError.hostingProviderVerification?.recordName).toBe("_vercel");
  });

  it("preserves resend email schema validation after z.email migration", () => {
    const validConnect = connectResendSchema.parse({
      apiKey: "re_123456789",
      fromEmail: "  hello@example.org  ",
      fromName: "  Grace Missions ",
      replyToEmail: "   ",
    });

    expect(toResendConnectPayload(validConnect)).toEqual({
      apiKey: "re_123456789",
      defaultFromEmail: "hello@example.org",
      defaultFromName: "Grace Missions",
      replyToEmail: undefined,
    });

    const emptyEmail = testResendEmailSchema.safeParse({ testEmail: "   " });

    expect(emptyEmail.success).toBe(false);
    expect(
      emptyEmail.success ? undefined : emptyEmail.error.issues[0]?.message,
    ).toBe("Email is required");

    const badEmail = testResendEmailSchema.safeParse({
      testEmail: "not-an-email",
    });

    expect(badEmail.success).toBe(false);
    expect(
      badEmail.success ? undefined : badEmail.error.issues[0]?.message,
    ).toBe("Enter a valid email address");
  });

  it("preserves staff directory labels, refusal parsing, and Eve launch permissions", () => {
    expect(STAFF_ROLE_LABELS.staff).toBe("Staff");
    expect(staffSubroleLabel("development")).toBe("Fundraising");
    expect(staffSubroleLabel("custom_team")).toBe("custom_team");
    expect(staffSubroleLabel(null)).toBe("Staff");

    expect(
      staffRoleLabel({ id: "1", role: "staff", staff_role: "finance" }),
    ).toBe("Finance");
    expect(staffRoleLabel({ id: "2", role: "staff", staff_role: null })).toBe(
      "Staff",
    );
    expect(
      staffRoleLabel({
        id: "3",
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: true,
      }),
    ).toBe("Administrator");
    expect(staffRoleLabel({ id: "4", role: "unknown_role" })).toBe(
      "unknown_role",
    );

    expect(readRouteRefusal({ error: "Denied", code: "FORBIDDEN" })).toEqual({
      error: "Denied",
      code: "FORBIDDEN",
    });
    expect(routeErrorText({ error: "  " })).toBeNull();
    expect(routeErrorText(null)).toBeNull();

    expect(LAUNCH_PERMISSIONS).toEqual(["release.review", "release.activate"]);
    expect(
      platformOperatorOption({
        id: "op-1",
        displayName: "Alex Rivera",
        email: "alex@example.org",
      }),
    ).toEqual({ value: "op-1", label: "Alex Rivera (alex@example.org)" });
  });
});
