// @vitest-environment jsdom

import { SupportFailureRecoveryProvider } from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { setPlatform } from "../../../../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import { pendingSupportResponse, supportQueries } from "../support-fixture";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConversationComposer } from "../../../../../../../apps/admin/features/support-hub/components/detail/composer/ConversationComposer";

import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";
import type { Editor } from "@asym/ui/components/shadcn/rich-text-editor";

// ProseMirror reads the platform once at import, so Mod means Meta (Cmd)
// only when the page is a Mac before the editor modules load.
vi.hoisted(() => {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: "MacIntel",
  });
});

const conversation: SupportConversation = {
  id: "conversation-1",
  subject: "Receipt question",
  status: "open",
  tenantId: "fixture-tenant",
  inboxId: "fixture-inbox",
  priority: "normal",
  channel: "email",
  assignee: null,
  team: null,
  externalContactName: "Maria",
  externalContactEmail: "maria@example.test",
  contact: null,
  labels: [],
  unreadCount: 0,
  messageCount: 1,
  firstMessageAt: "2026-04-15T08:00:00.000Z",
  lastMessageAt: "2026-04-15T08:00:00.000Z",
  lastCustomerMessageAt: "2026-04-15T08:00:00.000Z",
  lastMessageDirection: "inbound",
  firstRespondedAt: null,
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolvedAt: null,
  snoozedUntil: null,
  escalatedAt: null,
  boardOrder: 0,
  slaPolicyId: null,
  createdAt: "2026-04-15T08:00:00.000Z",
  updatedAt: "2026-04-15T08:00:00.000Z",
};

function mountComposer() {
  const { client, staffWrapper: Staff, fetchSupport } = supportQueries();
  client.setQueryData(keys.agents, [
    {
      id: "fixture-agent",
      name: "Alex",
      email: "staff@example.test",
      title: null,
      avatarUrl: null,
    },
  ]);
  client.setQueryData(keys.conversation(conversation.id), conversation);
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, []);
  client.setQueryData(keys.replyDesk(conversation.id), { enabled: false });
  const pending = pendingSupportResponse();
  fetchSupport.mockReturnValue(pending.promise);
  render(<ConversationComposer conversation={conversation} />, {
    wrapper: ({ children }) => (
      <Staff>
        <SupportFailureRecoveryProvider>
          {children}
        </SupportFailureRecoveryProvider>
      </Staff>
    ),
  });

  return fetchSupport;
}

beforeEach(() => {
  setPlatform("apple");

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
  setPlatform("other");
});

async function focusedEditorWith(name: string, html: string) {
  const textbox = await screen.findByRole<HTMLElement & { editor?: Editor }>(
    "textbox",
    { name },
  );
  // Tiptap keeps its editor on the editor element for tests.

  const editor = textbox.editor;

  if (!editor) {
    throw new Error(`No editor behind ${name}`);
  }

  await act(async () => {
    editor.commands.setContent(html);
    editor.commands.focus("end");
  });
  await waitFor(() => expect(document.activeElement).toBe(textbox));
  expect(editor.isEditable).toBe(true);

  return editor;
}

describe("Support composer send shortcut on a Mac", () => {
  it.each([
    { tab: "Reply", textbox: "Reply message" },
    { tab: "Internal note", textbox: "Internal note" },
  ])(
    "sends once from the $textbox editor with Cmd+Enter, adding no line break",
    async ({ tab, textbox }) => {
      const send = mountComposer();

      if (tab !== "Reply") {
        fireEvent.click(screen.getByRole("tab", { name: tab }), { detail: 1 });
      }

      const editor = await focusedEditorWith(textbox, "<p>Ready to send.</p>");

      const notTaken = fireEvent.keyDown(editor.view.dom, {
        key: "Enter",
        code: "Enter",
        metaKey: true,
      });

      const path = tab === "Reply" ? "replies" : "notes";
      await waitFor(() =>
        expect(send).toHaveBeenCalledExactlyOnceWith(
          `/api/admin/support/conversations/${conversation.id}/${path}`,
          expect.objectContaining({ method: "POST" }),
        ),
      );
      expect(notTaken).toBe(false);
      expect(JSON.stringify(editor.getJSON())).not.toContain('"hardBreak"');
      expect(editor.getText()).toBe("Ready to send.");
    },
  );

  it("keeps Shift+Enter as a line break", async () => {
    const send = mountComposer();
    const editor = await focusedEditorWith("Reply message", "<p>A line</p>");

    fireEvent.keyDown(editor.view.dom, {
      key: "Enter",
      code: "Enter",
      shiftKey: true,
    });

    expect(JSON.stringify(editor.getJSON())).toContain('"hardBreak"');
    expect(send).not.toHaveBeenCalled();
  });
});
