// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EveAdminMemoryPanel } from "../../../../../apps/admin/app/(app)/settings/eve/admin-memory-panel";
import { EveApprovalBudgetPanel } from "../../../../../apps/admin/app/(app)/settings/eve/approval-budget-panel";
import { EveEngineeringMonitorsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/engineering-monitors-panel";
import { EveLaunchReadinessPanel } from "../../../../../apps/admin/app/(app)/settings/eve/launch-readiness-panel";
import { EveModelPolicyPanel } from "../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel";
import { EveNotificationsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/notifications-panel";
import EveGovernancePage from "../../../../../apps/admin/app/(app)/settings/eve/page-client";
import { EveRetentionPanel } from "../../../../../apps/admin/app/(app)/settings/eve/retention-panel";
import { forgetUnconfirmedWrites } from "../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { createClearedEveKillSwitchState } from "../../../../../packages/api/src/eve/governance/types";
import { createDefaultEveModelPolicy } from "../../../../../packages/api/src/eve/model-policy";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { ComponentType } from "react";

const AT = "2026-12-05T00:00:00.000Z";

const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

interface Answer {
  status?: number;
  body: unknown;
}

function answering(path: string, load: Answer, change?: Answer) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);

      if (!url.endsWith(path)) {
        return await new Promise<Response>(() => {});
      }

      const method =
        input instanceof Request ? input.method : (init?.method ?? "GET");

      const { status = 200, body } =
        method === "GET" || !change ? load : change;

      return Response.json(body, {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
}

function show(Screen: ComponentType) {
  return render(
    <QueryProvider>
      <Screen />
    </QueryProvider>,
  );
}

beforeEach(() => {
  getQueryClient().clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  getQueryClient().clear();
  forgetUnconfirmedWrites();
});

const monitorConfig = {
  id: "monitor-1",
  tenantId: "tenant-1",
  type: "ci_failure",
  enabled: true,
  paused: false,
  source: "schedule",
  schedule: "*/30 * * * *",
  threshold: {},
  severityRules: {},
  destinationPolicy: { kind: "none", minimumSeverity: "high" },
  owner: "eve",
  repoOwner: "Asymmetric-al",
  repoName: "core",
  dedupeWindowSeconds: 3600,
  freshnessWindowSeconds: 3600,
  policyVersion: 1,
  nextRunAt: AT,
  lastRun: null,
};

const notificationChannel = {
  tenantId: "tenant-1",
  channel: "email",
  enabled: true,
  paused: false,
  minimumSeverity: "high",
  richDetailEnabled: false,
  destinationKey: "admins",
  dedupeWindowSeconds: 3600,
  maxAttempts: 3,
  retryBaseSeconds: 60,
  policyVersion: 1,
};

const policyRecord = {
  id: "policy-1",
  policy: createDefaultEveModelPolicy(),
  policyHash: "policy-hash",
  createdAt: AT,
  createdByProfileId: "profile-1",
  evalStatus: "passed",
  status: "active",
  version: 1,
};

const governance = {
  system: {
    source: "persisted",
    releaseEnabled: true,
    emergencyOff: false,
    killSwitchState: createClearedEveKillSwitchState(),
    policyStatus: "ready",
    stateVersion: 1,
    updatedAt: AT,
  },
  recentRuns: [],
  auditHistory: [],
  requestId: "request-1",
};

const launchView = {
  canActivate: false,
  canReview: false,
  manifests: [],
  governance: governance.system,
  requestId: "request-1",
};

const launch = {
  activatedAt: AT,
  activatedByProfileId: "profile-1",
  canaryDeadline: AT,
  id: "launch-1",
  manifestId: "manifest-1",
  status: "active",
};

const approvalBudgetView = {
  approvals: [],
  budgets: [],
  catalog: [],
  decisions: [],
  policies: [],
  requestId: "request-1",
};

const memoryView = {
  entries: [],
  history: [],
  settings: [],
  requestId: "request-1",
};

const cases: {
  name: string;
  Screen: ComponentType;
  path: string;
  sentence: string;
  refused: string;
  wrong: unknown;
  unknown: { what: string; body: unknown };
}[] = [
  {
    name: "engineering monitors",
    Screen: EveEngineeringMonitorsPanel,
    path: "/api/admin/eve/engineering-monitors",
    sentence:
      "Engineering monitors couldn’t be read. Reload the page to try again.",
    refused: "Could not load engineering monitors.",
    wrong: { configs: "not a list", findings: [], recentRuns: [] },
    unknown: {
      what: "a monitor type",
      body: {
        configs: [{ ...monitorConfig, type: "new_signal" }],
        findings: [],
        recentRuns: [],
        requestId: "request-1",
      },
    },
  },
  {
    name: "notifications",
    Screen: EveNotificationsPanel,
    path: "/api/admin/eve/notifications",
    sentence:
      "Eve notifications couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve notifications.",
    wrong: { channels: "not a list", recipients: [], recentNotifications: [] },
    unknown: {
      what: "a channel",
      body: {
        channels: [{ ...notificationChannel, channel: "pager" }],
        recipients: [],
        recentNotifications: [],
        requestId: "request-1",
      },
    },
  },
  {
    name: "model policy",
    Screen: EveModelPolicyPanel,
    path: "/api/admin/eve/model-policy",
    sentence:
      "Eve model policy couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve model policy.",
    wrong: { canManage: true, budgetOverrides: [], policies: "not a list" },
    unknown: {
      what: "a policy status",
      body: {
        activePolicy: policyRecord,
        canManage: true,
        budgetOverrides: [],
        policies: [{ ...policyRecord, status: "archived" }],
        requestId: "request-1",
      },
    },
  },
  {
    name: "retention",
    Screen: EveRetentionPanel,
    path: "/api/admin/eve/retention",
    sentence: "Eve retention couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve retention state.",
    wrong: {
      categories: "not a list",
      artifacts: [],
      holds: [],
      lifecycle: [],
    },
    unknown: {
      what: "a hold type",
      body: {
        categories: [],
        artifacts: [],
        holds: [
          {
            id: "hold-1",
            holdType: "regulatory",
            scopeType: "artifact",
            targetId: "artifact-1",
            reason: "Review",
            status: "active",
            createdAt: AT,
          },
        ],
        lifecycle: [],
        requestId: "request-1",
      },
    },
  },
  {
    name: "governance",
    Screen: EveGovernancePage,
    path: "/api/admin/eve/governance",
    sentence: "Eve governance couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve governance state.",
    wrong: { ...governance, system: "not a snapshot" },
    unknown: {
      what: "a policy status",
      body: {
        ...governance,
        system: { ...governance.system, policyStatus: "suspended" },
      },
    },
  },
  {
    name: "launch readiness",
    Screen: EveLaunchReadinessPanel,
    path: "/api/admin/eve/launch-readiness",
    sentence:
      "Eve launch readiness couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve launch readiness.",
    wrong: { ...launchView, manifests: "not a list" },
    unknown: {
      what: "a launch status",
      body: { ...launchView, latestLaunch: { ...launch, status: "paused" } },
    },
  },
  {
    name: "approval and budget policy",
    Screen: EveApprovalBudgetPanel,
    path: "/api/admin/eve/approval-budget",
    sentence:
      "Eve approval and budget policy couldn’t be read. Reload the page to try again.",
    refused: "Could not load Eve approval and budget policy.",
    wrong: { ...approvalBudgetView, budgets: "not a list" },
    unknown: {
      what: "an approval mode",
      body: {
        ...approvalBudgetView,
        policies: [
          {
            operationalMode: "ask_first",
            trustZone: "engineering",
            updatedAt: AT,
          },
        ],
      },
    },
  },
  {
    name: "private memory",
    Screen: EveAdminMemoryPanel,
    path: "/api/admin/eve/admin-memory",
    sentence:
      "Private Eve memory couldn’t be read. Reload the page to try again.",
    refused: "Could not load private Eve memory.",
    wrong: { ...memoryView, entries: "not a list" },
    unknown: {
      what: "a memory category",
      body: {
        ...memoryView,
        settings: [{ autoSaveEnabled: true, category: "hobby", updatedAt: AT }],
      },
    },
  },
];

describe("Engineering monitor cards", () => {
  it("shows a paused monitor's last result even when another monitor occupies all 50 recent runs", async () => {
    answering("/api/admin/eve/engineering-monitors", {
      body: {
        configs: [
          {
            ...monitorConfig,
            paused: true,
            lastRun: { status: "failed", findingCount: 3 },
          },
          {
            ...monitorConfig,
            id: "busy",
            type: "failing_eval",
            lastRun: { status: "running", findingCount: 0 },
          },
          { ...monitorConfig, id: "unused", type: "stale_pull_request" },
        ],
        recentRuns: Array.from({ length: 50 }, (_, index) => ({
          id: String(index),
          monitorId: "busy",
          status: index === 0 ? "running" : "succeeded",
          findingCount: 0,
          startedAt: AT,
        })),
        findings: [],
        requestId: "request-1",
      },
    });

    show(EveEngineeringMonitorsPanel);
    await screen.findByText("Paused");
    expect(screen.getByText("Last run: Failed · 3 findings")).toBeDefined();
    expect(screen.getByText("Last run: Running · 0 findings")).toBeDefined();
    expect(screen.getAllByText("No run recorded.")).toHaveLength(1);
  });
});

describe("Eve settings read each route's answer through the route's schema (review of pull request 2993, the same class)", () => {
  describe.each(cases)(
    "$name",
    ({ Screen, path, sentence, refused, wrong, unknown }) => {
      it("says an answer of the wrong shape couldn't be read, never a blank panel or a thrown render", async () => {
        answering(path, { body: wrong });
        show(Screen);
        await expect(
          screen.findAllByText(sentence, { exact: false }),
        ).resolves.not.toHaveLength(0);
      });

      it(`says the same of an answer holding ${unknown.what} this screen does not know`, async () => {
        answering(path, { body: unknown.body });
        show(Screen);
        await expect(
          screen.findAllByText(sentence, { exact: false }),
        ).resolves.not.toHaveLength(0);
      });

      it("shows the route's refusal in its own words when they are text", async () => {
        answering(path, {
          status: 403,
          body: { error: "Only tenant administrators can open Eve settings." },
        });
        show(Screen);
        await expect(
          screen.findAllByText(
            "Only tenant administrators can open Eve settings.",
            { exact: false },
          ),
        ).resolves.not.toHaveLength(0);
      });

      it("shows its own words for a refusal whose error is not text, never [object Object]", async () => {
        answering(path, {
          status: 500,
          body: { error: { message: "not text" }, requestId: "request-1" },
        });
        show(Screen);
        await expect(
          screen.findAllByText(refused, { exact: false }),
        ).resolves.not.toHaveLength(0);
        expect(
          screen.queryAllByText("[object Object]", { exact: false }),
        ).toHaveLength(0);
      });

      it("shows its own words for a refusal whose error is blank, never an empty alert", async () => {
        answering(path, {
          status: 500,
          body: { error: "   ", requestId: "request-1" },
        });
        show(Screen);
        await expect(
          screen.findAllByText(refused, { exact: false }),
        ).resolves.not.toHaveLength(0);
      });
    },
  );
});

async function addMemory() {
  const title = await screen.findByRole("textbox", { name: "Title" });
  fireEvent.change(title, { target: { value: "Release notes" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Advisory context" }), {
    target: { value: "Keep them short." },
  });
  fireEvent.submit(title);
}

const changes: {
  name: string;
  Screen: ComponentType;
  path: string;
  view: unknown;
  wrong: unknown;
  refused: string;
  change: () => Promise<void>;
}[] = [
  {
    name: "launch readiness",
    Screen: EveLaunchReadinessPanel,
    path: "/api/admin/eve/launch-readiness",
    view: launchView,
    wrong: { ...launchView, manifests: "not a list" },
    refused: "Eve launch operation failed.",
    async change() {
      fireEvent.change(
        await screen.findByRole("textbox", {
          name: "Signed-off launch evidence (JSON)",
        }),
        { target: { value: "{}" } },
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Validate and import" }),
      );
    },
  },
  {
    name: "approval and budget policy",
    Screen: EveApprovalBudgetPanel,
    path: "/api/admin/eve/approval-budget",
    view: approvalBudgetView,
    wrong: {
      ...approvalBudgetView,
      budgets: "not a list",
      mutation: { action: "execute", result: {} },
    },
    refused: "Could not apply Eve approval and budget policy.",
    async change() {
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Consult and execute tracer",
        }),
      );
    },
  },
  {
    name: "private memory",
    Screen: EveAdminMemoryPanel,
    path: "/api/admin/eve/admin-memory",
    view: memoryView,
    wrong: {
      ...memoryView,
      entries: "not a list",
      mutation: { stored: true },
    },
    refused: "Could not update private Eve memory.",
    change: addMemory,
  },
];

describe("Eve settings never say a change failed when only its answer couldn't be read", () => {
  describe.each(changes)(
    "$name",
    ({ Screen, path, view, wrong, refused, change }) => {
      it("says the change may have been saved, never a thrown render", async () => {
        answering(path, { body: view }, { body: wrong });
        show(Screen);
        await change();
        await expect(
          screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
        ).resolves.not.toHaveLength(0);
      });

      it("says a change answered by a server failure whose error is not text may have been made, never [object Object]", async () => {
        answering(
          path,
          { body: view },
          { status: 500, body: { error: { message: "not text" } } },
        );
        show(Screen);
        await change();
        await expect(
          screen.findAllByText(UNKNOWN_CHANGE, { exact: false }),
        ).resolves.not.toHaveLength(0);
        expect(screen.queryAllByText(refused, { exact: false })).toHaveLength(
          0,
        );
        expect(
          screen.queryAllByText("[object Object]", { exact: false }),
        ).toHaveLength(0);
      });

      it("shows its own words for a refused change whose error is not text", async () => {
        answering(
          path,
          { body: view },
          { status: 400, body: { error: { message: "not text" } } },
        );
        show(Screen);
        await change();
        await expect(
          screen.findAllByText(refused, { exact: false }),
        ).resolves.not.toHaveLength(0);
        expect(
          screen.queryAllByText("[object Object]", { exact: false }),
        ).toHaveLength(0);
      });
    },
  );
});

describe("private memory reads the route's exclusions through the route's schema", () => {
  const path = "/api/admin/eve/admin-memory";

  it("names the exclusions the screen knows when the route refuses to store a memory", async () => {
    answering(
      path,
      { body: memoryView },
      {
        status: 422,
        body: {
          ...memoryView,
          mutation: { stored: false, exclusions: ["secret", "credential"] },
        },
      },
    );
    show(EveAdminMemoryPanel);
    await addMemory();
    await expect(
      screen.findByText("Not stored: secret, credential."),
    ).resolves.toBeTruthy();
  });

  it("says plainly the memory was not stored when an exclusion is one the screen does not know", async () => {
    answering(
      path,
      { body: memoryView },
      {
        status: 422,
        body: {
          ...memoryView,
          mutation: { stored: false, exclusions: ["hobby"] },
        },
      },
    );
    show(EveAdminMemoryPanel);
    await addMemory();
    await expect(
      screen.findByText("Could not update private Eve memory."),
    ).resolves.toBeTruthy();
    expect(screen.queryAllByText("hobby", { exact: false })).toHaveLength(0);
  });
});
