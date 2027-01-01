// @vitest-environment jsdom

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import { markRouteRefusal } from "@asym/database/request-scope-headers";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, test, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { useSupportConversations } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversations";
import { forgetSupportWrites } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { supportHubQueryKeys } from "../../../../../../../apps/admin/features/support-hub/lib/query-keys";
import { SupportNowProvider } from "../../../../../../../apps/admin/features/support-hub/lib/now";
import { supportConversation } from "../support-conversation";
import {
  pendingSupportResponse,
  supportQueries,
  supportWriteBody,
} from "../support-fixture";

import type { SupportInbox } from "@asym/database/hooks";

const conversation = { ...supportConversation, messageCount: 0 };

const source: SupportInbox = {
  id: conversation.inboxId,
  tenantId: conversation.tenantId,
  name: "Donor care",
  channel: "email",
  inboundAddress: "care@example.test",
  fromAddress: "care@example.test",
  fromName: "Donor care",
  replyToAddress: null,
  description: null,
  isDefault: true,
  createdAt: conversation.createdAt,
  updatedAt: conversation.updatedAt,
};

const destination = {
  ...source,
  id: "inbox-2",
  name: "Receipts",
  inboundAddress: "receipts@example.test",
  isDefault: false,
};

const moved = {
  status: "moved",
  conversationId: conversation.id,
  sourceInboxId: source.id,
  destinationInboxId: destination.id,
  assigneeCleared: false,
};

function InboxRow() {
  const { data } = useSupportConversations();

  return <span>List inbox {data[0]?.inboxId}</span>;
}

function mount({
  capabilities = ["admin.dashboard.access"],
  tenantId = conversation.tenantId,
  initial = conversation,
} = {}) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const { client, wrapper, fetchSupport } = supportQueries();
  const close = vi.fn<() => void>();

  const state = {
    conversation: initial,
    inboxes: [source, destination],
  };

  const move = vi.fn(async (_method: string | undefined, _body: unknown) => {
    state.conversation = { ...state.conversation, inboxId: destination.id };

    return Response.json(moved);
  });

  const reads = new Map<string, () => Response | Promise<Response>>([
    [
      "/api/admin/support/inboxes",
      () => Response.json({ inboxes: state.inboxes }),
    ],
    [
      "/api/admin/support/conversations",
      () => Response.json({ conversations: [state.conversation] }),
    ],
    [
      "/api/admin/support/conversations/conv-1",
      () => Response.json({ conversation: state.conversation }),
    ],
    [
      "/api/admin/support/conversations/conv-1/messages",
      () => Response.json({ messages: [] }),
    ],
    [
      "/api/admin/support/inbox-settings?list=true",
      () => Response.json({ settings: [] }),
    ],
    ["/api/admin/support/agents", () => Response.json({ agents: [] })],
    ["/api/admin/support/labels", () => Response.json({ labels: [] })],
  ]);

  fetchSupport.mockImplementation(async (path, init) => {
    if (path === "/api/admin/support-hub/conversations/move") {
      return await move(init.method, supportWriteBody(init));
    }

    const read = reads.get(path);

    if (!read) {
      throw new Error(`Unexpected request to ${path}`);
    }

    return await read();
  });

  render(
    <MCProvider
      initialState={createMCBootstrapState({
        userId: "staff-user",
        email: "staff@example.test",
        tenantId,
        role: "staff",
        capabilities,
      })}
    >
      <SupportNowProvider>
        <InboxRow />
        <ConversationDetail
          conversationId={conversation.id}
          layout="inline"
          onClose={close}
        />
      </SupportNowProvider>
    </MCProvider>,
    { wrapper },
  );

  return { state, move, close, reads, client };
}

afterEach(forgetSupportWrites);

async function openMove() {
  fireEvent.click(await screen.findByRole("button", { name: "Move to inbox" }));

  return within(await screen.findByRole("dialog", { name: "Move to inbox" }));
}

async function chooseDestination() {
  const dialog = await openMove();

  fireEvent.click(
    await dialog.findByRole("combobox", { name: "Destination inbox" }),
  );
  fireEvent.click(await screen.findByRole("option", { name: /Receipts/ }));
  const reason = dialog.getByRole("textbox", { name: "Reason" });
  const submit = dialog.getByRole("button", { name: "Move conversation" });

  return { dialog, reason, submit };
}

test("moves the selected conversation through the audited command and refreshes the list and open detail", async () => {
  const { move, close } = mount();
  const { dialog, reason, submit } = await chooseDestination();

  expect(dialog.getByText(/Donor care/)).toBeTruthy();
  fireEvent.change(reason, { target: { value: "  Missing receipt  " } });
  fireEvent.click(submit);

  await waitFor(() =>
    expect(move).toHaveBeenCalledExactlyOnceWith("POST", {
      conversationId: "conv-1",
      sourceInboxId: source.id,
      destinationInboxId: "inbox-2",
      reason: "Missing receipt",
      confirmResolved: false,
    }),
  );
  await expect(screen.findByText("List inbox inbox-2")).resolves.toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(close).not.toHaveBeenCalled();
  const refreshed = await openMove();
  await expect(refreshed.findByText(/Receipts/)).resolves.toBeTruthy();
});

test("names an inbox without an email address by its name alone", async () => {
  const { state } = mount();

  const withoutAddress = {
    inboundAddress: null,
    fromAddress: null,
    fromName: null,
  };

  state.inboxes = [
    { ...source, ...withoutAddress, name: "Phone" },
    { ...destination, ...withoutAddress, name: "Front desk" },
    { ...destination, id: "inbox-3" },
  ];
  const dialog = await openMove();
  await expect(
    dialog.findByText("Current inbox: Phone", { exact: true }),
  ).resolves.toBeTruthy();
  fireEvent.click(
    await dialog.findByRole("combobox", { name: "Destination inbox" }),
  );
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toStrictEqual([
    "Front desk",
    "Receipts (receipts@example.test)",
  ]);
});

test.each([{ capabilities: [] }, { tenantId: "another-tenant" }])(
  "withholds Move outside the staff member's authorized tenant (%j)",
  async (options) => {
    mount(options);
    await expect(screen.findByText("Receipt question")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Move to inbox" })).toBeNull();
  },
);

test("requires a different tenant-owned inbox and 5–500 trimmed characters without splitting Unicode", async () => {
  const { state, move } = mount();
  state.inboxes.push({
    ...destination,
    tenantId: "other",
    id: "foreign",
    name: "Private",
  });
  const dialog = await openMove();

  const select = await dialog.findByRole("combobox", {
    name: "Destination inbox",
  });

  const submit = dialog.getByRole("button", { name: "Move conversation" });
  const reason = dialog.getByRole("textbox", { name: "Reason" });

  expect(select.textContent).toContain("Choose an inbox");
  fireEvent.change(reason, { target: { value: "  abcde  " } });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(select);
  await expect(screen.findAllByRole("option")).resolves.toHaveLength(1);
  fireEvent.click(screen.getByRole("option", { name: /Receipts/ }));
  expect(submit).toHaveProperty("disabled", false);

  for (const value of ["  ", "   abcd  ", "🎁🎁🎁", "x".repeat(501)]) {
    fireEvent.change(reason, { target: { value } });
    expect(submit).toHaveProperty("disabled", true);
  }

  fireEvent.change(reason, { target: { value: `  ${"🎁".repeat(500)}  ` } });
  expect(submit).toHaveProperty("disabled", false);
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(move).not.toHaveBeenCalled();
});

test("requires explicit confirmation for resolved work and sends only once while waiting", async () => {
  const { move } = mount({ initial: { ...conversation, status: "resolved" } });
  const pending = pendingSupportResponse();
  move.mockReturnValueOnce(pending.promise);
  const { dialog, reason, submit } = await chooseDestination();
  fireEvent.change(reason, { target: { value: "Wrong inbox" } });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(dialog.getByRole("checkbox", { name: /keep it resolved/i }));
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() =>
    expect(move).toHaveBeenCalledExactlyOnceWith("POST", {
      conversationId: "conv-1",
      sourceInboxId: source.id,
      destinationInboxId: "inbox-2",
      reason: "Wrong inbox",
      confirmResolved: true,
    }),
  );
  expect(submit).toHaveProperty("disabled", true);
  expect(reason).toHaveProperty("disabled", true);
  pending.resolve(Response.json(moved));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(move).toHaveBeenCalledOnce();
});

test("distinguishes a failed inbox read from having no other inbox", async () => {
  const { reads, move } = mount();
  const pending = pendingSupportResponse();
  reads.set("/api/admin/support/inboxes", () => pending.promise);
  const dialog = await openMove();
  expect(dialog.getByText("Loading inboxes…")).toBeTruthy();
  expect(dialog.queryByRole("combobox")).toBeNull();
  pending.resolve(new Response(null, { status: 500 }));
  const retry = await dialog.findByRole("button", { name: "Try again" });
  reads.set("/api/admin/support/inboxes", () =>
    Response.json({ inboxes: [source] }),
  );
  fireEvent.click(retry);
  await expect(
    dialog.findByText("No other inbox is available."),
  ).resolves.toBeTruthy();
  expect(
    dialog.queryByRole("button", { name: "Move conversation" }),
  ).toBeNull();
  expect(move).not.toHaveBeenCalled();
});

test("keeps the reason and allows confirmation after the detail refresh while inbox names are pending", async () => {
  const { move, state, reads } = mount();
  const { dialog, reason, submit } = await chooseDestination();
  state.conversation = { ...conversation, status: "resolved" };
  const names = pendingSupportResponse();
  const refresh = pendingSupportResponse();
  reads.set("/api/admin/support/inboxes", () => names.promise);
  const path = "/api/admin/support/conversations/conv-1";
  reads.set(path, () => refresh.promise);
  move.mockResolvedValueOnce(
    markRouteRefusal(
      Response.json(
        {
          status: "failed",
          code: "resolved_confirmation_required",
          error: "Confirm that you want to move closed work.",
        },
        { status: 409 },
      ),
    ),
  );
  fireEvent.change(reason, { target: { value: "Wrong inbox" } });
  fireEvent.click(submit);
  await expect(
    dialog.findByText("Confirm that you want to move closed work."),
  ).resolves.toBeTruthy();
  expect(reason).toHaveProperty("value", "Wrong inbox");
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.click(
    await dialog.findByRole("checkbox", { name: /keep it resolved/i }),
  );

  try {
    expect(submit).toHaveProperty("disabled", true);
    reads.set(path, () => Response.json({ conversation: state.conversation }));
    refresh.resolve(Response.json({ conversation: state.conversation }));
    await waitFor(() => expect(submit).toHaveProperty("disabled", false));
    fireEvent.click(submit);
    await screen.findByText("List inbox inbox-2");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(move).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => {
      refresh.resolve(Response.json({ conversation: state.conversation }));
      names.resolve(Response.json({ inboxes: state.inboxes }));
    });
  }

  expect(move).toHaveBeenLastCalledWith(
    "POST",
    expect.objectContaining({ confirmResolved: true }),
  );
});

test("requires a new review when a competing move changes the source inbox", async () => {
  const { move, state } = mount();
  const { dialog, reason, submit } = await chooseDestination();
  const newer = { ...source, id: "inbox-3", name: "Monthly gifts" };

  state.inboxes = [source, destination, newer];
  state.conversation = { ...conversation, inboxId: newer.id };
  move.mockResolvedValueOnce(
    markRouteRefusal(
      Response.json(
        {
          status: "failed",
          code: "source_inbox_changed",
          error: "The conversation is in a different inbox.",
        },
        { status: 409 },
      ),
    ),
  );
  fireEvent.change(reason, { target: { value: "Receipt request" } });
  fireEvent.click(submit);
  await dialog.findByText(/Reopen this dialog/);
  expect(dialog.getByText(/Monthly gifts/)).toBeTruthy();
  expect(
    dialog.queryByRole("button", { name: "Move conversation" }),
  ).toBeNull();
  expect(move).toHaveBeenCalledExactlyOnceWith("POST", {
    conversationId: conversation.id,
    sourceInboxId: source.id,
    destinationInboxId: destination.id,
    reason: "Receipt request",
    confirmResolved: false,
  });
});

test("withdraws the conversation when the move confirms it is missing and the next read fails", async () => {
  const { move, reads } = mount();
  const { reason, submit } = await chooseDestination();
  move.mockResolvedValueOnce(
    markRouteRefusal(
      Response.json(
        {
          status: "failed",
          code: "conversation_not_found",
          error: "This conversation is not available to move.",
        },
        { status: 404 },
      ),
    ),
  );
  reads.set("/api/admin/support/conversations", () =>
    Response.json({ conversations: [] }),
  );
  reads.set("/api/admin/support/conversations/conv-1", () =>
    Response.json({ error: "Failed to load conversation." }, { status: 500 }),
  );
  fireEvent.change(reason, { target: { value: "Wrong inbox" } });
  fireEvent.click(submit);
  await screen.findByText("Couldn’t load conversation");
  expect(screen.queryByText(conversation.subject)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(move).toHaveBeenCalledOnce();
});

test("shows a staff refusal in the dialog without claiming a move or retrying it", async () => {
  const { move, close } = mount();
  move.mockResolvedValueOnce(
    markRouteRefusal(Response.json({ error: "Forbidden" }, { status: 403 })),
  );
  const { dialog, reason, submit } = await chooseDestination();
  fireEvent.change(reason, { target: { value: "Wrong inbox" } });
  fireEvent.click(submit);
  await expect(dialog.findByText("Forbidden")).resolves.toBeTruthy();
  expect(reason).toHaveProperty("value", "Wrong inbox");
  expect(move).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
});

test("keeps a lost move visible through a failed inbox refresh, then allows an explicit retry after checking the original inbox", async () => {
  const { move, state, reads } = mount();
  const { dialog, reason, submit } = await chooseDestination();
  move.mockRejectedValueOnce(new Error("Lost connection"));
  const path = "/api/admin/support/inboxes";
  const refresh = pendingSupportResponse();
  reads.set(path, () => refresh.promise);
  fireEvent.change(reason, { target: { value: "Receipts team" } });
  fireEvent.click(submit);
  await dialog.findByText(/couldn’t confirm the move/i);
  refresh.resolve(new Response(null, { status: 500 }));
  await dialog.findByText("Couldn’t verify the current inbox.");
  expect(dialog.getByText(/couldn’t confirm the move/i)).toBeTruthy();
  reads.set(path, () => Response.json({ inboxes: state.inboxes }));
  fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
  const restored = await dialog.findByRole("textbox", { name: "Reason" });
  expect(restored).toHaveProperty("value", "Receipts team");
  expect(move).toHaveBeenCalledOnce();
  fireEvent.click(dialog.getByRole("button", { name: "Move conversation" }));
  await screen.findByText("List inbox inbox-2");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(move).toHaveBeenCalledTimes(2);
});

test.each([
  { sourceInboxId: "other" },
  { destinationInboxId: "other" },
  { conversationId: "other" },
])(
  "holds an unconfirmed move (%j) until a fresh detail read and never repeats it on recovery",
  async (changed) => {
    const { move, state, reads } = mount();
    const { dialog, reason, submit } = await chooseDestination();
    move.mockResolvedValueOnce(Response.json({ ...moved, ...changed }));
    const path = "/api/admin/support/conversations/conv-1";
    reads.set(path, () => new Response(null, { status: 500 }));
    fireEvent.change(reason, { target: { value: "Wrong inbox" } });
    fireEvent.click(submit);
    const retry = await dialog.findByRole("button", { name: "Read again" });
    await expect(
      screen.findByText("Couldn’t refresh conversation"),
    ).resolves.toBeTruthy();
    expect(submit).toHaveProperty("disabled", true);
    expect(reason).toHaveProperty("value", "Wrong inbox");
    state.conversation = { ...conversation, inboxId: destination.id };
    reads.set(path, () => Response.json({ conversation: state.conversation }));
    fireEvent.click(retry);
    await expect(
      dialog.findByText(/Current inbox: Receipts/),
    ).resolves.toBeTruthy();
    expect(
      dialog.queryByRole("button", { name: "Move conversation" }),
    ).toBeNull();
    expect(move).toHaveBeenCalledOnce();
  },
);

test("a confirmed move does not trap staff while the inbox names refresh stalls", async () => {
  const { reads, move, state } = mount();
  const { reason, submit } = await chooseDestination();
  const names = pendingSupportResponse();
  const lookup = vi.fn(() => names.promise);
  const success = vi.spyOn(toast, "success");

  reads.set("/api/admin/support/inboxes", lookup);
  reads.set("/api/admin/support/conversations/conv-1", () =>
    Response.json({
      conversation: {
        ...state.conversation,
        moves: [
          {
            id: "move-1",
            conversationId: conversation.id,
            source: source.name,
            destination: destination.name,
            postedAt: conversation.createdAt,
            reason: "Review receipt",
          },
        ],
      },
    }),
  );
  fireEvent.change(reason, { target: { value: "Review receipt" } });
  fireEvent.click(submit);

  try {
    await screen.findByText("List inbox inbox-2");
    expect(
      (await screen.findByLabelText("Activity entry")).textContent,
    ).toContain("Moved from Donor care to Receipts");
    expect(lookup).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(success).toHaveBeenCalledOnce();
  } finally {
    await act(async () => names.resolve(new Response(null, { status: 500 })));
    success.mockRestore();
  }

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(move).toHaveBeenCalledOnce();
});

async function reopenDuringDetailRead() {
  const context = mount();
  const { reason, submit } = await chooseDestination();
  const detail = pendingSupportResponse();
  context.reads.set(
    "/api/admin/support/conversations/conv-1",
    () => detail.promise,
  );
  fireEvent.change(reason, { target: { value: "Review receipt" } });
  fireEvent.click(submit);
  await screen.findByText("List inbox inbox-2");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  const next = await openMove();
  await next.findByText("Checking the current inbox…");
  expect(next.queryByText(/Current inbox: Donor care/)).toBeNull();
  expect(next.queryByRole("button", { name: "Move conversation" })).toBeNull();

  return { ...context, detail, next };
}

test("closes a confirmed move but keeps the old inbox out of a new move while the detail reloads", async () => {
  const { detail, next, move, state } = await reopenDuringDetailRead();
  detail.resolve(Response.json({ conversation: state.conversation }));
  await next.findByText(/Current inbox: Receipts/);
  expect(move).toHaveBeenCalledOnce();
});

test("a failed read after reopening never presents the old inbox as current", async () => {
  const { detail, next, move, state, reads } = await reopenDuringDetailRead();
  detail.resolve(new Response(null, { status: 500 }));
  const retry = await next.findByRole("button", { name: "Read again" });
  expect(next.queryByText(/Current inbox: Donor care/)).toBeNull();
  expect(next.queryByRole("combobox")).toBeNull();
  expect(next.queryByText(/couldn’t confirm the move/i)).toBeNull();
  reads.set("/api/admin/support/conversations/conv-1", () =>
    Response.json({ conversation: state.conversation }),
  );
  fireEvent.click(retry);
  await next.findByText(/Current inbox: Receipts/);
  expect(next.queryByRole("button", { name: "Move conversation" })).toBeNull();
  expect(move).toHaveBeenCalledOnce();
});

test("cancelling a stale detail read cannot restore the old source before the replacement read", async () => {
  const { client, detail, next, move, state, reads } =
    await reopenDuringDetailRead();

  reads.set("/api/admin/support/conversations/conv-1", () =>
    Response.json({ conversation: state.conversation }),
  );
  await act(() =>
    client.cancelQueries({
      queryKey: supportHubQueryKeys.conversation(conversation.id),
      exact: true,
    }),
  );
  await act(async () => detail.resolve(Response.json({ conversation })));
  const retry = await next.findByRole("button", { name: "Read again" });
  expect(next.queryByText(/Current inbox: Donor care/)).toBeNull();
  expect(next.queryByRole("combobox")).toBeNull();
  fireEvent.click(retry);
  await next.findByText(/Current inbox: Receipts/);
  expect(move).toHaveBeenCalledOnce();
});

test("dismissal prevents a second move and reopening during exit checks the inbox again", async () => {
  const { reads, move, state } = mount();
  const trigger = await screen.findByRole("button", { name: "Move to inbox" });
  const { reason, submit } = await chooseDestination();
  const detail = pendingSupportResponse();
  reads.set("/api/admin/support/conversations/conv-1", () => detail.promise);
  const popup = screen.getByRole("dialog", { name: "Move to inbox" });
  const exit = Promise.withResolvers<boolean>();
  Object.defineProperty(popup, "getAnimations", {
    configurable: true,
    value: () =>
      popup.hasAttribute("data-closed") ? [{ finished: exit.promise }] : [],
  });

  try {
    fireEvent.change(reason, { target: { value: "Review receipt" } });
    fireEvent.click(submit);
    await screen.findByText("List inbox inbox-2");
    await waitFor(() => expect(popup.hasAttribute("data-closed")).toBe(true));
    await act(async () => submit.click());
    expect(move).toHaveBeenCalledOnce();
    fireEvent.click(trigger);

    const reopened = within(
      await screen.findByRole("dialog", { name: "Move to inbox" }),
    );

    await reopened.findByText("Checking the current inbox…");
    expect(reopened.queryByText(/Current inbox: Donor care/)).toBeNull();
    expect(
      reopened.queryByRole("button", { name: "Move conversation" }),
    ).toBeNull();
  } finally {
    await act(async () => {
      exit.resolve(true);
      detail.resolve(Response.json({ conversation: state.conversation }));
    });
  }

  await screen.findByText(/Current inbox: Receipts/);
  expect(move).toHaveBeenCalledOnce();
});

test("a message outage preserves move history but an access refusal withdraws it", async () => {
  const initial = {
    ...conversation,
    moves: [
      {
        id: "move-1",
        conversationId: conversation.id,
        source: destination.name,
        destination: source.name,
        postedAt: conversation.createdAt,
        reason: "Review receipt",
      },
    ],
  };

  const { reads } = mount({ initial });
  const path = "/api/admin/support/conversations/conv-1/messages";
  reads.set(path, () => Response.json({ error: "Busy" }, { status: 503 }));
  await screen.findByText("Couldn’t load messages");
  expect(screen.getByText("Review receipt")).toBeTruthy();
  reads.set(path, () => Response.json({ error: "Denied" }, { status: 403 }));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText("Review receipt")).toBeNull());
  await screen.findByText("Couldn’t load messages");
  expect(screen.queryByText("Review receipt")).toBeNull();
});
