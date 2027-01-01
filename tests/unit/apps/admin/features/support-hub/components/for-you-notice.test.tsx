// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ForYouNotice } from "../../../../../../../apps/admin/features/support-hub/components/alerts/ForYouNotice";

import { supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { supportConversation } from "../support-conversation";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";
import type { InAppPreferences } from "../../../../../../../apps/admin/features/support-hub/lib/in-app-alerts";
import type { ReactElement } from "react";

const NOW = "2026-04-15T12:00:00.000Z";

const me = {
  id: "agent-me",
  name: "Me",
  email: "staff@example.test",
  avatarUrl: null,
  title: null,
};

function mine(overrides: Partial<SupportConversation>): SupportConversation {
  return {
    ...supportConversation,
    id: crypto.randomUUID(),
    assignee: me,
    ...overrides,
  };
}

function renderNotice(
  element: ReactElement,
  conversations: SupportConversation[],
  preferences?: InAppPreferences,
  restOfMine: SupportConversation[] = [],
) {
  vi.setSystemTime(new Date(NOW));
  const { client, staffWrapper } = supportQueries();
  client.setQueryData(keys.agents, [me]);
  client.setQueryData(keys.conversations, { conversations, restOfMine });
  client.setQueryData(keys.notificationPreferences, {
    access: { agentId: me.id, canManageAll: false },
    preferences: preferences
      ? [
          {
            id: "p1",
            tenantId: "tenant-1",
            agentId: me.id,
            emailMentions: true,
            emailAssignments: true,
            emailDailyDigest: false,
            createdAt: NOW,
            updatedAt: NOW,
            ...preferences,
          },
        ]
      : [],
  });

  return render(element, { wrapper: staffWrapper });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ForYouNotice", () => {
  it("describes assigned incoming mail without claiming personal unread and opens Mine", () => {
    const conversations = [
      mine({ unreadCount: 1 }),
      mine({ unreadCount: 0 }),
      mine({
        lastCustomerMessageAt: null,
        firstResponseDueAt: "2026-04-15T11:00:00.000Z",
      }),
    ];

    const onShowMine = vi.fn<() => void>();
    renderNotice(
      <ForYouNotice showMineAction onShowMine={onShowMine} />,
      conversations,
    );
    const notice = screen.getByRole("status", { name: "For you" });
    expect(notice.textContent).toContain(
      "2 open or pending conversations with incoming mail assigned to you",
    );
    expect(notice.textContent).toContain(
      "1 of yours overdue or due within the hour",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show mine" }));
    expect(onShowMine).toHaveBeenCalledOnce();
  });

  it("also counts what is assigned to them outside the newest conversations", () => {
    renderNotice(
      <ForYouNotice showMineAction onShowMine={vi.fn<() => void>()} />,
      [mine({})],
      undefined,
      [mine({ firstResponseDueAt: "2026-04-15T11:00:00.000Z" })],
    );

    expect(screen.getByRole("status", { name: "For you" }).textContent).toBe(
      "For you:2 open or pending conversations with incoming mail assigned to you; 1 of yours overdue or due within the hour.Show mine",
    );
  });

  it("respects saved in-app preferences: an off channel is not shown", () => {
    const preferences = {
      inAppMentions: true,
      inAppAssignments: false,
      inAppSlaWarnings: true,
    };

    const conversations = [
      mine({ unreadCount: 1 }),
      mine({
        lastCustomerMessageAt: null,
        firstResponseDueAt: "2026-04-15T11:00:00.000Z",
      }),
    ];

    renderNotice(
      <ForYouNotice showMineAction onShowMine={vi.fn<() => void>()} />,
      conversations,
      preferences,
    );
    const notice = screen.getByRole("status", { name: "For you" });
    expect(notice.textContent).not.toContain("incoming mail");
    expect(notice.textContent).toContain(
      "1 of yours overdue or due within the hour",
    );
  });

  it("renders nothing when both channels are off", () => {
    const preferences = {
      inAppMentions: true,
      inAppAssignments: false,
      inAppSlaWarnings: false,
    };

    const conversations = [mine({ unreadCount: 1 })];

    const { container } = renderNotice(
      <ForYouNotice showMineAction onShowMine={vi.fn<() => void>()} />,
      conversations,
      preferences,
    );

    expect(container.textContent).toBe("");
  });

  it("renders nothing when there is nothing for me", () => {
    const conversations = [
      mine({ lastCustomerMessageAt: null, unreadCount: 5 }),
    ];

    const { container } = renderNotice(
      <ForYouNotice showMineAction onShowMine={vi.fn<() => void>()} />,
      conversations,
    );

    expect(container.textContent).toBe("");
  });

  it("drops the Show mine button when the Mine view is already open", () => {
    const conversations = [mine({ unreadCount: 1 })];
    renderNotice(
      <ForYouNotice showMineAction={false} onShowMine={vi.fn<() => void>()} />,
      conversations,
    );
    expect(screen.getByRole("status", { name: "For you" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show mine" })).toBeNull();
  });
});
