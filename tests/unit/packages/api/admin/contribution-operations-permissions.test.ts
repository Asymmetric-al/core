import { describe, expect, it } from "vitest";

import {
  assertContributionActionPermission,
  assertContributionPermission,
  hasContributionPermission,
  resolveContributionCapabilities,
} from "../../../../../packages/api/src/admin/contribution-operations/permissions";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { ContributionActionType } from "../../../../../packages/api/src/admin/contribution-operations/types";

const APPROVAL_REQUEST_ACTION_TYPES = [
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "allocation_correction",
  "receipt_correction",
  "statement_correction",
  "payment_state_correction",
] satisfies ContributionActionType[];

function authContext(
  overrides: Partial<AuthenticatedContext>,
): AuthenticatedContext {
  return {
    userId: "user_1",
    email: "finance@example.com",
    tenantId: "tenant_1",
    role: "staff",
    memberships: [],
    profileId: "profile_1",
    isAuthenticated: true,
    ...overrides,
  };
}

/**
 * AL-2675 (WP2a sweep): contribution operations' own role-keyed table is
 * retired; these capabilities come from the registry, by the one membership
 * the request acts under. An administrator is a staff row with the flag.
 */
const ADMIN: Partial<AuthenticatedContext> = {
  role: "admin",
  memberships: [
    {
      tenantId: "tenant_1",
      role: "staff",
      staffRole: "development",
      isActive: true,
      isTenantAdmin: true,
    },
  ],
};

describe("contribution operations permissions", () => {
  it("refuses contribution management without a membership with HTTP 403", () => {
    expect(() =>
      assertContributionPermission(
        authContext({}),
        "finance:manage_contributions",
      ),
    ).toThrow(expect.objectContaining({ status: 403 }));
  });

  it("allows finance staff to perform direct correction actions", () => {
    const auth = authContext({
      memberships: [
        {
          tenantId: "tenant_1",
          role: "staff",
          staffRole: "finance",
          isActive: true,
        },
      ],
    });

    expect(
      hasContributionPermission(auth, "finance:manage_contributions"),
    ).toBe(true);
    expect(() =>
      assertContributionPermission(auth, "finance:manage_contributions"),
    ).not.toThrow();
    expect(() =>
      assertContributionActionPermission(auth, "amount_correction"),
    ).not.toThrow();
  });

  it("allows admins to perform high-risk contribution actions", () => {
    const auth = authContext(ADMIN);

    expect(() =>
      assertContributionActionPermission(auth, "donor_relink"),
    ).not.toThrow();
  });

  it("blocks non-finance staff from high-risk contribution actions", () => {
    const auth = authContext({
      memberships: [
        {
          tenantId: "tenant_1",
          role: "staff",
          staffRole: "development",
          isActive: true,
        },
      ],
    });

    expect(
      hasContributionPermission(auth, "finance:manage_contributions"),
    ).toBe(false);
    expect(() => assertContributionActionPermission(auth, "refund")).toThrow(
      "contributions.run_refunds",
    );
  });

  it("requires granular capability for low-risk contribution actions", () => {
    const nonMember = authContext({ role: "staff" });

    const financeStaff = authContext({
      memberships: [
        {
          tenantId: "tenant_1",
          role: "staff",
          staffRole: "finance",
          isActive: true,
        },
      ],
    });

    expect(() =>
      assertContributionActionPermission(nonMember, "resend_receipt"),
    ).toThrow("contributions.manage_receipts");

    expect(() =>
      assertContributionActionPermission(financeStaff, "resend_receipt"),
    ).not.toThrow();
  });

  it("allows donor-care staff to request approval-gated actions only in request mode", () => {
    const donorCare = authContext({
      memberships: [
        {
          tenantId: "tenant_1",
          role: "staff",
          staffRole: "development",
          isActive: true,
        },
      ],
    });

    for (const actionType of APPROVAL_REQUEST_ACTION_TYPES) {
      expect(() =>
        assertContributionActionPermission(donorCare, actionType),
      ).toThrow(expect.objectContaining({ status: 403 }));
      expect(() =>
        assertContributionActionPermission(donorCare, actionType, {
          mode: "request",
        }),
      ).not.toThrow();
    }

    expect(() =>
      assertContributionActionPermission(donorCare, "donor_relink"),
    ).toThrow("contributions.apply_corrections");
    expect(() =>
      assertContributionActionPermission(donorCare, "donor_relink", {
        mode: "request",
      }),
    ).toThrow("contributions.apply_corrections");

    expect(() =>
      assertContributionActionPermission(donorCare, "resend_receipt"),
    ).toThrow("contributions.manage_receipts");
    expect(() =>
      assertContributionActionPermission(donorCare, "resend_receipt", {
        mode: "request",
      }),
    ).toThrow("contributions.manage_receipts");
  });

  it.each([["refund", "contributions.run_refunds"]] as const)(
    "requires the granular capability for approval-gated %s",
    (actionType, requiredCapability) => {
      const donorCare = authContext({
        memberships: [
          {
            tenantId: "tenant_1",
            role: "staff",
            staffRole: "development",
            isActive: true,
          },
        ],
      });

      const admin = authContext(ADMIN);

      expect(() =>
        assertContributionActionPermission(donorCare, actionType, {
          mode: "request",
        }),
      ).toThrow(requiredCapability);
      expect(() =>
        assertContributionActionPermission(admin, actionType, {
          mode: "request",
        }),
      ).not.toThrow();
    },
  );

  it("checks apply_corrections, held by the same finance staff and tenant administrators, before retiring a stored CRM batch, and the original capability before retiring a stored Stripe batch", () => {
    const staffWith = (staffRole: "finance" | "development") =>
      authContext({
        memberships: [
          { tenantId: "tenant_1", role: "staff", staffRole, isActive: true },
        ],
      });

    const financeStaff = staffWith("finance");
    const donorCare = staffWith("development");
    const admin = authContext(ADMIN);

    for (const operation of ["crm_repost", "retry_staged_gift"] as const) {
      expect(() =>
        assertContributionActionPermission(financeStaff, operation),
      ).not.toThrow();
      expect(() =>
        assertContributionActionPermission(donorCare, operation),
      ).toThrow("Forbidden: requires contributions.apply_corrections");
      expect(() =>
        assertContributionActionPermission(admin, operation),
      ).not.toThrow();
    }

    expect(() =>
      assertContributionActionPermission(financeStaff, "stripe_replay"),
    ).toThrow("Forbidden: requires contributions.use_provider_actions");
    expect(() =>
      assertContributionActionPermission(admin, "stripe_replay"),
    ).not.toThrow();
  });

  it("still blocks correction request actions without tenant staff membership", () => {
    const nonMember = authContext({ role: "staff" });

    expect(() =>
      assertContributionActionPermission(nonMember, "amount_correction", {
        mode: "request",
      }),
    ).toThrow(
      "contributions.apply_corrections or contributions.request_corrections",
    );
  });

  it("resolves granular capabilities backing staff-friendly roles", () => {
    const donorCare = resolveContributionCapabilities(
      authContext({
        role: "staff",
        memberships: [
          {
            tenantId: "tenant_1",
            role: "staff",
            staffRole: "development",
            isActive: true,
          },
        ],
      }),
    );

    expect(donorCare).toContain("contributions.view_detail");
    expect(donorCare).toContain("contributions.request_corrections");
    expect(donorCare).not.toContain("contributions.apply_corrections");
    expect(donorCare).not.toContain("contributions.approve_corrections");

    const financeStaff = resolveContributionCapabilities(
      authContext({
        memberships: [
          {
            tenantId: "tenant_1",
            role: "staff",
            staffRole: "finance",
            isActive: true,
          },
        ],
      }),
    );

    expect(financeStaff).toContain("contributions.apply_corrections");
    expect(financeStaff).toContain("contributions.manage_receipts");
    expect(financeStaff).toContain("contributions.approve_corrections");
    expect(financeStaff).toContain("contributions.run_refunds");
    expect(financeStaff).not.toContain("contributions.use_provider_actions");
    expect(financeStaff).not.toContain("contributions.retry_crm_post");

    // AL-2675: the tenant administrator holds the contribution-settings set
    // the retired platform_admin grant held (plan 5.1).
    const admin = resolveContributionCapabilities(authContext(ADMIN));
    expect(admin).toContain("contributions.approve_corrections");
    expect(admin).toContain("contributions.run_refunds");
    expect(admin).toContain("contributions.manage_settings");
    expect(admin).toContain("crm.gift_history.manage_view_defaults");
    expect(admin).not.toContain("contributions.retry_crm_post");

    // A role name grants nothing without a membership behind it.
    const superAdmin = resolveContributionCapabilities(
      authContext({ role: "super_admin", memberships: [] }),
    );

    expect(superAdmin).toEqual([]);
  });

  it("does not grant contribution capabilities without tenant membership", () => {
    const capabilities = resolveContributionCapabilities(
      authContext({ role: "staff", memberships: [] }),
    );

    expect(capabilities).toEqual([]);
  });

  it("does not grant contribution capabilities to non-staff memberships", () => {
    const donorCapabilities = resolveContributionCapabilities(
      authContext({
        role: "donor",
        memberships: [
          {
            tenantId: "tenant_1",
            role: "donor",
            staffRole: null,
            isActive: true,
          },
        ],
      }),
    );

    const missionaryCapabilities = resolveContributionCapabilities(
      authContext({
        role: "missionary",
        memberships: [
          {
            tenantId: "tenant_1",
            role: "missionary",
            staffRole: null,
            isActive: true,
          },
        ],
      }),
    );

    expect(donorCapabilities).toEqual([]);
    expect(missionaryCapabilities).toEqual([]);
  });
});
