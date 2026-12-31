export const CONVERSATION = "conversation-composer";
export const AGENT = "agent-avery";

export const AGENT_RECORD = {
  id: AGENT,
  name: "Avery Admin",
  email: "avery@example.test",
  avatarUrl: null,
  title: "Donor care",
};

const STAMP = "2026-11-10T15:00:00.000Z";

// As support-composer-main.tsx seeds it, in the route handler's shape.
export const CONVERSATION_RECORD = {
  id: CONVERSATION,
  tenantId: "00000000-0000-0000-0000-000000000001",
  inboxId: "inbox-care",
  subject: "Receipt for my March gift",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactEmail: "grace@example.test",
  externalContactName: "Grace Park",
  contact: null,
  labels: [],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: STAMP,
  lastMessageAt: STAMP,
  lastCustomerMessageAt: STAMP,
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 1,
  slaPolicyId: null,
  createdAt: STAMP,
  updatedAt: STAMP,
};
