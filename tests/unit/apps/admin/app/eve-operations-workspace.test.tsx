// @vitest-environment jsdom

import { createDefaultEveModelPolicy } from "@asym/api/eve/model-policy";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EveModelPolicyReadiness } from "../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel";
import { canAccessEveOperationsWorkspace } from "../../../../../apps/admin/app/(app)/settings/eve/workspace-access";
import {
  EveCapabilityConnectionsPanel,
  EveWorkspaceIndex,
} from "../../../../../apps/admin/app/(app)/settings/eve/workspace-shell";

import type { EveModelPolicyAdminView } from "@asym/api/eve/model-policy/types";
import type { AuthContext } from "@asym/auth/context";

const adminMembership = {
  tenantId: "00000000-0000-4000-8000-000000000002",
  role: "staff",
  staffRole: "development",
  isActive: true,
  isTenantAdmin: true,
} satisfies AuthContext["memberships"][number];

const baseAuth = {
  email: "operator@example.test",
  isAuthenticated: true,
  // AL-2675: an administrator is a staff membership with the flag.
  memberships: [adminMembership],
  profileId: "00000000-0000-4000-8000-000000000001",
  role: "admin",
  tenantId: "00000000-0000-4000-8000-000000000002",
  userId: "verified-operator",
} satisfies AuthContext;

afterEach(cleanup);

describe("Eve operations workspace", () => {
  it("admits only a tenant administrator with a verified platform operator session (ADR-0241)", () => {
    expect(canAccessEveOperationsWorkspace(baseAuth, true)).toBe(true);
    expect(canAccessEveOperationsWorkspace(baseAuth, false)).toBe(false);
    // A profile role no longer admits anyone (AL-2675): only the flag does.
    expect(
      canAccessEveOperationsWorkspace(
        {
          ...baseAuth,
          memberships: [],
          role: "super_admin",
        },
        true,
      ),
    ).toBe(false);
    expect(
      canAccessEveOperationsWorkspace(
        {
          ...baseAuth,
          memberships: [{ ...adminMembership, isTenantAdmin: false }],
          role: "staff",
        },
        true,
      ),
    ).toBe(false);
    expect(
      canAccessEveOperationsWorkspace(
        {
          ...baseAuth,
          memberships: [
            {
              tenantId: baseAuth.tenantId,
              role: "donor",
              staffRole: null,
              isActive: true,
            },
          ],
          role: "donor",
        },
        true,
      ),
    ).toBe(false);
    expect(
      canAccessEveOperationsWorkspace(
        {
          ...baseAuth,
          isAuthenticated: false,
        },
        true,
      ),
    ).toBe(false);
  });

  it("puts every required operations panel ahead of chat", () => {
    const view = render(<EveWorkspaceIndex />);

    const navigation = view.getByRole("navigation", {
      name: "Eve operations panels",
    });

    for (const name of [
      "Launch readiness",
      "Active runs",
      "Approvals",
      "Recent actions",
      "Budgets",
      "Failures",
      "GitHub activity",
      "Eval health",
      "Memory",
      "Model policy",
      "Subagents",
      "Notifications",
      "Audit",
      "Retention",
      "Emergency controls",
    ]) {
      expect(navigation.querySelector(`a[href]`)).toBeTruthy();
      expect(
        view.getByRole("link", { name: new RegExp(`^${name}`) }),
      ).toBeTruthy();
    }

    expect(view.getByText(/without using chat/i)).toBeTruthy();
  });

  it("labels only unimplemented connections unavailable", () => {
    const view = render(<EveCapabilityConnectionsPanel />);

    expect(view.getByRole("heading", { name: "GitHub activity" })).toBeTruthy();
    expect(view.getByRole("heading", { name: "Chat runtime" })).toBeTruthy();
    expect(view.getAllByText("Unavailable")).toHaveLength(1);
    expect(view.getByText("Managed in panel")).toBeTruthy();
    expect(view.getByText("Mounted")).toBeTruthy();
    expect(
      view.getByText(/no commits, checks, reviews, or issues/i),
    ).toBeTruthy();
    expect(view.getByRole("heading", { name: "Notifications" })).toBeTruthy();
    expect(view.getByText(/explicit allowlist for page context/i)).toBeTruthy();
    expect(view.queryByText(/mock activity/i)).toBeNull();
  });

  it("keeps the notifications index target reserved for the real controls panel", () => {
    const view = render(
      <>
        <EveWorkspaceIndex />
        <EveCapabilityConnectionsPanel />
      </>,
    );

    expect(
      view.getByRole("link", { name: /^Notifications/ }).getAttribute("href"),
    ).toBe("#eve-notifications");
    expect(view.container.querySelector("#eve-notifications")).toBeNull();
    expect(
      view
        .getByRole("link", { name: "Open notification controls" })
        .getAttribute("href"),
    ).toBe("#eve-notifications");
    expect(
      view.queryByText(/Email and Discord delivery are not connected/i),
    ).toBeNull();
    expect(
      view.getByText(/Availability follows the server readiness response/i),
    ).toBeTruthy();
  });

  it("derives eval and subagent health from the active model policy", () => {
    const policy = createDefaultEveModelPolicy();
    policy.subagentOverrides = {
      reviewer: {
        role: "review",
        reasoning: "high",
      },
    };

    const activePolicy = {
      activatedAt: "2026-07-17T00:00:00.000Z",
      createdAt: "2026-07-17T00:00:00.000Z",
      createdByProfileId: baseAuth.profileId,
      evaluatedAt: "2026-07-17T00:01:00.000Z",
      evalStatus: "passed",
      evalSummary: {
        checks: [{ id: "smoke", message: "Strict smoke passed", passed: true }],
        evaluatedAt: "2026-07-17T00:01:00.000Z",
        status: "passed",
      },
      id: "00000000-0000-4000-8000-000000000003",
      policy,
      policyHash: "sha256:verified",
      status: "active",
      version: 3,
    } satisfies NonNullable<EveModelPolicyAdminView["activePolicy"]>;

    const data = {
      activePolicy,
      budgetOverrides: [],
      canManage: true,
      policies: [activePolicy],
    } satisfies EveModelPolicyAdminView;

    const view = render(<EveModelPolicyReadiness data={data} />);

    expect(view.getByRole("heading", { name: "Eval health" })).toBeTruthy();
    expect(
      view.getByText("Policy v3: 1 of 1 recorded checks passed."),
    ).toBeTruthy();
    expect(view.getByRole("heading", { name: "Subagent policy" })).toBeTruthy();
    expect(view.getByText("reviewer")).toBeTruthy();
    expect(view.getByText("review")).toBeTruthy();
  });
});
