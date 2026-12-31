import { afterEach, expect, test, vi } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { seedSupportMacro } from "../../../../../../packages/api/tests/fixtures/support-macro";
import { __resetInMemorySupportHubStore } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { runSupportMacroOnServer } from "../../../../../../packages/api/src/admin/support-hub/mutations/run-macro";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";

afterEach(__resetInMemorySupportHubStore);

test("reports names and honest unavailable team assignment without IDs or implementation phases", async () => {
  const { adapter, agentId, input } = await seedSupportMacro();
  const assign = vi.fn(adapter.conversations.assign);

  const result = await runSupportMacroOnServer(input, {
    ...adapter,
    conversations: { ...adapter.conversations, assign },
  });

  expect(assign).toHaveBeenCalledExactlyOnceWith({
    requestId: assign.mock.lastCall?.[0].requestId,
    conversationId: input.conversationId,
    assigneeAgentId: agentId,
    expectedAssigneeAgentId: "agent-rachel-kim",
  });

  expect(result.outcomes.map((outcome) => outcome.message)).toEqual([
    "Assigned to Avery.",
    "Added label Receipts.",
    "Skipped: conversations can't be assigned to a team yet.",
  ]);
  expect(result.outcomes[2]?.status).toBe("skipped");
  expect(result.ok).toBe(true);

  const conversation = await adapter.conversations.get(input.conversationId);

  expect(conversation?.assignee?.id).toBe(agentId);
  expect(conversation?.labels.map((label) => label.name)).toContain("Receipts");
});

test("delegates to the tenant-scoped macro RPC by default", async () => {
  const input = {
    conversationId: "conversation-secret",
    macroId: "macro-secret",
  };

  const result = { ...input, outcomes: [], ok: true };
  const requests: { path: string; method?: string; body: unknown }[] = [];

  const sessionClient = createFakeSupabaseClient(async (url, init) => {
    const body: unknown = await new Response(init?.body).json();

    requests.push({
      path: postgrestRequestUrl(url).pathname,
      method: init?.method,
      body,
    });

    return Response.json(result);
  });

  await expect(
    runWithSupportHubRequestContext(
      { tenantId: "tenant-a", sessionClient },
      () => runSupportMacroOnServer({ ...input, authorAgentId: "author" }),
    ),
  ).resolves.toEqual(result);
  expect(requests).toEqual([
    {
      path: "/rest/v1/rpc/support_run_macro",
      method: "POST",
      body: {
        p_tenant_id: "tenant-a",
        p_conversation_id: input.conversationId,
        p_macro_id: input.macroId,
      },
    },
  ]);
});

test("does not leak adapter errors into action messages", async () => {
  const { adapter, input } = await seedSupportMacro();

  const assign = vi
    .fn<typeof adapter.conversations.assign>()
    .mockRejectedValue(new Error("unknown agent-secret in table"));

  const result = await runSupportMacroOnServer(input, {
    ...adapter,
    conversations: { ...adapter.conversations, assign },
  });

  expect(assign).toHaveBeenCalledOnce();

  expect(result.outcomes[0]?.message).toBe(
    "Could not complete this action. Try again.",
  );
  expect(result.outcomes.map((outcome) => outcome.status)).toEqual([
    "failed",
    "ok",
    "skipped",
  ]);
  expect(result.ok).toBe(false);
});

test("a legacy untimed snooze fails only its step in the adapter runner", async () => {
  const { adapter, input } = await seedSupportMacro();

  const macro = await adapter.macros.save({
    name: "Old follow-up",
    ownerAgentId: null,
    description: null,
    actions: [
      { kind: "set_status", status: "snoozed" },
      { kind: "set_priority", priority: "high" },
    ],
  });

  const before = await adapter.conversations.get(input.conversationId);

  const result = await runSupportMacroOnServer(
    { ...input, macroId: macro.id },
    adapter,
  );

  expect(result.ok).toBe(false);
  expect(result.outcomes.map((step) => step.status)).toEqual(["failed", "ok"]);
  await expect(
    adapter.conversations.get(input.conversationId),
  ).resolves.toMatchObject({
    status: before?.status,
    snoozedUntil: before?.snoozedUntil,
    priority: "high",
  });
});
