// @vitest-environment jsdom
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { useSupportConversations } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversations";
import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import {
  forgetSupportWrites,
  useAddSupportPrivateNote,
  useSetSupportConversationStatus,
  useTransferSupportConversation,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { focusManager } from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { SupportMessage } from "../../../../../../../apps/admin/features/support-hub/types";
import { supportConversation } from "../support-conversation";
import { pendingSupportResponse, supportQueries } from "../support-fixture";

const base = `/api/admin/support/conversations/${supportConversation.id}`;
const SECRET = "Something only a carer should read";
const other = { ...supportConversation, id: "conv-2", subject: "Another" };

const message: SupportMessage = {
  id: "message-1",
  tenantId: supportConversation.tenantId,
  conversationId: supportConversation.id,
  type: "system",
  direction: "inbound",
  isPrivate: true,
  deliveryState: "stored",
  author: {
    id: "fixture-agent",
    role: "agent",
    name: "Alex",
    email: "staff@example.test",
    avatarUrl: null,
  },
  body: { json: null, html: "", text: SECRET },
  attachments: [],
  emailHeaders: null,
  outboundSendLogId: null,
  inboundEmailId: null,
  postedAt: supportConversation.lastMessageAt,
  createdAt: supportConversation.createdAt,
  updatedAt: supportConversation.updatedAt,
};

const gone = () =>
  Response.json(
    {
      error: "This conversation was transferred and is no longer in Support.",
      code: "SUPPORT_CONVERSATION_TRANSFERRED",
    },
    { status: 410 },
  );

function mount(layout: "inline" | "sheet" = "inline") {
  const { client, staffWrapper: Staff, fetchSupport } = supportQueries();
  const onClose = vi.fn<() => void>();

  client.setQueryData(keys.agents, []);
  client.setQueryData(
    keys.conversation(supportConversation.id),
    supportConversation,
  );
  client.setQueryData(keys.conversations, {
    conversations: [supportConversation, other],
  });
  client.setQueryData(keys.messages(supportConversation.id), [message]);
  client.setQueryData([...keys.reportsAll, "overview"], { total: 2 });
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.inboxSettings, []);
  render(
    <ConversationDetail
      conversationId={supportConversation.id}
      onClose={onClose}
      layout={layout}
    />,
    {
      wrapper: ({ children }) => (
        <Staff>
          <SupportFailureRecoveryProvider>
            {children}
          </SupportFailureRecoveryProvider>
        </Staff>
      ),
    },
  );

  return { client, fetchSupport, onClose };
}

async function ask() {
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Transfer to Member Care & Seal",
    }),
  );

  return await screen.findByRole("alertdialog", {
    name: "Transfer to Member Care & Seal?",
  });
}

function send(dialog: HTMLElement) {
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Transfer & seal" }),
  );
}

function transfers(fetchSupport: ReturnType<typeof mount>["fetchSupport"]) {
  return fetchSupport.mock.calls.filter(
    ([path]) => path === `${base}/transfer`,
  );
}

afterEach(() => {
  cleanup();
  forgetSupportWrites();
  toast.dismiss();
  focusManager.setFocused(undefined);
});

describe("Transfer to Member Care & Seal", () => {
  it("asks first in plain words, and Cancel changes nothing", async () => {
    const { fetchSupport } = mount();
    const dialog = await ask();

    expect(dialog.textContent).toContain("with its internal notes");
    expect(dialog.textContent).toContain("Nobody in Support can read it");
    expect(dialog.textContent).toContain("you can’t undo this");
    expect(dialog.textContent).toContain("Replies to it go to Member Care too");
    expect(dialog.textContent).toContain(
      "Files don’t go along. Only their names and sizes do.",
    );
    expect(dialog.textContent).toContain(
      "Saved drafts are sealed too, and nobody can use them any more. Text you haven’t saved is lost.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByText(SECRET)).toBeTruthy();
    expect(fetchSupport).not.toHaveBeenCalled();
  });

  it.each(["inline", "sheet"] as const)(
    "sends one command and leaves only a neutral notice (%s)",
    async (layout) => {
      const { client, fetchSupport, onClose } = mount(layout);
      const answer = pendingSupportResponse();

      fetchSupport.mockImplementation(async (path) => {
        if (path === `${base}/transfer`) {
          return await answer.promise;
        }

        return path === "/api/admin/support/conversations"
          ? Response.json({ conversations: [other] })
          : gone();
      });
      const dialog = await ask();
      send(dialog);

      const pending = await within(dialog).findByRole("button", {
        name: "Transferring…",
      });

      fireEvent.click(pending);
      fireEvent.keyDown(dialog, { key: "Escape" });
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      await act(async () =>
        answer.resolve(Response.json({ transferred: true })),
      );

      const notice = await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });

      expect(transfers(fetchSupport)).toHaveLength(1);
      expect(transfers(fetchSupport)[0]?.[1]).toMatchObject({ method: "POST" });
      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(document.body.textContent).not.toContain(SECRET);
      expect(document.body.textContent).not.toContain(
        supportConversation.subject,
      );
      expect(document.body.textContent).not.toMatch(/care|seal/iu);
      expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
      expect(
        JSON.stringify(
          client
            .getQueryCache()
            .getAll()
            .map(({ state }) => state.data),
        ),
      ).not.toContain(SECRET);
      expect(client.getQueryData(keys.conversations)).toEqual({
        conversations: [other],
      });
      expect(
        client.getQueryData([...keys.reportsAll, "overview"]),
      ).toBeUndefined();
      fireEvent.click(screen.getByRole("button", { name: "Back to inbox" }));
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it("says why nothing was transferred and keeps the conversation", async () => {
    const { fetchSupport } = mount();

    const said =
      "Transfer unavailable. Follow your organization’s confidential escalation procedure.";

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        return Response.json(
          { error: said },
          { status: 409, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
        );
      }

      return Response.json(
        path.endsWith("/messages")
          ? { messages: [message] }
          : { conversation: supportConversation },
      );
    });
    const dialog = await ask();
    send(dialog);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(said);
    expect(screen.getByText(SECRET)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      within(await ask()).queryByRole("alert"),
      "a new question starts without the old answer",
    ).toBeNull();
  });

  it("holds a second try after an unknown outcome until the inbox is read again", async () => {
    const { fetchSupport } = mount();
    const list = pendingSupportResponse();

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        throw new TypeError("Failed to fetch");
      }

      return path === "/api/admin/support/conversations"
        ? await list.promise
        : Response.json(
            path.endsWith("/messages")
              ? { messages: [message] }
              : { conversation: supportConversation },
          );
    });
    const dialog = await ask();
    send(dialog);
    await within(dialog).findByRole("alert");
    send(dialog);
    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toContain(
        "check it before you try again",
      ),
    );
    expect(transfers(fetchSupport)).toHaveLength(1);
    await act(async () =>
      list.resolve(Response.json({ conversations: [supportConversation] })),
    );
  });
});

describe("another window on a transferred conversation", () => {
  it.each(["inline", "sheet"] as const)(
    "loses the content on its next read and says nothing about where it went (%s)",
    async (layout) => {
      const { client, fetchSupport } = mount(layout);

      fetchSupport.mockImplementation(async (path) =>
        path === "/api/admin/support/conversations"
          ? Response.json({ conversations: [other] })
          : gone(),
      );
      fireEvent.click(screen.getByRole("button", { name: "Internal note" }));
      focusManager.setFocused(false);
      await act(async () => focusManager.setFocused(true));
      await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });
      expect(document.body.textContent).not.toContain(SECRET);
      expect(document.body.textContent).not.toContain(
        supportConversation.subject,
      );
      expect(document.body.textContent).not.toMatch(/care|seal/iu);
      expect(
        screen.queryByRole("group", { name: "Conversation composer" }),
      ).toBeNull();
      expect(client.getQueryData(keys.conversations)).toEqual({
        conversations: [other],
      });
    },
  );

  it("keeps the notice in place while Support reads the rest again", async () => {
    const { client, fetchSupport } = mount();
    const late = pendingSupportResponse();

    fetchSupport.mockImplementation(async (path) =>
      path === "/api/admin/support/conversations"
        ? Response.json({ conversations: [other] })
        : gone(),
    );
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));

    const notice = await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    await waitFor(() => expect(client.isFetching()).toBe(0));
    fetchSupport.mockClear();
    fetchSupport.mockImplementation(async (path) =>
      path === "/api/admin/support/conversations"
        ? Response.json({ conversations: [other] })
        : await late.promise,
    );
    const back = screen.getByRole("button", { name: "Back to inbox" });
    back.focus();
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    let reread = Promise.resolve();
    await act(async () => {
      reread = client.invalidateQueries({ queryKey: keys.root });
    });

    expect(notice.isConnected).toBe(true);
    expect(document.activeElement).toBe(back);
    expect(fetchSupport.mock.calls.map(([path]) => path)).not.toContain(base);
    await act(async () => {
      late.resolve(gone());
      await reread;
    });
  });
});

describe("reads that are still under way", () => {
  const cached = (client: ReturnType<typeof mount>["client"]) =>
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map(({ state }) => state.data),
    );

  it("puts no message back when the thread’s read ends after the refusal", async () => {
    const { client, fetchSupport } = mount();
    const late = pendingSupportResponse();

    fetchSupport.mockImplementation(async (path) => {
      if (path.endsWith("/messages")) {
        return await late.promise;
      }

      return path === "/api/admin/support/conversations"
        ? Response.json({ conversations: [other] })
        : gone();
    });
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
    expect(fetchSupport.mock.calls.map(([path]) => path)).toContain(
      `${base}/messages`,
    );
    expect(cached(client)).not.toContain(SECRET);

    await act(async () => late.resolve(Response.json({ messages: [message] })));
    expect(cached(client)).not.toContain(SECRET);
    expect(cached(client)).not.toContain(supportConversation.subject);
  });

  it("puts nothing back when reads from before the transfer end after it", async () => {
    const { client, fetchSupport } = mount();
    const thread = pendingSupportResponse();
    const facts = pendingSupportResponse();
    let transferred = false;

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        transferred = true;

        return Response.json({ transferred: true });
      }

      if (path === "/api/admin/support/conversations") {
        return Response.json({ conversations: [other] });
      }

      if (transferred) {
        return gone();
      }

      return await (path.endsWith("/messages") ? thread : facts).promise;
    });
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    send(await ask());
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
    await act(async () => {
      thread.resolve(Response.json({ messages: [message] }));
      facts.resolve(Response.json({ conversation: supportConversation }));
    });
    expect(cached(client)).not.toContain(SECRET);
    expect(cached(client)).not.toContain(supportConversation.subject);
    expect(
      screen.getByRole("heading", {
        name: "This conversation was transferred",
      }),
    ).toBeTruthy();
  });

  it("reads the inbox anew when its first read began before the transfer", async () => {
    const { client, fetchSupport, staffWrapper } = supportQueries();
    const old = pendingSupportResponse();
    let transferred = false;

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        transferred = true;

        return Response.json({ transferred: true });
      }

      return transferred
        ? Response.json({ conversations: [other] })
        : await old.promise;
    });

    const { result } = renderHook(
      () => ({
        list: useSupportConversations(),
        transfer: useTransferSupportConversation(),
      }),
      { wrapper: staffWrapper },
    );

    await waitFor(() => expect(fetchSupport).toHaveBeenCalledOnce());
    await act(async () => {
      const sent = result.current.transfer.mutateAsync({
        conversationId: supportConversation.id,
      });

      await vi.waitFor(() => expect(transferred).toBe(true));
      old.resolve(
        Response.json({ conversations: [supportConversation, other] }),
      );
      await sent;
    });
    await waitFor(() =>
      expect(client.getQueryData(keys.conversations)).toEqual({
        conversations: [other],
      }),
    );
    expect(cached(client)).not.toContain(supportConversation.subject);
  });
});

describe("what the browser keeps of earlier writes", () => {
  const KEPT = "A note on another conversation";

  it("drops every write of the transferred conversation, also one still under way, and no other", async () => {
    const { client, fetchSupport, staffWrapper } = supportQueries();
    const late = pendingSupportResponse();

    const written = () =>
      JSON.stringify(
        client
          .getMutationCache()
          .getAll()
          .map(({ state }) => [state.variables, state.data]),
      );

    const { result } = renderHook(
      () => ({
        note: useAddSupportPrivateNote(),
        lateNote: useAddSupportPrivateNote(),
        otherNote: useAddSupportPrivateNote(),
        status: useSetSupportConversationStatus(),
        transfer: useTransferSupportConversation(),
      }),
      { wrapper: staffWrapper },
    );

    let lateAnswer: Response | Promise<Response> = Response.json({ message });

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/notes`) {
        return await lateAnswer;
      }

      if (path === `${base}/status`) {
        return Response.json({ conversation: supportConversation });
      }

      if (path === `${base}/transfer`) {
        return Response.json({ transferred: true });
      }

      return Response.json({
        message: { id: "message-2", conversationId: other.id },
      });
    });

    const conversationId = supportConversation.id;
    const authorAgentId = message.author.id;

    await act(async () => {
      await result.current.note.mutateAsync({
        conversationId,
        authorAgentId,
        bodyText: SECRET,
      });
      await result.current.status.mutateAsync({
        conversationId,
        status: "open",
      });
      await result.current.otherNote.mutateAsync({
        conversationId: other.id,
        authorAgentId,
        bodyText: KEPT,
      });
    });
    lateAnswer = late.promise;
    let lateNote: Promise<unknown> = Promise.resolve();

    await act(async () => {
      lateNote = result.current.lateNote.mutateAsync({
        conversationId,
        authorAgentId,
        bodyText: SECRET,
      });
      await Promise.resolve();
    });
    expect(written()).toContain(SECRET);
    expect(written()).toContain(supportConversation.subject);

    await act(async () => {
      await result.current.transfer.mutateAsync({ conversationId });
    });
    expect(written()).not.toContain(SECRET);
    expect(written()).not.toContain(supportConversation.subject);
    expect(written()).toContain(KEPT);

    await act(async () => {
      late.resolve(Response.json({ message }));
      await lateNote;
    });
    expect(written()).not.toContain(SECRET);
  });
});
