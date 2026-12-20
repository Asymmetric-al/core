import { afterEach, expect, test, vi } from "vitest";
import { seedSupportMacro } from "../../../../../../packages/api/tests/fixtures/support-macro";
import { __resetInMemorySupportHubStore } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { runSupportMacroOnServer } from "../../../../../../packages/api/src/admin/support-hub/mutations/run-macro";

afterEach(__resetInMemorySupportHubStore);

test("reports names and honest unavailable team assignment without IDs or implementation phases", async () => {
  const { adapter, agentId, input } = await seedSupportMacro();
  const assign = vi.fn(adapter.conversations.assign);

  const result = await runSupportMacroOnServer(input, {
    ...adapter,
    conversations: { ...adapter.conversations, assign },
  });

  expect(assign).toHaveBeenCalledExactlyOnceWith({
    conversationId: input.conversationId,
    assigneeAgentId: agentId,
  });

  expect(result.outcomes.map((outcome) => outcome.message)).toEqual([
    "Assigned to Avery.",
    "Added label Receipts.",
    "Skipped: conversations can't be assigned to a team yet.",
  ]);
  expect(result.outcomes[2]?.status).toBe("skipped");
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
