// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import { setPlatform } from "@ui-sdk/core/testing";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) App regression test at the composer's public boundary.
import { ConversationComposer } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";
// eslint-disable-next-line no-restricted-imports -- AL-1967 The inbox's retry control shares the composer's recovery provider.
import { SupportFailureBanner } from "../../../../../../../apps/admin/features/support-hub/components/SupportFailureBanner";
// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) The composer reports failed sends through this provider, as in the inbox.
import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
// eslint-disable-next-line no-restricted-imports -- AL-2674 The list a held conversation write waits on is the inbox's own conversations read.
import { useSupportConversations } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversations";
// eslint-disable-next-line no-restricted-imports -- AL-2674 The thread the agent checks before Retry is the inbox's own messages read.
import { useSupportMessages } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-messages";
// eslint-disable-next-line no-restricted-imports -- AL-2674 A send whose outcome is unknown stays held across tests until it is forgotten.
import {
  forgetSupportWrites,
  SUPPORT_WRITE_HELD,
  useAssignSupportConversation,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../../packages/database/providers/query-provider";

// eslint-disable-next-line no-restricted-imports -- TODO(admin-ui-boundary-regression) Fixtures use the app's public wire-format types.
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";
import type { ReactNode } from "react";

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-canned-responses",
  () => ({ useSupportCannedResponses: () => ({ data: [] }) }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-agents",
  () => ({ useSupportAgents: () => ({ data: [] }) }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversation",
  () => ({ useSupportConversation: () => ({ data: undefined }) }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/lib/current-agent",
  () => ({ useCurrentSupportAgentId: () => "agent-1" }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/lib/activity-log",
  () => ({ logSupportActivity: vi.fn() }),
);
vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/macros/MacroLauncher",
  () => ({ MacroLauncher: () => null }),
);
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const conversation = {
  id: "conversation-1",
  externalContactName: "Maria",
  externalContactEmail: "maria@example.test",
} as SupportConversation;

/**
 * jsdom keeps focus on an element that stops being focusable; a browser
 * drops it to <body>. Records each drop so a test can say it never happened.
 */
function dropFocusLikeABrowser() {
  const drops: string[] = [];
  const observer = new MutationObserver(() => {
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement) || focused === document.body) return;
    const unfocusable =
      focused.matches(":disabled") ||
      (focused.getAttribute("contenteditable") === "false" &&
        !focused.hasAttribute("tabindex"));
    if (!unfocusable) return;
    drops.push(
      focused.getAttribute("aria-label") ?? focused.textContent ?? "element",
    );
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute("tabindex");
  });
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "contenteditable"],
  });
  return { drops, stop: () => observer.disconnect() };
}

const UNKNOWN_CHANGE =
  "The change may have been made, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";
const MESSAGES_PATH =
  "/api/admin/support/conversations/conversation-1/messages";

function holdRequests() {
  const waiting: Array<(response: Response) => void> = [];
  const fetchMock = vi.fn(
    (_path: string, _init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        waiting.push(resolve);
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    respond: (status: number, body: unknown) =>
      act(async () =>
        waiting.shift()?.(
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json" },
          }),
        ),
      ),
  };
}

function renderComposer(beside?: ReactNode) {
  return render(
    <QueryProvider>
      <SupportFailureRecoveryProvider>
        <SupportFailureBanner />
        {beside}
        <ConversationComposer conversation={conversation} />
        <button type="button">Next conversation</button>
      </SupportFailureRecoveryProvider>
    </QueryProvider>,
  );
}

function ThreadProbe() {
  const thread = useSupportMessages(conversation.id);
  return (
    <section aria-label="Thread">
      {thread.data.map((message) => (
        <p key={message.id}>{message.body.text}</p>
      ))}
      <button type="button" onClick={() => void thread.refetch()}>
        Reload thread
      </button>
    </section>
  );
}

const AT = "2026-01-01T00:00:00.000Z";

function threadMessage(id: string, text: string) {
  return {
    id,
    tenantId: "tenant-1",
    conversationId: conversation.id,
    type: "email",
    direction: "outbound",
    isPrivate: false,
    deliveryState: "queued",
    author: {
      id: "agent-1",
      role: "agent",
      name: "Agent",
      email: null,
      avatarUrl: null,
    },
    body: { json: null, html: `<p>${text}</p>`, text },
    attachments: [],
    emailHeaders: null,
    outboundSendLogId: null,
    inboundEmailId: null,
    postedAt: AT,
    createdAt: AT,
    updatedAt: AT,
  };
}

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Plan = (() => Response) | "wait";

function planRequests(reads: Plan[], sends: Plan[]) {
  const waiting: Array<(response: Response) => void> = [];
  const take = (plans: Plan[]) => {
    const plan = plans.shift() ?? "wait";
    return plan === "wait"
      ? new Promise<Response>((resolve) => {
          waiting.push(resolve);
        })
      : Promise.resolve(plan());
  };
  const fetchMock = vi.fn((_path: string, init?: RequestInit) =>
    take(init?.method === "POST" ? sends : reads),
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    fetchMock,
    sends: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method === "POST"),
    reads: () =>
      fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST"),
    answerWaiting: (index: number, response: Response) =>
      act(async () => waiting[index]?.(response)),
  };
}

const EARLIER = "Earlier reply.";
const REPLY = "Thanks for your gift.";

async function sendReplyFrom(requests: ReturnType<typeof planRequests>) {
  const { editor } = await focusedEditorWith(
    "Reply message",
    `<p>${REPLY}</p>`,
  );
  const send = screen.getByRole("button", {
    name: "Send reply to donor",
    exact: true,
  });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  fireEvent.click(send);
  await waitFor(() => expect(requests.sends()).toHaveLength(1));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(UNKNOWN_CHANGE));
  await waitFor(() => expect(editor.isEditable).toBe(true));
  return screen.findByRole("button", { name: "Retry" });
}

/** Tiptap moves focus a frame after it is asked to. */
const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );

/** The editor behind the named textbox, holding text and focused at its end. */
async function focusedEditorWith(name: string, html: string) {
  const textbox = await screen.findByRole("textbox", { name });
  // Tiptap keeps its editor on the editor element for tests.
  const editor = (textbox as HTMLElement & { editor?: Editor }).editor;
  if (!editor) throw new Error(`No editor behind ${name}`);
  await act(async () => {
    editor.commands.setContent(html);
    editor.commands.focus("end");
  });
  await waitFor(() => expect(document.activeElement).toBe(textbox));
  await nextFrame();
  return { textbox, editor };
}

let browserFocus: ReturnType<typeof dropFocusLikeABrowser> | null = null;

beforeEach(() => {
  setPlatform("other");
  getQueryClient().clear();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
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
  browserFocus?.stop();
  browserFocus = null;
  cleanup();
  getQueryClient().clear();
  forgetSupportWrites();
  vi.unstubAllGlobals();
});

const modes = [
  {
    tab: "Reply",
    textbox: "Reply message",
    send: "Send reply to donor",
    sending: "Sending reply to donor",
    done: "Reply queued.",
  },
  {
    tab: "Internal note",
    textbox: "Internal note",
    send: "Add internal note",
    sending: "Saving internal note",
    done: "Internal note added.",
  },
] as const;
const triggers = ["Ctrl+Enter", "the Send button"] as const;
const cases = modes.flatMap((mode) =>
  triggers.flatMap((trigger) =>
    (["success", "failure"] as const).map((outcome) => ({
      ...mode,
      trigger,
      outcome,
    })),
  ),
);

/** Opens the mode's editor with a draft and starts a held send from it. */
async function startSend(
  mode: (typeof modes)[number],
  trigger: (typeof triggers)[number],
) {
  const requests = holdRequests();
  renderComposer();
  if (mode.tab !== "Reply") {
    fireEvent.click(screen.getByRole("tab", { name: mode.tab }), {
      detail: 1,
    });
  }
  const { textbox, editor } = await focusedEditorWith(
    mode.textbox,
    "<p>Thanks for your gift.</p>",
  );
  const send = screen.getByRole("button", { name: mode.send, exact: true });
  await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
  browserFocus = dropFocusLikeABrowser();

  if (trigger === "Ctrl+Enter") {
    fireEvent.keyDown(editor.view.dom, {
      key: "Enter",
      code: "Enter",
      ctrlKey: true,
    });
  } else {
    send.focus();
    fireEvent.click(send);
  }

  await waitFor(() => expect(requests.fetchMock).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: mode.sending, exact: true }),
    ).toBe(send),
  );
  // The editor is read-only for the whole send.
  await waitFor(() => expect(editor.isEditable).toBe(false));
  await act(async () => undefined);
  return { requests, textbox, editor, send, focus: browserFocus };
}

describe("Support composer focus through a send", () => {
  it("holds a reply whose send may have been made until the thread is read again, then retries the same reply without losing work typed after it", async () => {
    const { requests, editor } = await startSend(modes[0], "the Send button");
    await requests.respond(502, { error: "Mail server unavailable." });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(UNKNOWN_CHANGE),
    );
    expect(toast.error).not.toHaveBeenCalledWith("Mail server unavailable.");
    const retry = await screen.findByRole("button", { name: "Retry" });
    const banner = screen.getByRole("status").textContent;
    expect(banner).toContain("Reply not confirmed");
    expect(banner).not.toContain("Reply failed");
    await waitFor(() => expect(editor.isEditable).toBe(true));
    await waitFor(() => expect(requests.fetchMock).toHaveBeenCalledTimes(2));
    expect(requests.fetchMock.mock.calls[1]?.[0]).toBe(MESSAGES_PATH);
    await act(async () => {
      editor.commands.setContent(
        "<p>Keep the revised receipt instructions.</p>",
      );
    });

    fireEvent.click(retry);
    await waitFor(() => expect(requests.fetchMock).toHaveBeenCalledTimes(3));
    const paths = () => requests.fetchMock.mock.calls.map(([path]) => path);
    expect(paths().slice(1)).toEqual([MESSAGES_PATH, MESSAGES_PATH]);
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain(
        SUPPORT_WRITE_HELD,
      ),
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Reply not confirmed",
    );

    await requests.respond(200, { messages: [] });
    await requests.respond(200, { messages: [] });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(paths().filter((path) => path !== MESSAGES_PATH)).toHaveLength(2),
    );
    const sends = requests.fetchMock.mock.calls.filter(
      ([path]) => path !== MESSAGES_PATH,
    );
    expect(sends[1]?.[1]?.body).toBe(sends[0]?.[1]?.body);
    await requests.respond(200, {
      message: { id: "message-1", conversationId: conversation.id },
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    expect(editor.getText()).toBe("Keep the revised receipt instructions.");
  });

  it("shows the reply a lost send made in the thread before Retry can send it again (red: the hold ended while the thread still showed the old messages)", async () => {
    const requests = planRequests(
      [
        () => answer(200, { messages: [threadMessage("message-0", EARLIER)] }),
        () =>
          answer(200, {
            messages: [
              threadMessage("message-0", EARLIER),
              threadMessage("message-1", REPLY),
            ],
          }),
      ],
      [
        () => answer(502, { error: "Mail server unavailable." }),
        () =>
          answer(200, {
            message: { id: "message-2", conversationId: conversation.id },
          }),
      ],
    );
    renderComposer(<ThreadProbe />);
    const thread = within(
      await screen.findByRole("region", { name: "Thread" }),
    );
    await thread.findByText(EARLIER);

    const retry = await sendReplyFrom(requests);
    expect(await thread.findByText(REPLY)).toBeTruthy();
    fireEvent.click(retry);
    await waitFor(() => expect(requests.sends()).toHaveLength(2));
  });

  it("a Retry pressed while the reply is held sends nothing and takes no newer hold, so the read already begun after the send releases it (red: only a read after the Retry could)", async () => {
    const requests = planRequests(
      [],
      [
        () => answer(502, { error: "Mail server unavailable." }),
        () =>
          answer(200, {
            message: { id: "message-2", conversationId: conversation.id },
          }),
      ],
    );
    renderComposer();
    const retry = await sendReplyFrom(requests);
    await waitFor(() => expect(requests.reads()).toHaveLength(1));

    fireEvent.click(retry);
    await waitFor(() => expect(requests.reads()).toHaveLength(2));
    expect(requests.sends()).toHaveLength(1);

    await requests.answerWaiting(0, answer(200, { messages: [] }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(requests.sends()).toHaveLength(2));
  });

  it("an ordinary read of the thread, begun after the send, releases the held reply when the reread for it failed (red: only the reread could)", async () => {
    const requests = planRequests(
      [
        () => answer(200, { messages: [threadMessage("message-0", EARLIER)] }),
        () => answer(503, { error: "Unavailable." }),
        () =>
          answer(200, {
            messages: [
              threadMessage("message-0", EARLIER),
              threadMessage("message-1", REPLY),
            ],
          }),
        () =>
          answer(200, {
            messages: [
              threadMessage("message-0", EARLIER),
              threadMessage("message-1", REPLY),
            ],
          }),
      ],
      [
        () => answer(502, { error: "Mail server unavailable." }),
        () =>
          answer(200, {
            message: { id: "message-2", conversationId: conversation.id },
          }),
      ],
    );
    renderComposer(<ThreadProbe />);
    const thread = within(
      await screen.findByRole("region", { name: "Thread" }),
    );
    await thread.findByText(EARLIER);
    await sendReplyFrom(requests);
    await waitFor(() => expect(requests.reads().length).toBeGreaterThan(1));

    fireEvent.click(thread.getByRole("button", { name: "Reload thread" }));
    expect(await thread.findByText(REPLY)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(requests.sends()).toHaveLength(2));
  });

  it("keeps a failed note's Retry when it is pressed while another send is still in flight, until a send actually succeeds (red: the banner closed though nothing was retried)", async () => {
    const requests = planRequests(
      [],
      [
        () =>
          new Response(
            JSON.stringify({ error: "This conversation is closed." }),
            {
              status: 409,
              headers: {
                "content-type": "application/json",
                [ROUTE_REFUSAL_HEADER]: "1",
              },
            },
          ),
        "wait",
      ],
    );
    renderComposer();
    fireEvent.click(screen.getByRole("tab", { name: "Internal note" }), {
      detail: 1,
    });
    await focusedEditorWith("Internal note", "<p>Called the donor.</p>");
    const send = screen.getByRole("button", {
      name: "Add internal note",
      exact: true,
    });
    await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
    fireEvent.click(send);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("This conversation is closed."),
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText("Internal note failed")).toBeTruthy();

    await waitFor(() => expect(send.hasAttribute("disabled")).toBe(false));
    fireEvent.click(send);
    await waitFor(() => expect(requests.sends()).toHaveLength(2));

    fireEvent.click(retry);
    await act(async () => undefined);
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    expect(screen.getByText("Internal note failed")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
    expect(requests.sends()).toHaveLength(2);

    await requests.answerWaiting(
      0,
      answer(200, {
        message: {
          id: "message-1",
          conversationId: conversation.id,
          deliveryState: "delivered",
        },
      }),
    );
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Internal note added."),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
  });

  it.each(cases)(
    "$tab by $trigger keeps focus in the composer and returns it to the editor after $outcome",
    async (testCase) => {
      const { requests, textbox, editor, send, focus } = await startSend(
        testCase,
        testCase.trigger,
      );
      const composer = screen.getByRole("group", {
        name: "Conversation composer",
      });

      // Pending: focus waits on the busy Send it pressed, or on the composer
      // when the shortcut came from the now read-only editor.
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(
        testCase.trigger === "Ctrl+Enter" ? composer : send,
      );

      if (testCase.outcome === "success") {
        await requests.respond(200, {
          message: {
            id: "message-1",
            conversationId: conversation.id,
            deliveryState: testCase.tab === "Reply" ? "queued" : "delivered",
          },
        });
        await waitFor(() =>
          expect(toast.success).toHaveBeenCalledWith(testCase.done),
        );
        await waitFor(() => expect(editor.getText()).toBe(""));
      } else {
        await requests.respond(502, { error: "Mail server unavailable." });
        await waitFor(() =>
          expect(toast.error).toHaveBeenCalledWith(UNKNOWN_CHANGE),
        );
        expect(editor.getText()).toBe("Thanks for your gift.");
      }

      // Ready for the next message (or to fix and resend the kept draft).
      await waitFor(() => expect(document.activeElement).toBe(textbox));
      expect(editor.isEditable).toBe(true);
      expect(focus.drops).toEqual([]);
    },
  );

  it("returns focus to the editor after a saved draft", async () => {
    const requests = holdRequests();
    renderComposer();
    const { textbox, editor } = await focusedEditorWith(
      "Reply message",
      "<p>Half a reply.</p>",
    );
    const draft = screen.getByRole("button", { name: "Save draft" });
    browserFocus = dropFocusLikeABrowser();
    draft.focus();
    fireEvent.click(draft);
    await waitFor(() => expect(draft.getAttribute("aria-busy")).toBe("true"));
    await waitFor(() => expect(editor.isEditable).toBe(false));
    await act(async () => undefined);
    expect(document.activeElement).toBe(draft);

    await requests.respond(200, {
      message: { id: "draft-1", conversationId: conversation.id },
    });
    await waitFor(() => expect(editor.getText()).toBe(""));
    await waitFor(() => expect(document.activeElement).toBe(textbox));
    expect(browserFocus.drops).toEqual([]);
  });

  it("leaves focus the agent moved out of the composer during the send", async () => {
    const { requests, editor } = await startSend(modes[0], "Ctrl+Enter");
    const elsewhere = screen.getByRole("button", { name: "Next conversation" });
    elsewhere.focus();

    await requests.respond(200, {
      message: { id: "message-1", conversationId: conversation.id },
    });
    await waitFor(() => expect(editor.isEditable).toBe(true));
    await nextFrame();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("does not take focus for a send started outside the composer", async () => {
    const requests = holdRequests();
    renderComposer();
    const { editor } = await focusedEditorWith(
      "Reply message",
      "<p>Thanks for your gift.</p>",
    );
    const send = screen.getByRole("button", {
      name: "Send reply to donor",
      exact: true,
    });
    const elsewhere = screen.getByRole("button", { name: "Next conversation" });
    elsewhere.focus();
    // A pointer press that does not move focus (Safari) starts the send.
    fireEvent.click(send);
    await waitFor(() => expect(editor.isEditable).toBe(false));

    await requests.respond(200, {
      message: { id: "message-1", conversationId: conversation.id },
    });
    await waitFor(() => expect(editor.isEditable).toBe(true));
    await nextFrame();
    expect(document.activeElement).toBe(elsewhere);
  });
});

const LIST = "GET /api/admin/support/conversations";
const DETAIL = "GET /api/admin/support/conversations/conversation-1";
const ASSIGN = "PATCH /api/admin/support/conversations/conversation-1/assign";

function holdByRequest() {
  const waiting = new Map<string, Array<(response: Response) => void>>();
  const fetchMock = vi.fn(
    (path: string, init?: RequestInit) =>
      new Promise<Response>((resolve) => {
        const key = `${init?.method ?? "GET"} ${path}`;
        waiting.set(key, [...(waiting.get(key) ?? []), resolve]);
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return {
    count: (key: string) =>
      fetchMock.mock.calls.filter(
        ([path, init]) => `${init?.method ?? "GET"} ${path}` === key,
      ).length,
    answerLatest: (key: string, status: number, body: unknown) =>
      act(async () => waiting.get(key)?.pop()?.(answer(status, body))),
    signalOf: (key: string) =>
      fetchMock.mock.calls
        .filter(([path, init]) => `${init?.method ?? "GET"} ${path}` === key)
        .at(-1)?.[1]?.signal,
  };
}

const { useSupportConversation: useOpenConversation } = await vi.importActual<{
  useSupportConversation: (conversationId: string) => unknown;
}>(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversation",
);

const storedConversation = {
  id: conversation.id,
  tenantId: "tenant-1",
  inboxId: "inbox-1",
  subject: "",
  status: "open",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactEmail: "maria@example.test",
  externalContactName: "Maria",
  contact: null,
  labels: [],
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

function ConversationViews() {
  useSupportConversations();
  useOpenConversation(conversation.id);
  const assign = useAssignSupportConversation();
  return (
    <button
      type="button"
      onClick={() =>
        assign.mutate({
          conversationId: conversation.id,
          assigneeAgentId: null,
          reason: "round_robin",
        })
      }
    >
      Assign by round robin
    </button>
  );
}

function OpenConversation() {
  useOpenConversation(conversation.id);
  return null;
}

function ListWithClosableConversation({ open }: { open: boolean }) {
  useSupportConversations();
  const assign = useAssignSupportConversation();
  return (
    <>
      {open ? <OpenConversation /> : null}
      <button
        type="button"
        onClick={() =>
          assign.mutate({
            conversationId: conversation.id,
            assigneeAgentId: null,
            reason: "round_robin",
          })
        }
      >
        Assign by round robin
      </button>
    </>
  );
}

function renderClosable(open: boolean) {
  const view = render(
    <QueryProvider>
      <ListWithClosableConversation open={open} />
    </QueryProvider>,
  );
  return {
    view,
    setOpen: (next: boolean) =>
      view.rerender(
        <QueryProvider>
          <ListWithClosableConversation open={next} />
        </QueryProvider>,
      ),
  };
}

const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe("Support Hub holds over more than one view", () => {
  it("keeps a lost conversation write held until every view of it on screen is read again (red: the list alone released it while the open conversation still showed the old assignee)", async () => {
    const requests = holdByRequest();
    render(
      <QueryProvider>
        <ConversationViews />
      </QueryProvider>,
    );
    await waitFor(() => expect(requests.count(DETAIL)).toBe(1));
    await waitFor(() => expect(requests.count(LIST)).toBe(1));
    const shown = { conversations: [storedConversation] };
    await requests.answerLatest(LIST, 200, shown);
    await requests.answerLatest(DETAIL, 200, {
      conversation: storedConversation,
    });
    const assign = screen.getByRole("button", {
      name: "Assign by round robin",
    });

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(1));
    await requests.answerLatest(ASSIGN, 502, { error: "Unavailable." });
    await waitFor(() => expect(requests.count(DETAIL)).toBe(2));
    expect(requests.count(LIST)).toBe(2);
    await requests.answerLatest(LIST, 200, shown);
    await settle();

    fireEvent.click(assign);
    await settle();
    expect(requests.count(ASSIGN)).toBe(1);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(3));

    await requests.answerLatest(DETAIL, 200, {
      conversation: storedConversation,
    });
    await settle();
    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(2));
  });

  it("lets the list's read release a lost write when the conversation was closed after it was read, and reads that conversation afresh when it opens again (red: the closed conversation's old answer kept the write held until it was read too)", async () => {
    const requests = holdByRequest();
    const { setOpen } = renderClosable(true);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(1));
    await waitFor(() => expect(requests.count(LIST)).toBe(1));
    const shown = { conversations: [storedConversation] };
    await requests.answerLatest(LIST, 200, shown);
    await requests.answerLatest(DETAIL, 200, {
      conversation: storedConversation,
    });
    setOpen(false);
    await settle();
    const assign = screen.getByRole("button", {
      name: "Assign by round robin",
    });

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(1));
    await requests.answerLatest(ASSIGN, 502, { error: "Unavailable." });
    await waitFor(() => expect(requests.count(LIST)).toBe(2));
    await settle();
    expect(requests.count(DETAIL)).toBe(1);
    await requests.answerLatest(LIST, 200, shown);
    await settle();

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(2));

    setOpen(true);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(2));
  });

  it("aborts a conversation's first read when it closes, and keeps a lost write held while a conversation opened during the reread shows no answer read after the write (red: the first read went on after closing, and the list alone released the write)", async () => {
    const requests = holdByRequest();
    const { setOpen } = renderClosable(true);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(1));
    await waitFor(() => expect(requests.count(LIST)).toBe(1));
    const shown = { conversations: [storedConversation] };
    await requests.answerLatest(LIST, 200, shown);
    setOpen(false);
    await settle();
    expect(requests.signalOf(DETAIL)?.aborted).toBe(true);
    const assign = screen.getByRole("button", {
      name: "Assign by round robin",
    });

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(1));
    await requests.answerLatest(ASSIGN, 502, { error: "Unavailable." });
    await waitFor(() => expect(requests.count(LIST)).toBe(2));
    setOpen(true);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(2));
    await requests.answerLatest(LIST, 200, shown);
    await settle();
    fireEvent.click(assign);
    await settle();
    expect(requests.count(ASSIGN)).toBe(1);

    await requests.answerLatest(DETAIL, 200, {
      conversation: storedConversation,
    });
    await settle();
    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(2));
  });

  it("releases a lost write on the list's answer read after it when the open conversation closes before its own reread answers (red: the closed conversation's cancelled read kept the write held until the list was read again)", async () => {
    const requests = holdByRequest();
    const { setOpen } = renderClosable(true);
    await waitFor(() => expect(requests.count(DETAIL)).toBe(1));
    await waitFor(() => expect(requests.count(LIST)).toBe(1));
    const shown = { conversations: [storedConversation] };
    await requests.answerLatest(LIST, 200, shown);
    await requests.answerLatest(DETAIL, 200, {
      conversation: storedConversation,
    });
    const assign = screen.getByRole("button", {
      name: "Assign by round robin",
    });

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(1));
    await requests.answerLatest(ASSIGN, 502, { error: "Unavailable." });
    await waitFor(() => expect(requests.count(DETAIL)).toBe(2));
    expect(requests.count(LIST)).toBe(2);
    await requests.answerLatest(LIST, 200, shown);
    await settle();
    setOpen(false);
    await settle();
    await settle();
    expect(requests.signalOf(DETAIL)?.aborted).toBe(true);

    fireEvent.click(assign);
    await waitFor(() => expect(requests.count(ASSIGN)).toBe(2));
  });
});
