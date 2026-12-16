import { afterEach, expect, test } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import {
  __resetInMemorySupportHubStore,
  inMemorySupportHubAdapter,
} from "../../src/admin/support-hub/adapter";
import { runSupportMacroOnServer } from "../../src/admin/support-hub/mutations/run-macro";
import { runWithSupportHubRequestContext } from "../../src/admin/support-hub/request-context";

const agentId = "agent-emily-thompson";

const adapter = {
  ...inMemorySupportHubAdapter,
  agents: {
    async list() {
      const agents = await inMemorySupportHubAdapter.agents.list();

      return agents.map((agent) =>
        agent.id === agentId ? { ...agent, name: "Avery" } : agent,
      );
    },
  },
};

afterEach(__resetInMemorySupportHubStore);

async function seedMacro() {
  const label = await adapter.labels.save({
    name: "Receipts",
    slug: "receipts",
    tone: "blue",
    description: null,
  });

  const macro = await adapter.macros.save({
    name: "Route receipts",
    description: null,
    ownerAgentId: null,
    actions: [
      { kind: "assign_agent", agentId },
      { kind: "add_label", labelId: label.id },
      { kind: "assign_team", teamId: "team-secret" },
    ],
  });

  return {
    conversationId: "conv-failed-receipt",
    macroId: macro.id,
    authorAgentId: "author",
  };
}

test("reports names and honest unavailable team assignment without IDs or implementation phases", async () => {
  const input = await seedMacro();
  const result = await runSupportMacroOnServer(input, adapter);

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

test("does not leak adapter errors into action messages", async () => {
  const input = await seedMacro();

  const result = await runSupportMacroOnServer(input, {
    ...adapter,
    conversations: {
      ...adapter.conversations,
      assign: () => Promise.reject(new Error("unknown agent-secret in table")),
    },
  });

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
