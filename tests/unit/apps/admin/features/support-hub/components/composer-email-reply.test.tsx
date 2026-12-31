// @vitest-environment jsdom
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  SupportReplyDesk,
  SupportReplyReview,
} from "@asym/api/admin/support-hub/answers";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";

import { ConversationComposer } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";
import { ConversationTimeline } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationTimeline";
import { SupportFailureBanner } from "../../../../../../../apps/admin/features/support-hub/components/SupportFailureBanner";
import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../../../../../../apps/admin/features/support-hub/lib/agent-setup";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import type {
  SupportCannedResponse,
  SupportMacro,
  SupportMessage,
} from "../../../../../../../apps/admin/features/support-hub/types";
import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../../packages/database/providers/query-provider";
import { supportConversation } from "../support-conversation";
import { supportWriteBody } from "../support-fixture";

const staff = { id: "staff-user", email: "staff@example.test" };
const conversation = { ...supportConversation, id: "conversation-1" };
const BASE = "/api/admin/support";
const THREAD = `${BASE}/conversations/${conversation.id}`;
const DIGEST = "a".repeat(64);
const FINGERPRINT = "f".repeat(64);
const SENT = "Reply queued. Its delivery status is shown in the conversation.";
const NOT_CONFIRMED = "Reply not confirmed";
const NOW = "2026-12-27T10:00:00.000Z";

type OpenDesk = Extract<SupportReplyDesk, { enabled: true }>;

type ReadyReview = Extract<SupportReplyReview, { ready: true }>;

const destination: ReadyReview["target"] = {
  messageId: "message-1",
  messagesSeen: 1,
  to: "maria@example.test",
  from: "maria@example.test",
  others: 0,
  subject: "Re: Receipt help",
  senderEmail: "help@mission.test",
  senderName: "Mission Help",
  fingerprint: FINGERPRINT,
};

const target: OpenDesk["target"] = { ...destination, problem: null };

const elsewhere = {
  to: "office@example.test",
  fingerprint: "e".repeat(64),
};

const readyReview: ReadyReview = {
  ready: true,
  digest: DIGEST,
  target: destination,
  html: "<p>As it will look</p>",
  hasFields: false,
  changed: false,
};

const GREETING = "Dear {{donor.name}}, this is {{agent.name}}.";

const greeting: SupportCannedResponse = {
  id: "response-1",
  tenantId: "tenant-1",
  ownerAgentId: null,
  shortCode: "thanks",
  title: "Thank you",
  bodyText: GREETING,
  bodyHtml: `<p>${GREETING}</p>`,
  createdAt: NOW,
  updatedAt: NOW,
};

const greetingMacro: SupportMacro = {
  id: "macro-1",
  tenantId: "tenant-1",
  ownerAgentId: null,
  name: "Greet the donor",
  description: null,
  actions: [{ kind: "send_canned_response", cannedResponseId: greeting.id }],
  createdAt: NOW,
  updatedAt: NOW,
};

const wordsOf = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

function refusal(code: string, error: string) {
  return Response.json(
    { code, error },
    { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
  );
}

const lost = () => Response.json({ error: "Gateway timeout" }, { status: 502 });

type Written = ReturnType<typeof supportWriteBody>;

type Answers = (() => Promise<Response> | Response)[];

interface ReplyServer {
  desk: SupportReplyDesk;
  review: SupportReplyReview;
  messages: SupportMessage[];
  isBehind: boolean;
  deskAnswers: Answers;
  saveAnswers: Answers;
  sendAnswers: Answers;
  saves: Written[];
  sends: Written[];
  unexpected: string[];
}

const AGENT = { id: "agent-1", email: staff.email, name: "Ana Internal" };

function take(
  server: ReplyServer,
  deliveryState: SupportMessage["deliveryState"] = "sent",
  draftId = server.sends.at(-1)?.draftId,
) {
  const id = `msg-reply-${String(draftId)}`;

  server.messages = [
    ...server.messages,
    {
      id,
      tenantId: "tenant-1",
      conversationId: conversation.id,
      type: "email",
      direction: "outbound",
      isPrivate: false,
      deliveryState,
      author: { ...AGENT, role: "agent", avatarUrl: null },
      body: { json: null, html: "", text: "As it was sent" },
      attachments: [],
      emailHeaders: null,
      outboundSendLogId: "mail-1",
      inboundEmailId: null,
      postedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];

  if (server.desk.enabled) {
    const { target: shown } = server.desk;

    server.desk = {
      enabled: true,
      draft: null,
      target: { ...shown, messagesSeen: shown.messagesSeen + 1 },
    };
  }

  return Response.json(
    { message: { id, conversationId: conversation.id } },
    { status: 201 },
  );
}

function replyDesk({
  agents = [AGENT],
  deskAnswers = [],
  hasTimeline = false,
  ...options
}: Partial<OpenDesk> & {
  agents?: (typeof AGENT)[];
  deskAnswers?: Answers;
  hasTimeline?: boolean;
} = {}) {
  const server: ReplyServer = {
    desk: { enabled: true, target, draft: null, ...options },
    review: readyReview,
    messages: [],
    isBehind: false,
    deskAnswers,
    saveAnswers: [],
    sendAnswers: [],
    saves: [],
    sends: [],
    unexpected: [],
  };

  const reads = new Map<string, () => Promise<Response> | Response>([
    ["/api/auth/session", () => Response.json({ user: staff })],
    [
      `${BASE}/canned-responses`,
      () => Response.json({ cannedResponses: [greeting] }),
    ],
    [`${BASE}/macros`, () => Response.json({ macros: [greetingMacro] })],
    [
      `${BASE}/conversations`,
      () => Response.json({ conversations: [conversation] }),
    ],
    [
      `${BASE}/agents`,
      () =>
        Response.json({
          agents: agents.map((agent) => ({
            ...agent,
            title: null,
            avatarUrl: null,
          })),
        }),
    ],
    [THREAD, () => Response.json({ conversation })],
    [`${BASE}/teams`, () => Response.json({ teams: [] })],
    [`${BASE}/labels`, () => Response.json({ labels: [] })],
    [
      `${THREAD}/messages`,
      () => Response.json({ messages: server.isBehind ? [] : server.messages }),
    ],
    [
      `${THREAD}/email-reply`,
      () => server.deskAnswers.shift()?.() ?? Response.json(server.desk),
    ],
  ]);

  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const read = method === "GET" ? reads.get(path) : undefined;

    if (read) {
      return await read();
    }

    if (path === `${THREAD}/email-reply` && method === "PATCH") {
      const saved = supportWriteBody(init);

      server.saves.push(saved);

      return await (server.saveAnswers.shift()?.() ??
        Response.json({
          draft: {
            id: saved.draftId,
            revision: Number(saved.revision) + 1,
            updatedAt: NOW,
          },
          review: server.review,
        }));
    }

    if (path === `${THREAD}/email-reply` && method === "POST") {
      server.sends.push(supportWriteBody(init));

      return await (server.sendAnswers.shift()?.() ?? take(server));
    }

    if (path === `${THREAD}/run-macro` && method === "POST") {
      return Response.json({
        result: {
          macroId: greetingMacro.id,
          conversationId: conversation.id,
          outcomes: [],
          ok: true,
        },
      });
    }

    server.unexpected.push(`${method} ${path}`);

    throw new Error("Unexpected request");
  });

  const inbox = (isOpen: boolean) => (
    <QueryProvider>
      <MCProvider
        initialState={createMCBootstrapState({
          userId: staff.id,
          email: staff.email,
          tenantId: "tenant-1",
          role: "staff",
        })}
      >
        <SupportFailureRecoveryProvider>
          <SupportFailureBanner returnFocus={returnFocus} />
          {hasTimeline ? (
            <SupportNowProvider>
              <ConversationTimeline conversationId={conversation.id} />
            </SupportNowProvider>
          ) : null}
          {isOpen ? <ConversationComposer conversation={conversation} /> : null}
        </SupportFailureRecoveryProvider>
      </MCProvider>
    </QueryProvider>
  );

  const view = render(inbox(true));

  opened.push(server);

  return {
    server,
    leave: () => {
      view.rerender(inbox(false));
    },
    comeBack: () => {
      view.rerender(inbox(true));
    },
  };
}

const opened: ReplyServer[] = [];
const returnFocus = vi.fn<() => void>();

async function openEditor() {
  const textbox = await screen.findByRole<HTMLElement & { editor?: Editor }>(
    "textbox",
    { name: "Reply message" },
  );

  const { editor } = textbox;
  assert(editor);

  return { editor, textbox };
}

async function write(text: string) {
  const opening = await openEditor();

  await act(async () => {
    opening.editor.commands.setContent(`<p>${text}</p>`);
  });

  return opening;
}

const button = (name: string) => screen.getByRole("button", { name });

async function press(name: string) {
  await waitFor(() => {
    expect(button(name).hasAttribute("disabled")).toBe(false);
  });
  button(name).focus();
  fireEvent.click(button(name));
}

const readAgain = () =>
  act(async () => {
    await Promise.all(
      [keys.replyDesk(conversation.id), keys.messages(conversation.id)].map(
        (queryKey) => getQueryClient().invalidateQueries({ queryKey }),
      ),
    );
  });

const typeOver = (editor: Editor, text: string) =>
  act(async () => {
    editor.commands.setContent(`<p>${text}</p>`);
  });

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);

beforeAll(() => {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
});

beforeEach(() => {
  getQueryClient().clear();
  opened.length = 0;
  returnFocus.mockClear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(toast, "success");
  vi.spyOn(toast, "error");
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => document.createElement("span").getClientRects(),
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  forgetSupportWrites();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  toast.dismiss();
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  assert.deepEqual(
    opened.flatMap(({ unexpected }) => unexpected),
    [],
  );
});

afterAll(() => {
  if (scrollIntoViewDescriptor) {
    Object.defineProperty(
      Element.prototype,
      "scrollIntoView",
      scrollIntoViewDescriptor,
    );
  } else {
    Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

describe("a Support reply by email", () => {
  it("says who gets it, who sends it and that others are left out", async () => {
    replyDesk({
      target: { ...target, to: "office@example.test", others: 2 },
    });
    await openEditor();

    expect(screen.getByText("office@example.test")).toBeTruthy();
    expect(screen.getByText("Mission Help <help@mission.test>")).toBeTruthy();
    expect(screen.getByText("Re: Receipt help")).toBeTruthy();
    expect(
      screen.getByText(
        /wrote from maria@example\.test and asks for answers at office@example\.test/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/2 other people were on this message/),
    ).toBeTruthy();
    expect(screen.queryByText(/not sent by email/)).toBeNull();
    expect(screen.queryByRole("button", { name: /attach/i })).toBeNull();
  });

  it("stores the words, then sends exactly what was stored, once", async () => {
    const { server } = replyDesk();
    const { editor } = await write("Your receipt is on its way.");
    await press("Send reply");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });

    expect(server.saves).toEqual([
      {
        draftId: server.sends[0]?.draftId,
        revision: 0,
        answersMessageId: "message-1",
        messagesSeen: 1,
        fingerprint: FINGERPRINT,
        body: wordsOf("Your receipt is on its way."),
        withSignature: true,
      },
    ]);
    expect(server.sends).toEqual([
      { draftId: server.saves[0]?.draftId, revision: 1, digest: DIGEST },
    ]);
    expect(editor.getText()).toBe("");
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
  });

  it("starts a new draft for the next reply", async () => {
    const { server } = replyDesk();
    await write("First answer.");
    await press("Send reply");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    await write("Second answer.");
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.saves[1]?.revision).toBe(0);
    expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
  });

  it("opens the person's own stored draft and saves over it", async () => {
    const draftId = crypto.randomUUID();

    const { server } = replyDesk({
      draft: {
        id: draftId,
        revision: 4,
        answersMessageId: "message-1",
        messagesSeen: 1,
        body: wordsOf("Half a thought"),
        withSignature: false,
        updatedAt: "2026-12-27T09:00:00.000Z",
      },
    });

    const { editor } = await openEditor();
    expect(editor.getText()).toBe("Half a thought");
    await write("A whole thought");
    await press("Save draft");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Draft saved. Only you can see it.",
      );
    });

    expect(server.saves).toMatchObject([
      { draftId, revision: 4, withSignature: false },
    ]);
    expect(server.sends).toEqual([]);
    expect(editor.getText()).toBe("A whole thought");
  });

  it("shows words it filled in before anything leaves", async () => {
    const { server } = replyDesk();
    server.review = { ...readyReview, hasFields: true };
    const { textbox } = await write("Dear {{donor.name}}");
    await press("Send reply");

    const dialog = await screen.findByRole("dialog", {
      name: "Check your reply",
    });

    const frame = within(dialog).getByTitle("The email as it will look");
    expect(frame.getAttribute("srcdoc")).toBe(readyReview.html);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(server.sends).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });
    expect(server.saves).toHaveLength(1);
  });

  it("sends nothing from a preview that was closed", async () => {
    const { server } = replyDesk();
    const { editor, textbox } = await write("Only looking.");
    await press("Preview");

    const dialog = await screen.findByRole("dialog", {
      name: "Preview of your reply",
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Back to writing" }),
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });

    expect(server.sends).toEqual([]);
    expect(editor.getText()).toBe("Only looking.");
  });

  it.each([
    ["the donor wrote again", "message-2"],
    ["a colleague answered", "message-1"],
  ])("stops when %s, until the person goes on", async (_name, messageId) => {
    const { server } = replyDesk();
    const { textbox } = await write("About your first message.");
    server.desk = {
      enabled: true,
      draft: null,
      target: { ...target, messageId, messagesSeen: 2 },
    };
    await readAgain();

    await expect(
      screen.findByText("There is a newer message"),
    ).resolves.toBeTruthy();
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    await press("Continue with this reply");
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });

    expect(server.saves).toMatchObject([
      { answersMessageId: messageId, messagesSeen: 2 },
    ]);
  });

  it("asks for a second look when the email changed since the first", async () => {
    const { server } = replyDesk();
    server.sendAnswers = [
      () => refusal("review_changed", "The email changed since you saw it."),
    ];
    await write("Thank you.");
    await press("Send reply");
    await expect(
      screen.findByText("The email changed since you saw it."),
    ).resolves.toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();

    server.review = { ...readyReview, digest: "b".repeat(64) };
    await press("Send reply");

    const dialog = await screen.findByRole("dialog", {
      name: "Check your reply",
    });

    expect(server.sends).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.sends[1]).toMatchObject({
      revision: 2,
      digest: "b".repeat(64),
    });
  });

  it("offers what another window stored instead of writing over it", async () => {
    const { server } = replyDesk();
    server.saveAnswers = [
      () => refusal("draft_changed", "This draft was changed elsewhere."),
    ];
    const { editor, textbox } = await write("My older words.");
    await press("Save draft");
    await screen.findByText("This draft was changed elsewhere.");
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    expect(editor.getText()).toBe("My older words.");

    const draftId = crypto.randomUUID();
    server.desk = {
      enabled: true,
      target,
      draft: {
        id: draftId,
        revision: 7,
        answersMessageId: "message-1",
        messagesSeen: 1,
        body: wordsOf("The newer words."),
        withSignature: true,
        updatedAt: "2026-12-27T09:30:00.000Z",
      },
    };
    await press("Load what is stored");
    await waitFor(() => {
      expect(editor.getText()).toBe("The newer words.");
      expect(document.activeElement).toBe(textbox);
    });
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toEqual([{ draftId, revision: 8, digest: DIGEST }]);
    });
  });

  it("keeps a reply that cannot go out as a draft and says why", async () => {
    const { server } = replyDesk({
      target: {
        ...target,
        problem: { code: "suppressed", message: "This address is blocked." },
      },
    });

    await write("A kind answer.");
    expect(screen.getByText("This address is blocked.")).toBeTruthy();
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    expect(button("Preview").hasAttribute("disabled")).toBe(true);
    await press("Save draft");
    await waitFor(() => {
      expect(server.saves).toHaveLength(1);
    });
    expect(server.sends).toEqual([]);
  });

  it("says what is missing in words that cannot be sent yet", async () => {
    const { server } = replyDesk();
    server.review = {
      ready: false,
      problem: { code: "field_unknown", message: "{{x.y}}: not a field." },
    };
    await write("Dear {{x.y}}");
    await press("Send reply");
    await expect(
      screen.findByText("{{x.y}}: not a field."),
    ).resolves.toBeTruthy();
    expect(server.sends).toEqual([]);
  });

  it("asks again for the same reply when the answer to a send was lost", async () => {
    const { server } = replyDesk();
    server.sendAnswers = [lost];
    const { editor } = await write("Sent once.");
    await press("Send reply");
    const retry = await screen.findByRole("button", { name: "Retry" });
    await waitFor(() => {
      expect(editor.isEditable).toBe(true);
    });
    await act(async () => {
      editor.commands.setContent("<p>Typed after it.</p>");
    });
    fireEvent.click(retry);
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });

    expect(server.sends[1]).toEqual(server.sends[0]);
    expect(server.saves).toHaveLength(1);
    expect(editor.getText()).toBe("Typed after it.");
  });

  it.each(["Send reply", "Preview"])(
    "uses the words of now when %s is tried again after a lost save",
    async (asked) => {
      const { server } = replyDesk();
      server.saveAnswers = [lost];
      server.review = { ...readyReview, hasFields: true };
      const { editor } = await write("Old words.");
      await press(asked);
      const retry = await screen.findByRole("button", { name: "Retry" });
      await waitFor(() => {
        expect(editor.isEditable).toBe(true);
      });
      await act(async () => {
        editor.commands.setContent("<p>New words.</p>");
      });
      fireEvent.click(retry);

      const dialog = await screen.findByRole("dialog");

      expect(server.saves).toMatchObject([
        { revision: 0, body: wordsOf("Old words.") },
        { revision: 0, body: wordsOf("Old words.") },
        { revision: 1, body: wordsOf("New words.") },
      ]);
      expect(server.sends).toEqual([]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Send reply" }),
      );
      await waitFor(() => {
        expect(server.sends).toMatchObject([{ revision: 2 }]);
      });
      expect(server.saves).toHaveLength(3);
    },
  );

  it("sends what the dialog shows and nothing else", async () => {
    const { server } = replyDesk();
    server.review = { ...readyReview, hasFields: true };
    server.sendAnswers = [lost];
    const { editor } = await write("Dear {{donor.name}}");
    await press("Send reply");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    await waitFor(() => {
      expect(editor.isEditable).toBe(true);
    });
    await act(async () => {
      editor.commands.setContent("<p>Something else.</p>");
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.saves).toHaveLength(1);
    expect(server.sends[1]).toEqual(server.sends[0]);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    expect(editor.getText()).toBe("Something else.");
  });

  it("says that nothing left when a retry needs a conversation that was closed", async () => {
    const { leave, server } = replyDesk();
    server.saveAnswers = [lost];
    server.review = { ...readyReview, hasFields: true };
    await write("Dear {{donor.name}}");
    await press("Send reply");
    const retry = await screen.findByRole("button", { name: "Retry" });
    leave();
    fireEvent.click(retry);

    await expect(
      screen.findByText(
        "This reply is not sent. Open its conversation to check it, then send it from there.",
      ),
    ).resolves.toBeTruthy();
    expect(server.sends).toEqual([]);
  });

  it("does not bring a reply back as a draft after it was sent", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();

    const { comeBack, leave, server } = replyDesk({
      draft: {
        id: crypto.randomUUID(),
        revision: 1,
        answersMessageId: "message-1",
        messagesSeen: 1,
        body: wordsOf("Sent while away."),
        withSignature: true,
        updatedAt: "2026-12-27T09:00:00.000Z",
      },
    });

    server.sendAnswers = [() => promise];
    await openEditor();
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    leave();
    await act(async () => {
      resolve(take(server));
      await promise;
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    server.deskAnswers = [() => Promise.withResolvers<Response>().promise];
    comeBack();

    const { editor } = await openEditor();

    expect(editor.getText()).toBe("");
  });

  it("looks again when the reason a reply had to wait is gone", async () => {
    const { server } = replyDesk();
    server.review = {
      ready: false,
      problem: { code: "field_empty", message: "{{agent.title}}: empty." },
    };
    await write("From {{agent.title}}");
    await press("Send reply");
    await screen.findByText("{{agent.title}}: empty.");
    server.review = readyReview;
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves).toHaveLength(2);
  });

  it.each(["the / menu", "a macro"])(
    "leaves every name from %s to the server",
    async (way) => {
      const { server } = replyDesk();
      server.review = { ...readyReview, hasFields: true };
      const { editor } = await openEditor();

      if (way === "a macro") {
        await press("Open macros");
        fireEvent.click(
          await screen.findByRole("option", { name: /Greet the donor/ }),
        );
      } else {
        await act(async () => {
          editor.commands.insertContent("/thanks");
        });
        fireEvent.click(
          await screen.findByRole("option", { name: /Thank you/ }),
        );
      }

      await waitFor(() => {
        expect(editor.getText()).toContain(GREETING);
      });
      await press("Send reply");
      await screen.findByRole("dialog", { name: "Check your reply" });

      const stored = JSON.stringify(server.saves);

      expect(stored).toContain(GREETING);
      expect(stored).not.toContain(AGENT.name);
      expect(stored).not.toContain(conversation.externalContactName);
      expect(server.sends).toEqual([]);
    },
  );

  it("shows where the email goes now, when that is not what the person saw", async () => {
    const { server } = replyDesk();
    server.review = {
      ...readyReview,
      changed: true,
      target: { ...destination, ...elsewhere },
    };
    await write("Thank you.");
    await press("Send reply");

    const check = () =>
      screen.findByRole("dialog", { name: "Check your reply" });

    const first = within(await check());

    expect(first.getByText(elsewhere.to)).toBeTruthy();
    expect(
      first.getByText("This email is not the one you saw before"),
    ).toBeTruthy();
    expect(first.queryByText("Some words were filled in for you")).toBeNull();

    fireEvent.click(first.getByRole("button", { name: "Back to writing" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await press("Send reply");

    const second = within(await check());

    expect(server.sends).toEqual([]);
    fireEvent.click(second.getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves).toHaveLength(1);
  });

  it("says which addresses the person had seen when the writing began", async () => {
    const { server } = replyDesk();
    await write("Thank you.");
    server.desk = {
      enabled: true,
      draft: null,
      target: { ...target, ...elsewhere },
    };
    await readAgain();
    await expect(screen.findByText(elsewhere.to)).resolves.toBeTruthy();
    await press("Save draft");

    await waitFor(() => {
      expect(server.saves).toMatchObject([{ fingerprint: FINGERPRINT }]);
    });
  });

  it.each([
    ["sent", "Sent"],
    ["sending", "Not confirmed yet"],
    ["failed", "Failed"],
    ["unknown", "Not known"],
  ] as const)(
    "takes a reply that is %s for sent, and shows how it stands",
    async (deliveryState, label) => {
      const { server } = replyDesk({ hasTimeline: true });
      server.sendAnswers = [() => take(server, deliveryState)];
      const { editor } = await write("One answer.");
      await press("Send reply");
      await expect(screen.findByText(label)).resolves.toBeTruthy();
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith(SENT);
      });

      expect(editor.getText()).toBe("");
      await typeOver(editor, "The next one.");
      await press("Save draft");
      await waitFor(() => {
        expect(server.saves).toHaveLength(2);
      });
      expect(server.saves[1]).toMatchObject({ revision: 0, messagesSeen: 2 });
      expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
      expect(server.sends).toHaveLength(1);
    },
  );

  describe("whose answer was lost after it was taken", () => {
    async function loseTheAnswer() {
      const { server } = replyDesk();

      server.sendAnswers = [
        () => {
          take(server);
          server.isBehind = true;

          return lost();
        },
      ];
      const { editor } = await write("Sent once.");
      await press("Send reply");
      await screen.findByText(NOT_CONFIRMED);
      await waitFor(() => {
        expect(editor.isEditable).toBe(true);
      });

      return {
        editor,
        server,
        seeTheMessage: () => {
          server.isBehind = false;

          return readAgain();
        },
      };
    }

    const settled = () =>
      waitFor(() => {
        expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
      });

    it("starts the next reply once the conversation shows it", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      expect(editor.getText()).toBe("Sent once.");
      button("Retry").focus();
      await seeTheMessage();
      await settled();
      expect(returnFocus).toHaveBeenCalledOnce();

      expect(editor.getText()).toBe("");
      expect(toast.success).toHaveBeenCalledWith(SENT);
      expect(screen.queryByText("There is a newer message")).toBeNull();
      expect(server.sends).toHaveLength(1);
    });

    it("keeps what was written since as the next reply", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      await seeTheMessage();
      await settled();

      expect(editor.getText()).toBe("And one thing more.");
      expect(screen.queryByText("There is a newer message")).toBeNull();
      await press("Send reply");
      await waitFor(() => {
        expect(server.sends).toHaveLength(2);
      });
      expect(server.saves[1]).toMatchObject({
        revision: 0,
        answersMessageId: "message-1",
        messagesSeen: 2,
        body: wordsOf("And one thing more."),
      });
      expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
    });

    it("still says that the donor wrote again meanwhile", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      server.desk = {
        enabled: true,
        draft: null,
        target: { ...target, messageId: "message-2", messagesSeen: 3 },
      };
      await seeTheMessage();
      await settled();

      await expect(
        screen.findByText("There is a newer message"),
      ).resolves.toBeTruthy();
      expect(editor.getText()).toBe("And one thing more.");
      expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    });

    it("keeps what was written since when the server names it first", async () => {
      const { editor, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      server.saveAnswers = [
        () => refusal("draft_sent", "This reply was already sent."),
      ];
      await press("Save draft");
      await expect(screen.findByText("Already sent")).resolves.toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Load what is stored" }),
      ).toBeNull();
      expect(editor.getText()).toBe("And one thing more.");

      await press("Save draft");
      await waitFor(() => {
        expect(server.saves).toHaveLength(3);
      });
      expect(server.saves[2]).toMatchObject({
        revision: 0,
        messagesSeen: 2,
        body: wordsOf("And one thing more."),
      });
      expect(server.saves[2]?.draftId).not.toBe(server.saves[0]?.draftId);
    });
  });

  it("keeps the words when another window sent this draft first", async () => {
    const draftId = crypto.randomUUID();

    const { server } = replyDesk({
      draft: {
        id: draftId,
        revision: 1,
        answersMessageId: "message-1",
        messagesSeen: 1,
        body: wordsOf("Sent from the other window."),
        withSignature: true,
        updatedAt: NOW,
      },
    });

    const { editor } = await write("Words that are only here.");
    server.saveAnswers = [
      () => {
        take(server, "sent", draftId);

        return refusal("draft_sent", "This reply was already sent.");
      },
    ];
    await press("Save draft");
    await press("Continue with this reply");
    expect(editor.getText()).toBe("Words that are only here.");
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves[1]).toMatchObject({ revision: 0, messagesSeen: 2 });
    expect(server.sends[0]?.draftId).not.toBe(draftId);
  });

  it("tells staff who are not agents before anything is asked", async () => {
    const { server } = replyDesk({ agents: [] });
    await write("Hello.");
    await press("Send reply");
    await press("Save draft");

    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith(SUPPORT_AGENT_SETUP_MESSAGE);
    expect(server.saves).toEqual([]);
  });

  it("does not guess the way out when it could not be read", async () => {
    replyDesk({ deskAnswers: [lost] });
    await screen.findByText("Reply could not be loaded");
    expect(screen.queryByRole("textbox", { name: "Reply message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record reply" })).toBeNull();
    fireEvent.click(button("Try again"));
    await openEditor();
    expect(button("Send reply")).toBeTruthy();
  });
});
