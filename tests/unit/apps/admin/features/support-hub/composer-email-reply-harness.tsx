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
} from "@testing-library/react";
import { toast } from "sonner";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  vi,
} from "vitest";
import type {
  SupportReplyDesk,
  SupportReplyReview,
} from "@asym/api/admin/support-hub/answers";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";

import { ConversationComposer } from "../../../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";
import { ConversationTimeline } from "../../../../../../apps/admin/features/support-hub/components/detail/ConversationTimeline";
import { SupportFailureBanner } from "../../../../../../apps/admin/features/support-hub/components/SupportFailureBanner";
import { SupportFailureRecoveryProvider } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { forgetSupportWrites } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { SupportNowProvider } from "../../../../../../apps/admin/features/support-hub/lib/now";
import type {
  SupportCannedResponse,
  SupportMacro,
  SupportMessage,
} from "../../../../../../apps/admin/features/support-hub/types";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";
import { supportConversation } from "./support-conversation";
import { supportWriteBody } from "./support-fixture";

export const staff = { id: "staff-user", email: "staff@example.test" };
export const conversation = { ...supportConversation, id: "conversation-1" };
export const BASE = "/api/admin/support";
export const THREAD = `${BASE}/conversations/${conversation.id}`;
export const DIGEST = "a".repeat(64);
export const FINGERPRINT = "f".repeat(64);

export const SENT =
  "Reply queued. Its delivery status is shown in the conversation.";

export const NOT_CONFIRMED = "Reply not confirmed";
export const NOW = "2026-12-27T10:00:00.000Z";

export type OpenDesk = Extract<SupportReplyDesk, { enabled: true }>;

export type ReadyReview = Extract<SupportReplyReview, { ready: true }>;

export const destination: ReadyReview["target"] = {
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

export const target: OpenDesk["target"] = { ...destination, problem: null };

export const elsewhere = {
  to: "office@example.test",
  fingerprint: "e".repeat(64),
};

export const readyReview: ReadyReview = {
  ready: true,
  digest: DIGEST,
  target: destination,
  html: "<p>As it will look</p>",
  hasFields: false,
  changed: false,
};

export const GREETING = "Dear {{donor.name}}, this is {{agent.name}}.";

export const greeting: SupportCannedResponse = {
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

export const greetingMacro: SupportMacro = {
  id: "macro-1",
  tenantId: "tenant-1",
  ownerAgentId: null,
  name: "Greet the donor",
  description: null,
  actions: [{ kind: "send_canned_response", cannedResponseId: greeting.id }],
  createdAt: NOW,
  updatedAt: NOW,
};

export const wordsOf = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

export function refusal(code: string, error: string) {
  return Response.json(
    { code, error },
    { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
  );
}

export const lost = () =>
  Response.json({ error: "Gateway timeout" }, { status: 502 });

export type Written = ReturnType<typeof supportWriteBody>;

export type Answers = (() => Promise<Response> | Response)[];

export interface ReplyServer {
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

export const AGENT = {
  id: "agent-1",
  email: staff.email,
  name: "Ana Internal",
};

export function take(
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

export function replyDesk({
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

export const opened: ReplyServer[] = [];
export const returnFocus = vi.fn<() => void>();

export async function openEditor() {
  const textbox = await screen.findByRole<HTMLElement & { editor?: Editor }>(
    "textbox",
    { name: "Reply message" },
  );

  const { editor } = textbox;
  assert(editor);

  return { editor, textbox };
}

export async function write(text: string) {
  const opening = await openEditor();

  await act(async () => {
    opening.editor.commands.setContent(`<p>${text}</p>`);
  });

  return opening;
}

export const button = (name: string) => screen.getByRole("button", { name });

export async function press(name: string) {
  await waitFor(() => {
    expect(button(name).hasAttribute("disabled")).toBe(false);
  });
  button(name).focus();
  fireEvent.click(button(name));
}

export const readAgain = () =>
  act(async () => {
    await Promise.all(
      [keys.replyDesk(conversation.id), keys.messages(conversation.id)].map(
        (queryKey) => getQueryClient().invalidateQueries({ queryKey }),
      ),
    );
  });

export const typeOver = (editor: Editor, text: string) =>
  act(async () => {
    editor.commands.setContent(`<p>${text}</p>`);
  });

export function emailReplyComposer() {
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
        observe = vi.fn<() => void>();
        unobserve = vi.fn<() => void>();
        disconnect = vi.fn<() => void>();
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
}
