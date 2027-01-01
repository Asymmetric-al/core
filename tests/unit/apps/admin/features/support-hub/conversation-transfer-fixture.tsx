import type { SupportReplyDesk } from "@asym/api/admin/support-hub/answers";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";

import { ConversationDetail } from "../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { SupportFailureRecoveryProvider } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import type { SupportMessage } from "../../../../../../apps/admin/features/support-hub/types";
import { supportConversation } from "./support-conversation";
import { supportQueries } from "./support-fixture";

export const base = `/api/admin/support/conversations/${supportConversation.id}`;
export const SECRET = "Something only a carer should read";
export const DRAFT = "What I was about to answer";

export const other = {
  ...supportConversation,
  id: "conv-2",
  subject: "Another",
};

export const message: SupportMessage = {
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
  postedAt: supportConversation.createdAt,
  createdAt: supportConversation.createdAt,
  updatedAt: supportConversation.updatedAt,
};

export const destination = {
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

export const desk = {
  enabled: true,
  target: { ...destination, problem: null },
  draft: {
    id: "0b000000-0000-4000-8000-000000000001",
    revision: 1,
    answersMessageId: message.id,
    messagesSeen: 1,
    to: destination.to,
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

export const gone = () =>
  Response.json(
    {
      error: "This conversation was transferred and is no longer in Support.",
      code: "SUPPORT_CONVERSATION_TRANSFERRED",
    },
    { status: 410 },
  );

export function mount(layout: "inline" | "sheet" = "inline") {
  const { client, staffWrapper: Staff, fetchSupport } = supportQueries();
  const onClose = vi.fn<() => void>();

  client.setQueryData(keys.agents, []);
  client.setQueryData(keys.inboxCover, {
    inboxes: [],
    agents: [],
    staff: null,
  });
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

export async function ask() {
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

export function send(dialog: HTMLElement) {
  fireEvent.click(
    within(dialog).getByRole("button", { name: "Transfer & seal" }),
  );
}

export function keptInBrowser({
  client,
}: Pick<ReturnType<typeof mount>, "client">) {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map(({ state }) => state.data),
  );
}

export function transfers(
  fetchSupport: ReturnType<typeof mount>["fetchSupport"],
) {
  return fetchSupport.mock.calls.filter(
    ([path]) => path === `${base}/transfer`,
  );
}
