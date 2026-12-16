// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationComposer } from "../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";
import { SupportFailureRecoveryProvider } from "../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

import type { SupportConversation } from "../../../../apps/admin/features/support-hub/types";

vi.mock(
  "../../../../apps/admin/features/support-hub/hooks/use-support-canned-responses",
  () => ({ useSupportCannedResponses: () => ({ data: [] }) }),
);

vi.mock(
  "../../../../apps/admin/features/support-hub/hooks/use-support-agents",
  () => ({ useSupportAgents: () => ({ data: [] }) }),
);

vi.mock(
  "../../../../apps/admin/features/support-hub/hooks/use-support-conversation",
  () => ({ useSupportConversation: () => ({ data: undefined }) }),
);

vi.mock(
  "../../../../apps/admin/features/support-hub/lib/current-agent",
  () => ({ useCurrentSupportAgentId: () => "agent-1" }),
);

vi.mock(
  "../../../../apps/admin/features/support-hub/components/macros/MacroLauncher",
  () => ({ MacroLauncher: () => null }),
);

afterEach(cleanup);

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
    render(
      <QueryProvider>
        <SupportFailureRecoveryProvider>
          <ConversationComposer conversation={conversation} />
        </SupportFailureRecoveryProvider>
      </QueryProvider>,
    );
    expect(screen.getByText(/not sent/i)).toBeTruthy();
    expect(screen.getByText(/stored/i)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Record reply", exact: true }),
    ).toBeTruthy();
  });
});
