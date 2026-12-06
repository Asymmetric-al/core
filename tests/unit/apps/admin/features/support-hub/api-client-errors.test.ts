import {
  supportAgentsAnswer,
  supportConversationsAnswer,
  supportConversationWriteAnswer,
  supportMessagesAnswer,
} from "@asym/api/admin/support-hub/answers";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSupportNotFoundError,
  SupportApiError,
  supportApiGet,
  supportApiWrite,
  supportApiWriteNoContent,
} from "../../../../../../apps/admin/features/support-hub/lib/api-client";

afterEach(() => vi.unstubAllGlobals());

// WP2b, AL-2675: the client calls the app's own API through the own-API
// wrapper, which refuses any other path before a request; the stubbed path
// is therefore an own-API one (it was "/test").

const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";
const AT = "2026-01-01T00:00:00.000Z";

const unnamedAgent = {
  id: "agent-1",
  name: "",
  email: "a@b",
  avatarUrl: null,
  title: null,
};

const storedConversation = {
  id: "conversation-1",
  tenantId: "tenant-1",
  inboxId: "inbox-1",
  subject: "",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: unnamedAgent,
  team: { id: "team-1", name: "", slug: "", description: null, initials: "T" },
  externalContactEmail: "d@x",
  externalContactName: null,
  contact: null,
  labels: [
    {
      id: "label-1",
      tenantId: "tenant-1",
      name: "",
      slug: "",
      tone: "zinc",
      description: null,
    },
  ],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: AT,
  lastMessageAt: AT,
  lastCustomerMessageAt: null,
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: AT,
  updatedAt: AT,
};

const storedMessage = {
  id: "message-1",
  tenantId: "tenant-1",
  conversationId: "conversation-1",
  type: "email",
  direction: "outbound",
  isPrivate: false,
  deliveryState: "queued",
  author: {
    id: "agent-1",
    role: "agent",
    name: "",
    email: null,
    avatarUrl: null,
  },
  body: { json: null, html: "", text: "" },
  attachments: [
    {
      id: "attachment-1",
      filename: "",
      contentType: "",
      sizeBytes: 0,
      url: null,
    },
  ],
  emailHeaders: {
    messageId: null,
    inReplyTo: null,
    references: [],
    subject: null,
    from: "",
    to: [],
    cc: [],
    bcc: [],
  },
  outboundSendLogId: null,
  inboundEmailId: null,
  postedAt: AT,
  createdAt: AT,
  updatedAt: AT,
};

function answerWith(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async (_path: string, _init?: RequestInit) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Support Hub reads", () => {
  it.each([404, 403, 500])(
    "keeps a read refused with HTTP %s as that refusal",
    async (status) => {
      answerWith(status, { error: "Unable to load" });
      const error = await supportApiGet(
        "/api/admin/support/conversations",
        supportConversationsAnswer,
      ).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(SupportApiError);
      expect(error).toMatchObject({ status, message: "Unable to load" });
      expect(isSupportNotFoundError(error)).toBe(status === 404);
    },
  );

  it("keeps the stored rows the database allows, with empty names, slugs and texts, so no screen goes blank", async () => {
    answerWith(200, { conversations: [storedConversation] });
    const { conversations } = await supportApiGet(
      "/api/admin/support/conversations",
      supportConversationsAnswer,
    );
    expect(conversations).toEqual([
      { ...storedConversation, subject: "(no subject)" },
    ]);

    answerWith(200, { messages: [storedMessage] });
    const { messages } = await supportApiGet(
      "/api/admin/support/conversations/conversation-1/messages",
      supportMessagesAnswer,
    );
    expect(messages).toEqual([storedMessage]);

    answerWith(200, { agents: [unnamedAgent] });
    const { agents } = await supportApiGet(
      "/api/admin/support/agents",
      supportAgentsAnswer,
    );
    expect(agents).toEqual([unnamedAgent]);
  });

  it.each([
    ["a list that is not the route's", { conversations: [{ id: "c-1" }] }],
    ["an empty answer", {}],
    ["no answer", undefined],
  ])("refuses %s as unreadable, never as data", async (_, body) => {
    answerWith(200, body);
    const error = await supportApiGet(
      "/api/admin/support/conversations",
      supportConversationsAnswer,
    ).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(SupportApiError);
    expect(isSupportNotFoundError(error)).toBe(false);
  });

  it("reports a read whose request failed as a read error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const error = await supportApiGet(
      "/api/admin/support/conversations",
      supportConversationsAnswer,
    ).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(SupportApiError);
  });
});

describe("Support Hub writes", () => {
  const assign = () =>
    supportApiWrite(
      "/api/admin/support/conversations/conversation-1/assign",
      "PATCH",
      { conversationId: "conversation-1", assigneeAgentId: "agent-1" },
      supportConversationWriteAnswer,
    );

  it("takes only the route's own answer as done", async () => {
    answerWith(200, { conversation: storedConversation });
    await expect(assign()).resolves.toMatchObject({
      conversation: { id: "conversation-1" },
    });
  });

  it.each([
    ["a 5xx", 500, { error: "Database unavailable." }],
    ["a gateway 502", 502, { error: "Mail server unavailable." }],
    ["an unreadable success", 200, { conversation: { id: "conversation-1" } }],
    ["an empty success", 200, undefined],
  ])(
    "treats %s as a change that may have been made",
    async (_, status, body) => {
      answerWith(status, body);
      await expect(assign()).rejects.toMatchObject({
        name: "UnknownOutcomeError",
        message: UNKNOWN_CHANGE,
      });
    },
  );

  it("treats a request that never got an answer as a change that may have been made", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(assign()).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: UNKNOWN_CHANGE,
    });
  });

  it.each([403, 404, 409, 422])(
    "keeps a refusal with HTTP %s as a refusal that changed nothing",
    async (status) => {
      answerWith(status, { error: "Not allowed." });
      const error = await assign().catch((failure: unknown) => failure);
      expect(error).toMatchObject({
        name: "RefusedWrite",
        status,
        message: "Not allowed.",
      });
      expect(isSupportNotFoundError(error)).toBe(status === 404);
    },
  );

  it("takes only 204 as a finished delete, and any other success as unknown", async () => {
    const remove = () =>
      supportApiWriteNoContent("/api/admin/support/labels/label-1", "DELETE");
    answerWith(204, undefined);
    await expect(remove()).resolves.toBeUndefined();
    answerWith(200, { ok: true });
    await expect(remove()).rejects.toMatchObject({
      name: "UnknownOutcomeError",
    });
  });
});
