// @vitest-environment jsdom
import { MCProvider } from "@asym/lib/mission-control/context";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { supportHubQueryKeys } from "../../../../apps/admin/features/support-hub/lib/query-keys";
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { ConversationComposer } from "../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";
import { SupportFailureRecoveryProvider } from "../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

import type { SupportConversation } from "../../../../apps/admin/features/support-hub/types";

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

const receivedAt = "2026-06-01T10:00:00.000Z";

const conversation: SupportConversation = {
  id: "conv-honesty-1",
  externalContactName: "Maria",
  externalContactEmail: "maria@example.test",
  tenantId: "tenant-honesty-1",
  inboxId: "inbox-honesty-1",
  subject: "Receipt help",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  contact: null,
  labels: [],
  unreadCount: 1,
  messageCount: 1,
  firstMessageAt: receivedAt,
  lastMessageAt: receivedAt,
  lastCustomerMessageAt: receivedAt,
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: receivedAt,
  updatedAt: receivedAt,
};

describe("AL-2677 WP4b PR 2: honest reply composer", () => {
  it("states plainly that replies are stored in Support Hub and not sent by email", () => {
    const agent = {
      id: "agent-1",
      name: "Agent",
      email: "agent@example.test",
      title: null,
      avatarUrl: null,
    };

    const client = getQueryClient();
    client.setQueryData(supportHubQueryKeys.agents, [agent]);
    client.setQueryData(supportHubQueryKeys.cannedResponses, []);
    client.setQueryData(supportHubQueryKeys.macros, []);
    client.setQueryData(supportHubQueryKeys.replyDesk(conversation.id), {
      enabled: false,
    });
    const unexpected: string[] = [];
    onTestFinished(() => {
      if (unexpected.length > 0) {
        throw new Error(
          `Unexpected composer requests: ${unexpected.join(", ")}`,
        );
      }
    });

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = input instanceof Request ? input.url : String(input);

        const method =
          init?.method ?? (input instanceof Request ? input.method : "GET");

        if (method === "GET" && path === "/api/auth/session") {
          return Response.json({ user: { id: agent.id, email: agent.email } });
        }

        if (
          method === "GET" &&
          path === `/api/admin/support/conversations/${conversation.id}`
        ) {
          return Response.json({ conversation });
        }

        unexpected.push(`${method} ${path}`);
        throw new Error("Unexpected composer request");
      },
    );

    render(
      <QueryProvider>
        <MCProvider
          initialState={{
            user: {
              id: agent.id,
              name: agent.name,
              email: agent.email,
              tenantId: conversation.tenantId,
              role: "staff",
            },
            tenant: null,
            role: "staff",
            capabilities: [],
          }}
        >
          <SupportFailureRecoveryProvider>
            <ConversationComposer conversation={conversation} />
          </SupportFailureRecoveryProvider>
        </MCProvider>
      </QueryProvider>,
    );
    expect(screen.getByText(/not sent/i)).toBeTruthy();
    expect(screen.getByText(/stored/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Record reply" })).toBeTruthy();
  });
});
