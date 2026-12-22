import { supportConversation } from "./support-conversation";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_IN_APP_PREFERENCES,
  computeInAppAlerts,
} from "../../../../../../apps/admin/features/support-hub/lib/in-app-alerts";

import type { SupportConversation } from "../../../../../../apps/admin/features/support-hub/types";

const NOW = "2026-04-15T12:00:00.000Z";
const ME = "agent-me";

function conversation(
  overrides: Partial<SupportConversation> & { id: string },
): SupportConversation {
  return {
    ...supportConversation,
    lastCustomerMessageAt: null,
    assignee: {
      id: ME,
      name: "Me",
      email: "me@example.org",
      avatarUrl: null,
      title: null,
    },
    ...overrides,
  };
}

const someoneElse = {
  id: "agent-other",
  name: "Other",
  email: "other@example.org",
  avatarUrl: null,
  title: null,
} satisfies SupportConversation["assignee"];

const rows: SupportConversation[] = [
  conversation({ id: "c-1", lastCustomerMessageAt: NOW, unreadCount: 0 }),
  conversation({
    id: "c-2",
    lastCustomerMessageAt: NOW,
    status: "pending",
    unreadCount: 1,
  }),
  conversation({
    id: "c-3",
    lastCustomerMessageAt: NOW,
    status: "resolved",
    unreadCount: 1,
  }),
  conversation({
    id: "c-4",
    lastCustomerMessageAt: NOW,
    assignee: someoneElse,
    unreadCount: 3,
  }),
  // Mine, first reply overdue: SLA.
  conversation({ id: "c-5", firstResponseDueAt: "2026-04-15T11:00:00.000Z" }),
  // Mine, next reply due in 30 minutes: SLA.
  conversation({
    id: "c-6",
    firstRespondedAt: "2026-04-15T09:00:00.000Z",
    nextResponseDueAt: "2026-04-15T12:30:00.000Z",
  }),
  // Mine, due in three hours: on track.
  conversation({ id: "c-7", firstResponseDueAt: "2026-04-15T15:00:00.000Z" }),
  // Mine, overdue but snoozed: quiet.
  conversation({
    id: "c-8",
    status: "snoozed",
    firstResponseDueAt: "2026-04-15T11:00:00.000Z",
  }),
  // Someone else's overdue: not mine.
  conversation({
    id: "c-9",
    assignee: someoneElse,
    firstResponseDueAt: "2026-04-15T11:00:00.000Z",
  }),
];

describe("computeInAppAlerts", () => {
  it("counts active assignments with recorded incoming mail independently of the shared counter and SLA", () => {
    expect(
      computeInAppAlerts({
        conversations: rows,
        agentId: ME,
        preferences: DEFAULT_IN_APP_PREFERENCES,
        now: NOW,
      }),
    ).toEqual({ assignedWithMail: 2, slaAtRisk: 2 });
  });

  it("leaves out a channel the agent turned off", () => {
    expect(
      computeInAppAlerts({
        conversations: rows,
        agentId: ME,
        preferences: {
          inAppMentions: true,
          inAppAssignments: false,
          inAppSlaWarnings: true,
        },
        now: NOW,
      }),
    ).toEqual({ assignedWithMail: null, slaAtRisk: 2 });
    expect(
      computeInAppAlerts({
        conversations: rows,
        agentId: ME,
        preferences: {
          inAppMentions: true,
          inAppAssignments: true,
          inAppSlaWarnings: false,
        },
        now: NOW,
      }),
    ).toEqual({ assignedWithMail: 2, slaAtRisk: null });
  });

  it("says nothing when the viewer is not a Support Hub agent", () => {
    expect(
      computeInAppAlerts({
        conversations: rows,
        agentId: null,
        preferences: DEFAULT_IN_APP_PREFERENCES,
        now: NOW,
      }),
    ).toEqual({ assignedWithMail: null, slaAtRisk: null });
  });

  it("defaults every in-app channel on, like a new agent's preferences", () => {
    expect(DEFAULT_IN_APP_PREFERENCES).toEqual({
      inAppMentions: true,
      inAppAssignments: true,
      inAppSlaWarnings: true,
    });
  });
});
