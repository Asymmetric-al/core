import "next/dist/server/node-environment-baseline";
import {
  supportAgentsAnswer,
  supportBusinessHoursListAnswer,
  supportConversationAnswerFor,
  supportConversationsAnswer,
  supportConversationWriteAnswer,
  supportMessagesAnswer,
  supportMessagesAnswerFor,
  supportMessageWriteAnswer,
  supportNotificationPreferencesListAnswer,
  supportReportsAnswer,
  supportSavedViewsAnswer,
} from "@asym/api/admin/support-hub/answers";
import {
  ROUTE_REFUSAL_HEADER,
  RETIRED_SCOPE_REASON,
  SCOPE_REFUSED_HEADER,
} from "@asym/database/request-scope-headers";
import { isTransientLoadFailure } from "@asym/database/load-failure";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { supportSession } from "../../support-session";

import {
  RefusedWrite,
  UnknownOutcomeError,
} from "../../../../../../apps/admin/features/mission-control/route-answer";
import { withSupportHubAccess } from "../../../../../../packages/api/src/admin/support-hub/route-helpers";
import {
  isSupportNotFoundError,
  SupportApiError,
  supportApiGet,
  supportApiWrite,
  supportApiWriteNoContent,
  supportWriteFailure,
} from "../../../../../../apps/admin/features/support-hub/lib/api-client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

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

function answerWith(
  status: number,
  body: unknown,
  { byRoute = true }: { byRoute?: boolean } = {},
) {
  const fetchMock = vi.fn(
    async (_path: string, _init?: RequestInit) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers:
          byRoute && status >= 400 && status < 500
            ? { [ROUTE_REFUSAL_HEADER]: "1" }
            : {},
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
      ).catch((error_: unknown) => error_);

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
    ).catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(SupportApiError);
    expect(isSupportNotFoundError(error)).toBe(false);
  });

  it.each([
    [
      "a dropped connection",
      0,
      TypeError,
      async () => {
        throw new TypeError("Failed to fetch");
      },
    ],
    [
      "an unreadable answer",
      200,
      ZodError,
      async () => new Response("<html></html>"),
    ],
  ])(
    "carries what broke on %s, so loaded rows are kept",
    async (_, status, cause, answer) => {
      vi.stubGlobal("fetch", vi.fn(answer));

      const error = await supportApiGet(
        "/api/admin/support/conversations",
        supportConversationsAnswer,
      ).catch((error_: unknown) => error_);

      assert.instanceOf(error, SupportApiError);
      expect(error.status).toBe(status);
      expect(error.cause).toBeInstanceOf(cause);
      expect(isTransientLoadFailure(error)).toBe(true);
    },
  );

  it.each([
    ["with", { truncated: true, limit: 2000 }],
    ["without", {}],
  ])("reads both lists %s the window fields", (_, window) => {
    expect(
      supportConversationsAnswer.parse({ conversations: [], ...window }),
    ).toEqual({ conversations: [], ...window });
    expect(
      supportReportsAnswer.parse({
        conversations: [],
        messages: [],
        ...window,
      }),
    ).toEqual({ conversations: [], messages: [], ...window });
  });

  it("keeps the missing-conversation state for the route's own 404, never for a 404 page that is not the route's (red: any 404 said the conversation was missing)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("<html><body>Not Found</body></html>", {
            status: 404,
            headers: { "content-type": "text/html" },
          }),
      ),
    );

    const page = await supportApiGet(
      "/api/admin/support/conversations/conversation-1",
      supportConversationsAnswer,
    ).catch((error: unknown) => error);

    expect(page).toBeInstanceOf(SupportApiError);
    expect(isSupportNotFoundError(page)).toBe(false);

    answerWith(404, { error: "Not found" });

    const route = await supportApiGet(
      "/api/admin/support/conversations/conversation-1",
      supportConversationsAnswer,
    ).catch((error: unknown) => error);

    expect(isSupportNotFoundError(route)).toBe(true);
  });

  it("reads a stored holiday with an empty label, as the database allows (red: one such holiday blanked every business-hours row)", () => {
    const businessHours = {
      id: "hours-1",
      tenantId: "tenant-1",
      name: "Office",
      timezone: "UTC",
      weeklySchedule: [],
      holidays: [{ id: "holiday-1", date: "2026-12-25", label: "" }],
      isDefault: true,
      createdAt: AT,
      updatedAt: AT,
    };

    expect(
      supportBusinessHoursListAnswer.safeParse({
        businessHours: [businessHours],
      }).success,
    ).toBe(true);
  });

  it("refuses a saved-view or notification-preference list without the access the route always sends (red: read as no access, hiding the controls)", () => {
    const access = { agentId: "agent-1", canManageAll: false };
    expect(supportSavedViewsAnswer.safeParse({ savedViews: [] }).success).toBe(
      false,
    );
    expect(
      supportSavedViewsAnswer.safeParse({ savedViews: [], access }).success,
    ).toBe(true);
    expect(
      supportNotificationPreferencesListAnswer.safeParse({ preferences: [] })
        .success,
    ).toBe(false);
    expect(
      supportNotificationPreferencesListAnswer.safeParse({
        preferences: [],
        access,
      }).success,
    ).toBe(true);
  });

  it("refuses a conversation or thread answer that belongs to another conversation than the one asked for (red: kept under the asked conversation)", () => {
    const other = "conversation-2";
    expect(
      supportConversationAnswerFor("conversation-1").safeParse({
        conversation: storedConversation,
      }).success,
    ).toBe(true);
    expect(
      supportConversationAnswerFor(other).safeParse({
        conversation: storedConversation,
      }).success,
    ).toBe(false);
    expect(
      supportMessagesAnswerFor("conversation-1").safeParse({
        messages: [storedMessage],
      }).success,
    ).toBe(true);
    expect(
      supportMessagesAnswerFor(other).safeParse({ messages: [storedMessage] })
        .success,
    ).toBe(false);
  });

  it("takes a message receipt as written only when it names its conversation (red: an id alone was enough)", () => {
    expect(
      supportMessageWriteAnswer.safeParse({ message: { id: "message-1" } })
        .success,
    ).toBe(false);
    expect(
      supportMessageWriteAnswer.safeParse({
        message: { id: "message-1", conversationId: "conversation-1" },
      }).success,
    ).toBe(true);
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
    ).catch((error_: unknown) => error_);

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
      const error = await assign().catch((error_: unknown) => error_);
      expect(error).toMatchObject({
        name: "RefusedWriteError",
        status,
        message: "Not allowed.",
      });
      expect(isSupportNotFoundError(error)).toBe(status === 404);
    },
  );

  it.each([
    ["an empty body", 400, {}],
    ["a body without the route's words", 409, { message: "Conflict" }],
  ])(
    "treats a 4xx with %s as a change that may have been made, never as a refusal (red: a refusal, so nothing was held)",
    async (_, status, body) => {
      answerWith(status, body);
      await expect(assign()).rejects.toMatchObject({
        name: "UnknownOutcomeError",
        message: UNKNOWN_CHANGE,
      });
      answerWith(status, body);
      await expect(
        supportApiWriteNoContent("/api/admin/support/labels/label-1", "DELETE"),
      ).rejects.toMatchObject({ name: "UnknownOutcomeError" });
    },
  );

  it("treats a JSON 4xx with words that the route did not mark, as a gateway sends, as a change that may have been made (red: a refusal, so nothing was held)", async () => {
    const gateway = { error: "Too many requests", source: "gateway" };
    answerWith(429, gateway, { byRoute: false });
    await expect(assign()).rejects.toMatchObject({
      name: "UnknownOutcomeError",
      message: UNKNOWN_CHANGE,
    });
    answerWith(429, gateway, { byRoute: false });
    await expect(
      supportApiWriteNoContent("/api/admin/support/labels/label-1", "DELETE"),
    ).rejects.toMatchObject({ name: "UnknownOutcomeError" });
  });

  function accessSession() {
    const remote = vi.fn((): never => {
      throw new Error("The handler makes no database requests");
    });

    const session = supportSession(remote);

    return {
      ...session,
      remote,
      access: (handler: Parameters<typeof withSupportHubAccess>[1]) =>
        session.inRequest(
          session.request(
            "/api/admin/support/conversations/conversation-1/assign",
            "PATCH",
          ),
          async (request) => await withSupportHubAccess(request, handler),
        ),
    };
  }

  it("marks every refusal the Support Hub's access wrapper answers, its own and its route's, and never a success (red: no mark)", async () => {
    const { as, remote, access } = accessSession();
    as(null);

    const unsigned = await access(async () =>
      Response.json({ conversation: storedConversation }),
    );

    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");

    as("staff");

    const closed = await access(async () =>
      Response.json({ error: "This conversation is closed." }, { status: 409 }),
    );

    expect(closed.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");

    const done = await access(async () =>
      Response.json({ conversation: storedConversation }),
    );

    expect(done.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();

    const failed = await access(async () =>
      Response.json({ error: "Database unavailable." }, { status: 500 }),
    );

    expect(failed.headers.get(ROUTE_REFUSAL_HEADER)).toBeNull();
    expect(remote).not.toHaveBeenCalled();
  });

  it("takes a refusal the Support Hub route answers through its access wrapper as a refusal in its words", async () => {
    const { remote, access } = accessSession();

    const answered = await access(async () =>
      Response.json({ error: "This conversation is closed." }, { status: 409 }),
    );

    expect(remote).not.toHaveBeenCalled();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answered),
    );
    const error = await assign().catch((error_: unknown) => error_);
    expect(error).toMatchObject({
      name: "RefusedWriteError",
      status: 409,
      message: "This conversation is closed.",
    });
  });

  it("shows the route's own words for a refusal, the may-have-been-made words for an unknown outcome, and the screen's words otherwise (red: the route's words were replaced)", () => {
    const fallback = "Couldn’t move the conversation. Try again.";
    expect(
      supportWriteFailure(
        new RefusedWrite("This conversation is closed.", 409, {
          error: "This conversation is closed.",
        }),
        fallback,
      ),
    ).toBe("This conversation is closed.");
    expect(
      supportWriteFailure(new UnknownOutcomeError(UNKNOWN_CHANGE), fallback),
    ).toBe(UNKNOWN_CHANGE);
    expect(
      supportWriteFailure(new Error("Unknown support macro: m-1"), fallback),
    ).toBe(fallback);
  });

  it.each(["JSON", "no content"])(
    "keeps a network 401 unknown for a %s write, even with the retired-scope header",
    async (kind) => {
      const send =
        kind === "JSON"
          ? assign
          : () =>
              supportApiWriteNoContent(
                "/api/admin/support/labels/label-1",
                "DELETE",
              );

      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json(
            { error: "Unauthorized" },
            {
              status: 401,
              headers: { [SCOPE_REFUSED_HEADER]: RETIRED_SCOPE_REASON },
            },
          ),
        ),
      );
      await expect(send()).rejects.toBeInstanceOf(UnknownOutcomeError);
      answerWith(401, { error: "Unauthorized" }, { byRoute: false });
      await expect(send()).rejects.toBeInstanceOf(UnknownOutcomeError);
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
