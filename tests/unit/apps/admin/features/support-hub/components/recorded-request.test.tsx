// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BoardCard } from "../../../../../../../apps/admin/features/support-hub/components/board/BoardCard";
import { ConversationContactSidecar } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationContactSidecar";
import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { DonorCell } from "../../../../../../../apps/admin/features/support-hub/components/table/cells";
import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import { recordedRequest, supportConversation } from "../support-conversation";
import { supportQueries } from "../support-fixture";

import type {
  SupportConversation,
  SupportMessage,
} from "../../../../../../../apps/admin/features/support-hub/types";

afterEach(cleanup);

const ACCOUNT = "Wants a receipt for last year.";

const account: SupportMessage = {
  id: `msg-${recordedRequest.id}`,
  tenantId: recordedRequest.tenantId,
  conversationId: recordedRequest.id,
  type: "note",
  direction: "outbound",
  isPrivate: true,
  deliveryState: "delivered",
  author: {
    id: "agent-1",
    role: "agent",
    name: "Ana",
    email: "staff@example.test",
    avatarUrl: null,
  },
  body: { json: null, text: ACCOUNT, html: `<p>${ACCOUNT}</p>` },
  attachments: [],
  emailHeaders: null,
  outboundSendLogId: null,
  inboundEmailId: null,
  postedAt: recordedRequest.createdAt,
  createdAt: recordedRequest.createdAt,
  updatedAt: recordedRequest.createdAt,
};

const note = (id: string, text: string): SupportMessage => ({
  ...account,
  id,
  body: { json: null, text, html: `<p>${text}</p>` },
});

function open(
  request: SupportConversation = recordedRequest,
  messages = [account, note("note-1", "Called back.")],
) {
  const { client, staffWrapper: Staff, fetchSupport } = supportQueries();
  client.setQueryData(keys.agents, [
    {
      id: "agent-1",
      name: "Ana",
      email: "staff@example.test",
      title: null,
      avatarUrl: null,
    },
  ]);
  client.setQueryData(keys.conversation(request.id), request);
  client.setQueryData(keys.conversations, { conversations: [request] });
  client.setQueryData(keys.messages(request.id), messages);
  client.setQueryData(keys.replyDesk(request.id), { enabled: false });
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.labels, []);
  client.setQueryData(keys.teams, []);
  client.setQueryData(keys.inboxSettings, []);
  render(
    <ConversationDetail
      conversationId={request.id}
      onClose={vi.fn<() => void>()}
      layout="inline"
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

  return { fetchSupport };
}

const facts = () => {
  const card = screen.getByRole("article", { name: "Recorded request" });

  return {
    card,
    definitions: within(card)
      .getAllByRole("definition")
      .map((each) => each.textContent),
  };
};

describe("a recorded request in the conversation", () => {
  it("shows what staff wrote, who asked and how to reach them, apart from later notes", () => {
    open();
    const { card, definitions } = facts();
    expect(within(card).getByText(ACCOUNT)).toBeTruthy();
    expect(within(card).getByText("Asked by phone")).toBeTruthy();
    expect(card.textContent).toContain("Recorded by Ana,");
    expect(card.textContent).toContain(
      "Only staff see this. No email was sent.",
    );
    expect(definitions).toStrictEqual([
      "No name given",
      "+1 555 0100, evenings",
      "Not recorded",
    ]);
    expect(within(card).queryByText("Called back.")).toBeNull();
    expect(screen.getByText("Called back.")).toBeTruthy();
    expect(
      screen.getAllByRole("article", { name: "Recorded request" }),
    ).toHaveLength(1);
  });

  it("says a day as a day and doesn't make up a time", () => {
    open({
      ...recordedRequest,
      channel: "in_person",
      externalContactName: "Jo Writer",
      requestCallback: null,
      requestReceivedOn: "2026-04-14",
    });
    const { card, definitions } = facts();
    expect(within(card).getByText("Asked in person")).toBeTruthy();
    expect(definitions).toStrictEqual([
      "Jo Writer",
      "Not recorded",
      "Apr 14, 2026, time not recorded",
    ]);
  });

  it("offers an internal note and no reply, and says why", async () => {
    open();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Internal note" }));

    await expect(
      screen.findByText(
        "This request came by phone, so it can’t be answered by email here. Notes are visible to the team only.",
      ),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /note/i })).toBeTruthy(),
    );
    expect(screen.queryByRole("tab", { name: /reply/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
  });

  it("leaves an email conversation as it was", () => {
    const mail = { ...supportConversation, id: recordedRequest.id };
    open(mail, [account]);
    expect(
      screen.queryByRole("article", { name: "Recorded request" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
  });
});

describe("a recorded request in the lists", () => {
  it("is named and dated without an address or a message", () => {
    render(
      <BoardCard
        conversation={recordedRequest}
        isSelected={false}
        isDragging={false}
        nowIso={recordedRequest.createdAt}
        onSelect={() => undefined}
        dragHandleProps={{
          draggable: true,
          onDragStart: () => undefined,
          onDragEnd: () => undefined,
        }}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: /A receipt for last year/ })
        .getAttribute("aria-label"),
    ).toContain("from No name given");
    expect(document.querySelector("time")?.getAttribute("datetime")).toBe(
      recordedRequest.createdAt,
    );
  });

  it.each([
    [recordedRequest, "No name givenPhone · +1 555 0100, evenings"],
    [
      {
        ...recordedRequest,
        channel: "in_person" as const,
        externalContactName: "Jo Writer",
        requestCallback: null,
      },
      "Jo WriterIn person",
    ],
    [supportConversation, "Anita Gonzalezanita@example.com"],
    [
      { ...supportConversation, externalContactName: null },
      "anita@example.com",
    ],
  ])("says how it came beside who asked (%#)", (row, words) => {
    const { container } = render(<DonorCell row={row} />);
    expect(container.textContent).toBe(words);
  });

  it("says how to reach the person beside the conversation", () => {
    const { staffWrapper } = supportQueries();
    render(<ConversationContactSidecar conversation={recordedRequest} />, {
      wrapper: staffWrapper,
    });
    expect(screen.getByText("Phone · +1 555 0100, evenings")).toBeTruthy();
    expect(screen.getByText("No name given")).toBeTruthy();
  });
});
