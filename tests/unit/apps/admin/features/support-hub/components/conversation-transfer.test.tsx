// @vitest-environment jsdom
import type { SupportReplyDesk } from "@asym/api/admin/support-hub/answers";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { useSelectedSupportConversation } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversation";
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
const DRAFT = "What I was about to answer";
const other = { ...supportConversation, id: "conv-2", subject: "Another" };

const detailRead = {
  queryKey: keys.conversation(supportConversation.id),
  exact: true,
};

const denied = () => Response.json({ error: "Denied" }, { status: 403 });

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

const destination = {
  messageId: message.id,
  messagesSeen: 1,
  to: "sender@example.test",
  from: "sender@example.test",
  others: 0,
  subject: "Re: Hello",
  senderEmail: "help@example.test",
  senderName: "Help",
  fingerprint: "f".repeat(64),
};

const desk = {
  enabled: true,
  target: { ...destination, problem: null },
  draft: {
    id: "0b000000-0000-4000-8000-000000000001",
    revision: 1,
    answersMessageId: message.id,
    messagesSeen: 1,
    body: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: DRAFT }] },
      ],
    },
    withSignature: false,
    updatedAt: supportConversation.updatedAt,
  },
} satisfies SupportReplyDesk;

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
  client.setQueryData(keys.replyDesk(supportConversation.id), desk);
  client.setQueryData([...keys.reportsAll, "overview"], { total: 2 });
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.inboxSettings, []);

  const detail = (conversationId: string | null) =>
    layout === "inline" && conversationId === null ? null : (
      <ConversationDetail
        conversationId={conversationId}
        onClose={onClose}
        layout={layout}
      />
    );

  const { rerender } = render(detail(supportConversation.id), {
    wrapper: ({ children }) => (
      <Staff>
        <SupportFailureRecoveryProvider>
          {children}
        </SupportFailureRecoveryProvider>
      </Staff>
    ),
  });

  return {
    client,
    fetchSupport,
    onClose,
    select: (id: string | null) => rerender(detail(id)),
  };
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

function keptInBrowser({ client }: Pick<ReturnType<typeof mount>, "client">) {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data),
  );
}

function transfers(fetchSupport: ReturnType<typeof mount>["fetchSupport"]) {
  return fetchSupport.mock.calls.filter(
    ([path]) => path === `${base}/transfer`,
  );
}

beforeEach(() => {
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });

  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => document.createElement("span").getClientRects(),
  });
});

async function startTransfer(layout: "inline" | "sheet" = "inline") {
  const view = mount(layout);
  const confirmation = pendingSupportResponse();
  const success = vi.spyOn(toast, "success");
  view.fetchSupport.mockImplementation(async (path) => {
    if (path === `${base}/transfer`) {
      return await confirmation.promise;
    }

    return path === "/api/admin/support/conversations"
      ? Response.json({ conversations: [other] })
      : gone();
  });
  send(await ask());
  await waitFor(() => expect(transfers(view.fetchSupport)).toHaveLength(1));

  return {
    ...view,
    success,
    confirm: () => confirmation.resolve(Response.json({ transferred: true })),
  };
}

async function reopen(
  { select, fetchSupport, client }: ReturnType<typeof mount>,
  response: Response,
) {
  select(null);
  const next = pendingSupportResponse();
  fetchSupport.mockClear();
  fetchSupport.mockImplementationOnce(async () => await next.promise);
  select(supportConversation.id);

  try {
    expect(document.body.textContent).not.toContain(SECRET);
    expect(document.body.textContent).not.toContain(
      supportConversation.subject,
    );
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(fetchSupport.mock.calls.map(([path]) => path)).toEqual([base]);
    expect(screen.queryByText("This conversation was transferred")).toBeNull();
    expect(
      client.getQueryData(keys.messages(supportConversation.id)),
    ).toBeUndefined();
  } finally {
    await act(async () => next.resolve(response));
  }
}

async function reopenDenied(view: ReturnType<typeof mount>) {
  await reopen(view, denied());
  await screen.findByText(/You don’t have access to this conversation/u);
  expect(screen.queryByText("This conversation was transferred")).toBeNull();
  expect(document.body.textContent).not.toContain(SECRET);
  expect(document.body.textContent).not.toContain(supportConversation.subject);
}

afterEach(() => {
  cleanup();
  forgetSupportWrites();
  toast.dismiss();
  focusManager.setFocused(undefined);
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  vi.restoreAllMocks();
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
      const success = vi.spyOn(toast, "success");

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
      expect(success).toHaveBeenCalledExactlyOnceWith(
        "Conversation transferred",
      );
      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(document.body.textContent).not.toContain(SECRET);
      expect(document.body.textContent).not.toContain(
        supportConversation.subject,
      );
      expect(document.body.textContent).not.toMatch(/care|seal/iu);
      expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();

      const kept = JSON.stringify(
        client
          .getQueryCache()
          .getAll()
          .map(({ state }) => state.data),
      );

      expect(kept).not.toContain(SECRET);
      expect(kept).not.toContain(DRAFT);
      expect(kept).not.toContain(desk.target.to);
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

  it.each([
    ["Save draft", "PATCH"],
    ["Send reply", "POST"],
  ])(
    "forgets everything when a colleague transferred it before %s",
    async (action, refused) => {
      const { client, fetchSupport } = mount();
      const failed = vi.spyOn(toast, "error");
      act(() => {
        client.setQueryData(keys.agents, [message.author]);
      });
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await screen.findByText(DRAFT);
      fetchSupport.mockImplementation(async (path, { method }) => {
        if (path === `${base}/email-reply` && method === refused) {
          return Response.json(
            { error: "Not found." },
            { status: 404, headers: { [ROUTE_REFUSAL_HEADER]: "1" } },
          );
        }

        if (path === `${base}/email-reply` && method === "PATCH") {
          return Response.json({
            draft: { id: desk.draft.id, revision: 2, updatedAt: "now" },
            review: {
              ready: true,
              digest: "a".repeat(64),
              target: destination,
              html: "<p>As it will look</p>",
              hasFields: false,
              changed: false,
            },
          });
        }

        return path === "/api/admin/support/conversations"
          ? Response.json({ conversations: [other] })
          : gone();
      });
      fireEvent.click(await screen.findByRole("button", { name: action }));
      await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });

      const kept = [
        document.body.textContent,
        keptInBrowser({ client }),
        JSON.stringify(
          client
            .getMutationCache()
            .getAll()
            .map(({ state }) => state),
        ),
      ].join("\n");

      expect(kept).not.toContain(SECRET);
      expect(kept).not.toContain(DRAFT);
      expect(kept).not.toContain(desk.target.to);
      expect(failed).not.toHaveBeenCalled();
    },
  );

  it("checks access again when the confirmed conversation is reopened", async () => {
    const view = mount();

    view.fetchSupport.mockImplementation(async (path) =>
      path === `${base}/transfer`
        ? Response.json({ transferred: true })
        : Response.json({ conversations: [other] }),
    );
    send(await ask());
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
    expect(transfers(view.fetchSupport)).toHaveLength(1);
    await reopenDenied(view);
  });

  it("keeps a refusal if access ends before the transfer answer arrives", async () => {
    const { client, fetchSupport, confirm, success } = await startTransfer();
    fetchSupport.mockResolvedValueOnce(denied());
    await act(() => client.refetchQueries(detailRead));

    const denial = await screen.findByText(
      /You don’t have access to this conversation/u,
    );

    await act(async () => confirm());
    await waitFor(() =>
      expect(
        client.getQueryData(keys.messages(supportConversation.id)),
      ).toBeUndefined(),
    );
    expect(success).not.toHaveBeenCalled();
    expect(denial.isConnected).toBe(true);
    expect(screen.queryByText("This conversation was transferred")).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("lets a pending retry after a refusal finish when the transfer is confirmed", async () => {
    const { client, fetchSupport, confirm, success } = await startTransfer();
    const retry = pendingSupportResponse();
    fetchSupport.mockResolvedValueOnce(denied());
    fetchSupport.mockImplementationOnce(async () => await retry.promise);
    let pending = Promise.resolve();
    await act(async () => {
      await client.refetchQueries(detailRead);
      pending = client.refetchQueries(detailRead);
      confirm();
    });

    try {
      await waitFor(() =>
        expect(
          client.getQueryData(keys.messages(supportConversation.id)),
        ).toBeUndefined(),
      );
      const reads = fetchSupport.mock.calls.filter(([path]) => path === base);
      expect(reads).toHaveLength(2);
      expect(reads[1]?.[1].signal?.aborted).toBe(false);
      expect(success).not.toHaveBeenCalled();
      expect(
        screen.queryByText("This conversation was transferred"),
      ).toBeNull();
      expect(document.body.textContent).not.toContain(SECRET);
    } finally {
      await act(async () => {
        retry.resolve(denied());
        await pending;
      });
    }

    await screen.findByText(/You don’t have access to this conversation/u);
    expect(screen.queryByText("This conversation was transferred")).toBeNull();
    expect(success).not.toHaveBeenCalled();
  });

  it("discards a retry's old conversation if it arrives after confirmation", async () => {
    const { client, fetchSupport, confirm, success } =
      await startTransfer("sheet");

    const retry = pendingSupportResponse();
    fetchSupport.mockResolvedValueOnce(denied());
    fetchSupport.mockImplementationOnce(async () => await retry.promise);
    await act(() => client.refetchQueries(detailRead));
    await screen.findByText(/You don’t have access to this conversation/u);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(client.isFetching(detailRead)).toBe(1);
    await act(async () => confirm());
    await waitFor(() =>
      expect(
        client.getQueryData(keys.messages(supportConversation.id)),
      ).toBeUndefined(),
    );
    await act(async () =>
      retry.resolve(Response.json({ conversation: supportConversation })),
    );
    await waitFor(() => expect(client.isFetching(detailRead)).toBe(0));
    expect(client.getQueryData(detailRead.queryKey)).toBeUndefined();
    await screen.findByText(/You don’t have access to this conversation/u);
    expect(document.body.textContent).not.toContain(
      supportConversation.subject,
    );
    expect(document.body.textContent).not.toContain(SECRET);
    expect(success).not.toHaveBeenCalled();
  });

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

describe("a transfer whose answer was lost", () => {
  it("takes the private reply away without sending it once Support says the conversation left", async () => {
    const { client, fetchSupport } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await screen.findByText(DRAFT);

    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        throw new TypeError("Failed to fetch");
      }

      return path === "/api/admin/support/conversations"
        ? Response.json({ conversations: [other] })
        : gone();
    });
    send(await ask());
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    const kept = keptInBrowser({ client });

    expect(kept).not.toContain(DRAFT);
    expect(kept).not.toContain(desk.target.to);
    expect(document.body.textContent).not.toContain(DRAFT);
    expect(
      fetchSupport.mock.calls.filter(
        ([path, init]) =>
          path === `${base}/email-reply` && init?.method === "POST",
      ),
    ).toStrictEqual([]);
  });

  const input = { conversationId: supportConversation.id };

  function openConversation() {
    const { client, fetchSupport, staffWrapper } = supportQueries();
    const write = pendingSupportResponse();
    const detail = pendingSupportResponse();

    client.setQueryData(keys.conversations, {
      conversations: [supportConversation, other],
    });
    client.setQueryData(detailRead.queryKey, supportConversation);
    client.setQueryData(keys.messages(input.conversationId), [message]);
    fetchSupport.mockImplementation(async (path) => {
      if (path === `${base}/transfer`) {
        return await write.promise;
      }

      if (path === base) {
        return (await detail.promise).clone();
      }

      return Response.json({ conversations: [other] });
    });

    const { result, rerender } = renderHook(
      (open: boolean) => ({
        list: useSupportConversations(),
        selected: useSelectedSupportConversation(
          open ? input.conversationId : null,
        ),
        transfer: useTransferSupportConversation(),
      }),
      { wrapper: staffWrapper, initialProps: true },
    );

    const loseAnswer = async () => {
      await act(async () =>
        write.resolve(Response.json({ error: "Unavailable" }, { status: 502 })),
      );
      await waitFor(() => expect(result.current.list.data).toEqual([other]));
    };

    return { client, result, rerender, detail, fetchSupport, loseAnswer };
  }

  it("holds the transfer after the inbox answers until the open conversation refuses the read", async () => {
    const { result, client, fetchSupport, detail, loseAnswer } =
      openConversation();

    act(() => result.current.transfer.mutate(input));
    await waitFor(() => expect(transfers(fetchSupport)).toHaveLength(1));
    await loseAnswer();
    expect(result.current.transfer.heldFor(input)).toBe(true);

    await act(async () => detail.resolve(gone()));
    await waitFor(() =>
      expect(result.current.selected.detail.isTransferred).toBe(true),
    );
    expect(client.getQueryData(detailRead.queryKey)).toBeUndefined();
    expect(
      client.getQueryData(keys.messages(input.conversationId)),
    ).toBeUndefined();
    await waitFor(() =>
      expect(result.current.transfer.heldFor(input)).toBe(false),
    );
  });

  it("releases the transfer when a refusal clears the open conversation", async () => {
    const { client, result, detail, loseAnswer } = openConversation();

    act(() => result.current.transfer.mutate(input));
    await loseAnswer();
    expect(result.current.transfer.heldFor(input)).toBe(true);

    await act(async () => detail.resolve(denied()));
    await waitFor(() =>
      expect(result.current.selected.detail.isError).toBe(true),
    );
    expect(client.getQueryData(detailRead.queryKey)).toBeUndefined();
    await waitFor(() =>
      expect(result.current.transfer.heldFor(input)).toBe(false),
    );
  });

  async function reopenWithPendingRead(answer: Response) {
    const view = openConversation();
    const { result, rerender, fetchSupport, loseAnswer } = view;
    const old = pendingSupportResponse();

    act(() => result.current.transfer.mutate(input));
    await waitFor(() => expect(transfers(fetchSupport)).toHaveLength(1));
    rerender(false);
    fetchSupport.mockImplementationOnce(async () => await old.promise);
    rerender(true);
    await waitFor(() => expect(fetchSupport.mock.calls.at(-1)?.[0]).toBe(base));
    await loseAnswer();
    await act(async () => old.resolve(answer));
    await waitFor(() =>
      expect(
        fetchSupport.mock.calls.filter(([path]) => path === base),
      ).toHaveLength(2),
    );

    return view;
  }

  it("holds a reopened conversation when a read started before the lost answer refuses access", async () => {
    const { client, result, detail } = await reopenWithPendingRead(denied());

    expect(client.getQueryData(detailRead.queryKey)).toBeUndefined();
    expect(result.current.transfer.heldFor(input)).toBe(true);

    await act(async () => detail.resolve(denied()));
    await waitFor(() =>
      expect(result.current.transfer.heldFor(input)).toBe(false),
    );
    expect(client.getQueryData(detailRead.queryKey)).toBeUndefined();
  });

  it("does not accept a reopened conversation’s unfinished read from before the lost answer", async () => {
    const { result, detail } = await reopenWithPendingRead(
      Response.json({ conversation: supportConversation }),
    );

    expect(result.current.transfer.heldFor(input)).toBe(true);

    const updated = { ...supportConversation, subject: "Still in Support" };

    await act(async () =>
      detail.resolve(Response.json({ conversation: updated })),
    );
    await waitFor(() =>
      expect(result.current.transfer.heldFor(input)).toBe(false),
    );
    expect(result.current.selected.detail.data?.subject).toBe(updated.subject);
  });
});

describe("leaving a conversation", () => {
  it.each(["inline", "sheet"] as const)(
    "keeps neither its messages nor the private reply in the browser (%s)",
    async (layout) => {
      const view = mount(layout);
      fireEvent.click(screen.getByRole("button", { name: "Reply" }));
      await screen.findByText(DRAFT);
      expect(keptInBrowser(view)).toContain(DRAFT);

      view.select(null);

      expect(keptInBrowser(view)).not.toContain(SECRET);
      expect(keptInBrowser(view)).not.toContain(DRAFT);
    },
  );
});

describe("another window on a transferred conversation", () => {
  it.each(["inline", "sheet"] as const)(
    "waits for a fresh read before showing a recently closed conversation (%s)",
    async (layout) => {
      const view = mount(layout);
      expect(screen.getByText(SECRET)).toBeTruthy();
      await reopen(view, gone());
      await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });
      expect(document.body.textContent).not.toContain(SECRET);
    },
  );

  it.each(["inline", "sheet"] as const)(
    "checks access again after closing a server transfer notice (%s)",
    async (layout) => {
      const view = mount(layout);
      view.fetchSupport.mockImplementation(async () => gone());
      await act(() => view.client.refetchQueries(detailRead));
      await screen.findByRole("heading", {
        name: "This conversation was transferred",
      });
      expect(document.body.textContent).not.toContain(SECRET);
      await reopenDenied(view);
    },
  );

  it("checks access after a server transfer notice precedes the local confirmation", async () => {
    const view = await startTransfer();
    await act(() => view.client.refetchQueries(detailRead));
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });
    await act(async () => view.confirm());
    expect(view.success).not.toHaveBeenCalled();
    await reopenDenied(view);
  });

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

  it("forgets the reply box also while it is being read again", async () => {
    const { client, fetchSupport } = mount();
    const late = pendingSupportResponse();
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    await screen.findByText(DRAFT);

    fetchSupport.mockImplementation(async (path) => {
      if (path === "/api/admin/support/conversations") {
        return Response.json({ conversations: [other] });
      }

      return path === `${base}/email-reply` ? await late.promise : gone();
    });
    focusManager.setFocused(false);
    await act(async () => focusManager.setFocused(true));
    await screen.findByRole("heading", {
      name: "This conversation was transferred",
    });

    expect(fetchSupport.mock.calls.map(([path]) => path)).toContain(
      `${base}/email-reply`,
    );

    const kept = keptInBrowser({ client });

    expect(kept).not.toContain(DRAFT);
    expect(kept).not.toContain(desk.target.to);
  });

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

  it("keeps the open notice when a different conversation's transfer finishes", async () => {
    const { fetchSupport, select, confirm, success } = await startTransfer();
    const selected = `/api/admin/support/conversations/${other.id}`;
    select(other.id);
    const name = "This conversation was transferred";
    await screen.findByRole("heading", { name });
    fetchSupport.mockClear();
    fetchSupport.mockImplementation(async () =>
      Response.json({ error: "Unavailable" }, { status: 503 }),
    );
    await act(async () => confirm());
    select(other.id);
    expect(fetchSupport.mock.calls.map(([path]) => path)).not.toContain(
      selected,
    );
    expect(screen.getByRole("heading", { name })).toBeTruthy();
    expect(success).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(SECRET);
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
