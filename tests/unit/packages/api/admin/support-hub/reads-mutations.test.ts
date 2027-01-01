import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  __resetInMemorySupportHubStore,
  inMemorySupportHubAdapter,
} from "../../../../../../packages/api/src/admin/support-hub/adapter";

beforeEach(() => {
  __resetInMemorySupportHubStore();
});

afterEach(() => {
  __resetInMemorySupportHubStore();
});

describe("support-hub adapter — reads", () => {
  it("filters conversations by status", async () => {
    const open = await inMemorySupportHubAdapter.conversations.list({
      status: "open",
    });

    expect(open).toMatchObject([{ id: "conv-failed-receipt", status: "open" }]);
  });

  it("returns messages scoped to a conversation", async () => {
    const messages = await inMemorySupportHubAdapter.conversations.listMessages(
      "conv-failed-receipt",
    );

    expect(messages).toMatchObject([
      { id: "msg-failed-receipt-1", conversationId: "conv-failed-receipt" },
    ]);
  });
});

describe("support-hub adapter — mutations", () => {
  it("assigns and unassigns a conversation", async () => {
    const [conversation] = await inMemorySupportHubAdapter.conversations.list(
      {},
    );

    if (!conversation) {
      throw new Error("seed missing");
    }

    const assigned = await inMemorySupportHubAdapter.conversations.assign({
      requestId: "6b1f7a0e-7d0a-4b43-9d7c-3f6d0d6b9a01",
      conversationId: conversation.id,
      assigneeAgentId: "agent-emily-thompson",
      expectedAssigneeAgentId: conversation.assignee?.id ?? null,
    });

    expect(assigned.assignee?.id).toBe("agent-emily-thompson");

    const unassigned = await inMemorySupportHubAdapter.conversations.assign({
      requestId: "6b1f7a0e-7d0a-4b43-9d7c-3f6d0d6b9a01",
      conversationId: conversation.id,
      assigneeAgentId: null,
      expectedAssigneeAgentId: "agent-emily-thompson",
    });

    expect(unassigned.assignee).toBeNull();
  });

  it("flips status to resolved + clears snooze", async () => {
    const [conversation] = await inMemorySupportHubAdapter.conversations.list(
      {},
    );

    if (!conversation) {
      throw new Error("seed missing");
    }

    const resolved = await inMemorySupportHubAdapter.conversations.setStatus({
      conversationId: conversation.id,
      status: "resolved",
    });

    expect(resolved.status).toBe("resolved");
    expect(resolved.snoozedUntil).toBeNull();
    expect(resolved.resolvedAt).not.toBeNull();
  });

  it("toggles a label on the conversation", async () => {
    const [conversation] = await inMemorySupportHubAdapter.conversations.list(
      {},
    );

    if (!conversation) {
      throw new Error("seed missing");
    }

    const target = await inMemorySupportHubAdapter.conversations.toggleLabel({
      conversationId: conversation.id,
      labelId: "label-finance",
      mode: "add",
    });

    expect(target.labels.some((label) => label.id === "label-finance")).toBe(
      true,
    );

    const removed = await inMemorySupportHubAdapter.conversations.toggleLabel({
      conversationId: conversation.id,
      labelId: "label-finance",
      mode: "remove",
    });

    expect(removed.labels.some((label) => label.id === "label-finance")).toBe(
      false,
    );
  });

  it("posts a private note", async () => {
    const [conversation] = await inMemorySupportHubAdapter.conversations.list(
      {},
    );

    if (!conversation) {
      throw new Error("seed missing");
    }

    const message = await inMemorySupportHubAdapter.messages.addPrivateNote({
      conversationId: conversation.id,
      authorAgentId: "agent-emily-thompson",
      bodyText: "Looping in finance.",
    });

    expect(message.type).toBe("note");
    expect(message.isPrivate).toBe(true);
  });

  it("keeps a saved draft out of conversation activity and response metrics", async () => {
    const conversationId = "conv-failed-receipt";
    const { conversations, messages } = inMemorySupportHubAdapter;
    const before = await conversations.get(conversationId);

    const draft = await messages.sendReply({
      conversationId,
      authorAgentId: "agent-emily-thompson",
      mode: "draft",
      payload: { json: null, html: "<p>Draft</p>", text: "Draft" },
    });

    expect(draft.deliveryState).toBe("draft");
    await expect(
      conversations.listMessages(conversationId),
    ).resolves.toContainEqual(draft);
    await expect(conversations.get(conversationId)).resolves.toEqual(before);
  });

  it("keeps a recorded reply queued for compatibility without counting a response (AL-2671 lane A4, N4)", async () => {
    const conversationId = "conv-failed-receipt";

    const reply = await inMemorySupportHubAdapter.messages.sendReply({
      conversationId,
      authorAgentId: "agent-emily-thompson",
      mode: "send",
      payload: { json: null, html: "<p>Hello</p>", text: "Hello" },
    });

    expect(reply.deliveryState).toBe("queued");
    await expect(
      inMemorySupportHubAdapter.conversations.get(conversationId),
    ).resolves.toMatchObject({
      firstRespondedAt: null,
      lastMessageDirection: "inbound",
      messageCount: 2,
    });
  });

  it("creates a label and assigns an id", async () => {
    const label = await inMemorySupportHubAdapter.labels.save({
      name: "Phase 7 test",
      slug: "phase-7-test",
      tone: "blue",
      description: null,
    });

    expect(label.id).toMatch(/^label-/);
  });

  it("creates a macro with action sequence", async () => {
    const macro = await inMemorySupportHubAdapter.macros.save({
      name: "Resolve + label",
      description: null,
      ownerAgentId: null,
      actions: [
        { kind: "set_status", status: "resolved" },
        { kind: "add_label", labelId: "label-finance" },
      ],
    });

    expect(macro.actions).toHaveLength(2);
  });
});
