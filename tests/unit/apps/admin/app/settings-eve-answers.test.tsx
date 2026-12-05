/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import EveGovernancePage from "../../../../../apps/admin/app/(app)/settings/eve/page-client";
import { EveEngineeringMonitorsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/engineering-monitors-panel";
import { EveModelPolicyPanel } from "../../../../../apps/admin/app/(app)/settings/eve/model-policy-panel";
import { EveNotificationsPanel } from "../../../../../apps/admin/app/(app)/settings/eve/notifications-panel";
import { EveRetentionPanel } from "../../../../../apps/admin/app/(app)/settings/eve/retention-panel";
import { createClearedEveKillSwitchState } from "../../../../../packages/api/src/eve/governance/types";
import { createDefaultEveModelPolicy } from "../../../../../packages/api/src/eve/model-policy";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../packages/database/providers/query-provider";

import type { ComponentType } from "react";

const AT = "2026-12-05T00:00:00.000Z";

function answering(path: string, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.endsWith(path)) return new Promise<Response>(() => {});
      return new Response(JSON.stringify({ ...(body as object) }), {
        status: 200,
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

const cases: Array<{
  name: string;
  Screen: ComponentType;
  path: string;
  sentence: string;
  wrong: unknown;
  unknown: { what: string; body: unknown };
}> = [
  {
    name: "engineering monitors",
    Screen: EveEngineeringMonitorsPanel,
    path: "/api/admin/eve/engineering-monitors",
    sentence:
      "Engineering monitors couldn’t be read. Reload the page to try again.",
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
    wrong: { ...governance, system: "not a snapshot" },
    unknown: {
      what: "a policy status",
      body: {
        ...governance,
        system: { ...governance.system, policyStatus: "suspended" },
      },
    },
  },
];

describe("Eve settings read each route's answer through the route's schema (review of pull request 2993, the same class)", () => {
  describe.each(cases)(
    "$name",
    ({ Screen, path, sentence, wrong, unknown }) => {
      it("says an answer of the wrong shape couldn't be read, never a blank panel or a thrown render", async () => {
        answering(path, wrong);
        show(Screen);
        expect(
          await screen.findAllByText(sentence, { exact: false }),
        ).not.toHaveLength(0);
      });

      it(`says the same of an answer holding ${unknown.what} this screen does not know`, async () => {
        answering(path, unknown.body);
        show(Screen);
        expect(
          await screen.findAllByText(sentence, { exact: false }),
        ).not.toHaveLength(0);
      });
    },
  );
});
