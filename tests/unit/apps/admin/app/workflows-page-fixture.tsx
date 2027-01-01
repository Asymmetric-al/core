import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { cleanup, render } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, vi } from "vitest";

import type { UnreadMailReason } from "@asym/api/admin/workflows/summaries-answers";

import WorkflowsPageClient from "../../../../../apps/admin/app/(app)/workflows/page-client";

export const navigation = { params: new URLSearchParams(), replace: vi.fn() };

const router = {
  ...adaptForAppRouterInstance(pagesRouter),
  replace: navigation.replace,
};

export function WorkflowsRoute() {
  return (
    <AppRouterContext value={router}>
      <PathnameContext value="/workflows">
        <SearchParamsContext value={navigation.params}>
          <WorkflowsPageClient />
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

export function renderWorkflowActivity() {
  const route = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <WorkflowsRoute />
    </Activity>
  );

  const view = render(route("visible"));

  return {
    hide: () => view.rerender(route("hidden")),
    restore: () => view.rerender(route("visible")),
  };
}

export function setupWorkflowPageDom() {
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 640, 224),
    );
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        unobserve = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    navigation.params = new URLSearchParams();
    navigation.replace.mockReset();
  });
}

export function run(
  id: string,
  state: string,
  level: "urgent" | "visible",
  workflowName = id,
) {
  return {
    dispatchRequestId: id,
    productArea: "Giving",
    workflowName,
    subjectType: "donation_saga_outbox",
    subjectId: `outbox-${id}`,
    state,
    attempts: 1,
    lastErrorCode: null,
    createdAt: "2026-11-09T00:00:00.000Z",
    dispatchedAt: null,
    notification: {
      level,
      reason: level === "urgent" ? "Needs review" : "Running",
    },
  };
}

export function respond(summaries: unknown[], urgent: number) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ summaries, counts: { urgent, visible: 0 } }),
    }),
  );
}

export function failedEmail(inboundRetry: "body" | "routing") {
  return {
    ...run("10000000-0000-4000-8000-000000000001", "failed", "visible"),
    productArea: "email",
    workflowName: "email/inbound-email.process.requested",
    subjectType: "email_inbound_message",
    subjectId: "20000000-0000-4000-8000-000000000002",
    lastErrorCode: inboundRetry === "routing" ? "inbound_routing_failed" : null,
    inboundRetry,
  };
}

export function workflowAnswer(
  email: Omit<
    ReturnType<typeof failedEmail>,
    "inboundRetry" | "lastErrorCode"
  > & {
    inboundRetry?: "body" | "routing";
    lastErrorCode: string | null;
  },
  tenantId = "tenant-1",
  history?: unknown[],
  routingUnavailable?: true,
  reason?: UnreadMailReason,
) {
  const { inboundRetry, ...row } = email;
  const summaries = history ?? [row];

  return Response.json({
    routingUnavailable,
    inboundRecovery: {
      tenantId,
      issues: inboundRetry
        ? [
            {
              inboundEmailRowId: email.subjectId,
              failedDispatchRequestId: email.dispatchRequestId,
              kind: inboundRetry,
              reason,
            },
          ]
        : [],
    },
    summaries,
    counts: { urgent: 0, visible: summaries.length },
  });
}
