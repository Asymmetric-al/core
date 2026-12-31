// @vitest-environment jsdom

import type { SupportAssignee } from "../../../../../../../apps/admin/features/support-hub/types";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { z } from "zod";
import { getQueryClient } from "../../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../../packages/database/providers/query-provider";

const loadComposerModules = async () => ({
  actions:
    await import("../../../../../../../apps/admin/features/support-hub/components/detail/composer/ComposerActions"),
  composer:
    await import("../../../../../../../apps/admin/features/support-hub/components/detail/composer/use-conversation-composer"),
  recovery:
    await import("../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery"),
});

type ComposerModules = Awaited<ReturnType<typeof loadComposerModules>>;

let agents: SupportAssignee[] = [];

let ComposerActions: ComposerModules["actions"]["ComposerActions"];
let useConversationComposer: ComposerModules["composer"]["useConversationComposer"];
let SupportFailureRecoveryProvider: ComposerModules["recovery"]["SupportFailureRecoveryProvider"];

beforeAll(async () => {
  const { actions, composer, recovery } = await loadComposerModules();
  ComposerActions = actions.ComposerActions;
  useConversationComposer = composer.useConversationComposer;
  SupportFailureRecoveryProvider = recovery.SupportFailureRecoveryProvider;
});

function ComposerSession({ children }: { children: React.ReactNode }) {
  return (
    <QueryProvider>
      <MCProvider
        initialState={createMCBootstrapState({
          role: "staff",
          tenantId: "tenant-1",
          userId: "agent-1",
          email: "current@example.test",
        })}
      >
        {children}
      </MCProvider>
    </QueryProvider>
  );
}

function serveComposer(
  write: (path: string, init: RequestInit) => Promise<Response>,
) {
  getQueryClient().setQueryData(keys.agents, agents);
  getQueryClient().setQueryData(keys.replyDesk("conversation-1"), {
    enabled: false,
  });
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const method = init.method ?? "GET";

    if (method === "GET" && path === "/api/auth/session") {
      return Response.json({
        user: { id: "agent-1", email: "current@example.test" },
      });
    }

    if (method === "GET" && path === "/api/admin/support/agents") {
      return Response.json({ agents });
    }

    if (
      method === "GET" &&
      path === "/api/admin/support/conversations/conversation-1/email-reply"
    ) {
      return Response.json({ enabled: false });
    }

    if (
      method === "GET" &&
      path === "/api/admin/support/conversations/conversation-1"
    ) {
      return Response.json(
        { error: "Conversation unavailable" },
        { status: 404 },
      );
    }

    if (
      method === "POST" &&
      (path === "/api/admin/support/conversations/conversation-1/replies" ||
        path === "/api/admin/support/conversations/conversation-1/notes")
    ) {
      return await write(path, init);
    }

    unexpected = new Error(`Unexpected request: ${path}`);

    throw unexpected;
  });
}

const actions: Promise<void>[] = [];

beforeEach(() => {
  getQueryClient().clear();
  agents = [];
  actions.length = 0;
});

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("ComposerActions a11y / mode switch", () => {
  it("uses the Reply send label when mode is 'reply'", () => {
    render(
      <ComposerActions
        mode="reply"
        isPending={false}
        pendingAction={null}
        isDirty
        onSend={() => undefined}
        onSaveDraft={() => undefined}
      />,
    );
    expect(
      screen.getByRole("button", { name: /^Record reply$/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Save draft/i })).toBeTruthy();
  });

  it("uses the Note send label when mode is 'note'", () => {
    render(
      <ComposerActions
        mode="note"
        isPending={false}
        pendingAction={null}
        isDirty
        onSend={() => undefined}
        onSaveDraft={() => undefined}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Add internal note/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Save draft/i })).toBeNull();
  });

  it("disables + announces busy when isPending is true", () => {
    const onSend = vi.fn<() => void>();
    render(
      <ComposerActions
        mode="reply"
        isPending
        pendingAction="send"
        isDirty
        onSend={onSend}
        onSaveDraft={() => undefined}
      />,
    );

    const sendButton = screen.getByRole<HTMLButtonElement>("button", {
      name: /^Recording reply$/i,
    });

    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-disabled")).toBe("true");
    const draft = screen.getByRole("button", { name: "Save draft" });
    expect(draft.hasAttribute("disabled")).toBe(true);
    expect(draft.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(sendButton);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("disables Send when the body is empty", () => {
    render(
      <ComposerActions
        mode="reply"
        isPending={false}
        pendingAction={null}
        isDirty={false}
        onSend={() => undefined}
        onSaveDraft={() => undefined}
      />,
    );

    const sendButton = screen.getByRole<HTMLButtonElement>("button", {
      name: /^Record reply$/i,
    });

    expect(sendButton.disabled).toBe(true);
  });
});

async function expectWhilePending(check: () => void) {
  await Promise.race([
    waitFor(check),
    Promise.all(actions).then(() => {
      throw new Error(
        "The held composer action finished before the request was released",
      );
    }),
  ]);
}

function ComposerHarness({
  assignedAgent = false,
}: {
  assignedAgent?: boolean;
}) {
  const composer = useConversationComposer({
    conversationId: "conversation-1",
    agentId: "agent-1",
    agent: assignedAgent
      ? {
          id: "agent-2",
          name: "Other agent",
          email: "other@example.test",
          title: null,
          avatarUrl: null,
        }
      : null,
  });

  return (
    <>
      <button type="button" onClick={() => composer.setMode("note")}>
        Use internal note
      </button>
      <button
        type="button"
        onClick={() => {
          actions.push(composer.send(), composer.send());
        }}
      >
        Send twice
      </button>
      <label htmlFor="composer-body">Composer body</label>
      <input
        id="composer-body"
        value={composer.value}
        onChange={(event) => composer.setValue(event.target.value)}
        disabled={composer.isPending}
      />
      <ComposerActions
        mode={composer.mode}
        isPending={composer.isPending}
        pendingAction={composer.pendingAction}
        isDirty={composer.isDirty}
        onSend={() => {
          actions.push(composer.send());
        }}
        onSaveDraft={() => {
          actions.push(composer.saveDraft());
        }}
        onCancel={composer.reset}
      />
    </>
  );
}

const documentBody = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "A held response" }] },
  ],
};

const bodyJson = JSON.stringify(documentBody);

describe("Composer initiating action through the real mutation hooks", () => {
  it("signs with the author rather than the conversation assignee", async () => {
    agents = [
      {
        id: "agent-1",
        name: "Current agent",
        email: "current@example.test",
        title: null,
        avatarUrl: null,
      },
    ];

    const fetchMock = vi.fn(
      (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Promise<Response>(() => {}),
    );

    serveComposer(fetchMock);
    render(
      <ComposerSession>
        <SupportFailureRecoveryProvider>
          <ComposerHarness assignedAgent />
        </SupportFailureRecoveryProvider>
      </ComposerSession>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Composer body" }), {
      target: { value: bodyJson },
    });
    fireEvent.click(screen.getByRole("button", { name: "Record reply" }));
    await expectWhilePending(() => expect(fetchMock).toHaveBeenCalledOnce());
    const body = fetchMock.mock.calls[0]?.[1]?.body;

    const request = z
      .object({ payload: z.object({ text: z.string() }) })
      .parse(JSON.parse(z.string().parse(body)));

    expect(request.payload.text).toContain("Current agent");
    expect(request.payload.text).not.toContain("Other agent");
  });

  it("starts only one mutation when send is invoked twice in one event", async () => {
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    serveComposer(fetchMock);
    render(
      <ComposerSession>
        <SupportFailureRecoveryProvider>
          <ComposerHarness />
        </SupportFailureRecoveryProvider>
      </ComposerSession>,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Composer body" }), {
      target: { value: bodyJson },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send twice" }));
    await expectWhilePending(() =>
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        "/api/admin/support/conversations/conversation-1/replies",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });

  it.each([
    {
      mode: "reply",
      initial: "Record reply",
      pending: "Recording reply",
      peers: ["Save draft"],
      mutationMode: "send",
      endpoint: "replies",
    },
    {
      mode: "reply",
      initial: "Save draft",
      pending: "Saving draft",
      peers: ["Record reply"],
      mutationMode: "draft",
      endpoint: "replies",
    },
    {
      mode: "note",
      initial: "Add internal note",
      pending: "Saving internal note",
      peers: [],
      mutationMode: null,
      endpoint: "notes",
    },
  ])(
    "keeps only $initial focusable and preserves its payload/reset",
    async ({ mode, initial, pending, peers, mutationMode, endpoint }) => {
      const { promise: held, resolve: finish } =
        Promise.withResolvers<Response>();

      const fetchMock = vi.fn(
        (_input: RequestInfo | URL, _init?: RequestInit) => held,
      );

      serveComposer(fetchMock);
      render(
        <ComposerSession>
          <SupportFailureRecoveryProvider>
            <ComposerHarness />
          </SupportFailureRecoveryProvider>
        </ComposerSession>,
      );

      if (mode === "note") {
        fireEvent.click(
          screen.getByRole("button", { name: "Use internal note" }),
        );
      }

      const body = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Composer body",
      });

      fireEvent.change(body, { target: { value: bodyJson } });

      const initiator = screen.getByRole("button", {
        name: initial,
      });

      initiator.focus();
      fireEvent.click(initiator);
      await waitFor(() =>
        expect(initiator.getAttribute("aria-disabled")).toBe("true"),
      );
      expect(screen.getByRole("button", { name: pending })).toBe(initiator);
      expect(initiator.hasAttribute("disabled")).toBe(false);
      expect(initiator.getAttribute("aria-busy")).toBe("true");
      expect(document.activeElement).toBe(initiator);
      expect(body.hasAttribute("disabled")).toBe(true);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(cancel.hasAttribute("disabled")).toBe(true);
      fireEvent.click(cancel);

      for (const name of peers) {
        const sibling = screen.getByRole("button", { name });
        expect(sibling.hasAttribute("disabled")).toBe(true);
        expect(sibling.hasAttribute("aria-disabled")).toBe(false);
        expect(sibling.getAttribute("aria-busy")).not.toBe("true");
        fireEvent.click(sibling);
      }

      fireEvent.click(initiator);
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, request] = fetchMock.mock.calls[0] ?? [];
      expect(url).toBe(
        `/api/admin/support/conversations/conversation-1/${endpoint}`,
      );
      expect(request?.method).toBe("POST");
      const payload: unknown = JSON.parse(z.string().parse(request?.body));
      expect(payload).toMatchObject({
        conversationId: "conversation-1",
        authorAgentId: "agent-1",
      });

      const expected = mutationMode
        ? {
            mode: mutationMode,
            payload: {
              json: documentBody,
              text: "A held response",
              attachments: [],
            },
          }
        : {
            bodyText: "A held response",
            bodyHtml: "<p>A held response</p>",
          };

      expect(payload).toMatchObject(expected);

      expect(body.value).toBe(bodyJson);
      await act(async () =>
        finish(
          Response.json(
            {
              message: { id: "message-1", conversationId: "conversation-1" },
            },
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          ),
        ),
      );
      await Promise.all(actions);
      await waitFor(() => expect(body.value).toBe(""));
      expect(body.hasAttribute("disabled")).toBe(false);
      expect(initiator.hasAttribute("disabled")).toBe(true);
    },
  );
});
