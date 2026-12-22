// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EveAdminMemoryPanel } from "../../../../../apps/admin/app/(app)/settings/eve/admin-memory-panel";
import { EveApprovalBudgetPanel } from "../../../../../apps/admin/app/(app)/settings/eve/approval-budget-panel";
import { EveModelPolicyPanel } from "../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel";
import { EveNotificationsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/notifications-panel";
import { EveRetentionPanel } from "../../../../../apps/admin/app/(app)/settings/eve/retention-panel";
import { createDefaultEveModelPolicy } from "../../../../../packages/api/src/eve/model-policy";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { ReactElement } from "react";

const timestamp = "2026-11-01T12:00:00.000Z";

const channelConfig = {
  tenantId: "tenant-1",
  minimumSeverity: "high",
  richDetailEnabled: false,
  destinationKey: "admins",
  dedupeWindowSeconds: 3600,
  maxAttempts: 3,
  retryBaseSeconds: 60,
  policyVersion: 1,
};

type EveAnswer =
  | {
      approvals: unknown[];
      budgets: unknown[];
      catalog: unknown[];
      decisions: unknown[];
      policies: unknown[];
    }
  | { entries: unknown[]; history: unknown[]; settings: unknown[] }
  | {
      channels: unknown[];
      recentNotifications: unknown[];
      recipients: unknown[];
    }
  | {
      artifacts: unknown[];
      categories: unknown[];
      holds: unknown[];
      lifecycle: unknown[];
    }
  | {
      activePolicy: { id: string; version: number; status: string };
      budgetOverrides: unknown[];
      canManage: boolean;
      policies: unknown[];
    };

function stubJson(body: EveAnswer) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ requestId: "request-1", ...body }),
    })),
  );
}

function renderWithQuery(ui: ReactElement) {
  return render(<QueryProvider>{ui}</QueryProvider>);
}

beforeEach(() => getQueryClient().clear());

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
});

describe("Eve per-row action names", () => {
  it("names approval decisions and budget allowances for their row", async () => {
    stubJson({
      approvals: [
        {
          actionId: "engineering.review_artifact.write",
          approvalLevel: "zone",
          createdAt: timestamp,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          id: "approval-1",
          status: "pending",
          targetKey: "review:tracer",
          trustZone: "engineering",
        },
      ],
      budgets: [
        {
          additionalInputTokens: 0,
          additionalOutputTokens: 0,
          additionalRequests: 0,
          additionalUsdMicros: 0,
          id: "budget-1",
          overrideIds: [],
          maxInputTokens: 1000,
          maxOutputTokens: 1000,
          maxRequests: 10,
          maxUsdMicros: 10_000,
          scopeId: "review",
          scopeType: "model_role",
          usedInputTokens: 0,
          usedOutputTokens: 0,
          usedRequests: 0,
          usedUsdMicros: 0,
          windowSeconds: 3600,
        },
      ],
      catalog: [],
      decisions: [],
      policies: [],
    });
    renderWithQuery(<EveApprovalBudgetPanel />);

    await expect(
      screen.findByRole("button", {
        name: "Approve: Write engineering review artifact on review:tracer",
      }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Deny: Write engineering review artifact on review:tracer",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Add one request for 1 hour to model_role: review",
      }),
    ).toBeTruthy();
  });

  it("names an approval whose action this screen does not know by its id, never by an inherited key", async () => {
    stubJson({
      approvals: [
        {
          actionId: "constructor",
          approvalLevel: "strict",
          createdAt: timestamp,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          id: "approval-1",
          status: "pending",
          targetKey: "review:tracer",
          trustZone: "engineering",
        },
      ],
      budgets: [],
      catalog: [],
      decisions: [],
      policies: [],
    });
    renderWithQuery(<EveApprovalBudgetPanel />);

    await expect(
      screen.findByRole("button", {
        name: "Approve: constructor on review:tracer",
      }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Deny: constructor on review:tracer",
      }),
    ).toBeTruthy();
    expect(screen.getByText("constructor")).toBeTruthy();
  });

  it("names memory category and entry actions for their row", async () => {
    stubJson({
      entries: [
        {
          category: "preference",
          content: "Use the shared design system.",
          createdAt: timestamp,
          id: "entry-1",
          isDeleted: false,
          ownerProfileId: "profile-1",
          scopeType: "admin_private",
          source: "manual",
          tenantId: "tenant-1",
          title: "Project convention",
          updatedAt: timestamp,
          version: 1,
        },
      ],
      history: [],
      settings: [
        { autoSaveEnabled: true, category: "preference", updatedAt: timestamp },
        { autoSaveEnabled: false, category: "decision", updatedAt: timestamp },
      ],
    });
    renderWithQuery(<EveAdminMemoryPanel />);

    await expect(
      screen.findByRole("button", { name: "Edit: Project convention" }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Delete: Project convention" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Disable automatic save: Preferences",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Enable automatic save: Decisions" }),
    ).toBeTruthy();
  });

  it("labels each notification channel card and names its actions and recipients", async () => {
    stubJson({
      channels: [
        { ...channelConfig, channel: "email", enabled: true, paused: false },
        { ...channelConfig, channel: "discord", enabled: false, paused: true },
      ],
      recentNotifications: [],
      recipients: [
        {
          displayName: "Ada Owner",
          email: "ada@example.org",
          enabled: true,
          optedOut: false,
          profileId: "profile-1",
          role: "tenant_admin",
          tenantId: "tenant-1",
        },
        {
          email: "grace@example.org",
          enabled: false,
          optedOut: true,
          profileId: "profile-2",
          role: "tenant_admin",
          tenantId: "tenant-1",
        },
      ],
    });
    renderWithQuery(<EveNotificationsPanel />);

    const email = await screen.findByRole("region", { name: "email" });
    expect(
      within(email).getByRole("button", { name: "Disable: Email" }),
    ).toBeTruthy();
    expect(
      within(email).getByRole("button", { name: "Pause: Email" }),
    ).toBeTruthy();
    const discord = screen.getByRole("region", { name: "discord" });
    expect(
      within(discord).getByRole("button", { name: "Enable: Discord" }),
    ).toBeTruthy();
    expect(
      within(discord).getByRole("button", { name: "Resume: Discord" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Remove recipient: ada@example.org" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Enable recipient: grace@example.org",
      }),
    ).toBeTruthy();
  });

  it("names each retention hold's clear action for its hold", async () => {
    stubJson({
      artifacts: [],
      categories: [],
      holds: [
        {
          createdAt: timestamp,
          holdType: "legal",
          id: "hold-1",
          reason: "Counsel request",
          scopeType: "run_summary",
          status: "active",
          targetId: "run-1",
        },
      ],
      lifecycle: [],
    });
    renderWithQuery(<EveRetentionPanel />);

    await expect(
      screen.findByRole("button", {
        name: "Clear hold: Legal · Run summary",
      }),
    ).resolves.toBeTruthy();
  });

  it("names model policy version actions for their version", async () => {
    const policy = createDefaultEveModelPolicy();

    const active = {
      createdAt: timestamp,
      createdByProfileId: "profile-1",
      evalStatus: "passed",
      id: "policy-2",
      policy,
      policyHash: "policy-hash-2",
      previousPolicyId: "policy-1",
      status: "active",
      version: 2,
    };

    const evaluated = {
      ...active,
      id: "policy-3",
      policyHash: "policy-hash-3",
      previousPolicyId: undefined,
      status: "evaluated",
      version: 3,
    };

    stubJson({
      activePolicy: active,
      budgetOverrides: [],
      canManage: true,
      policies: [evaluated, active],
    });
    renderWithQuery(<EveModelPolicyPanel />);

    await expect(
      screen.findByRole("button", { name: "Run policy eval: Policy v3" }),
    ).resolves.toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Activate eval-passed policy: Policy v3",
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Roll back: Policy v2" }),
    ).toBeTruthy();
  });
});
