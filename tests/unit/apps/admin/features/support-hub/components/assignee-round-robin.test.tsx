// @vitest-environment jsdom
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { supportQueries, supportWriteBody } from "../support-fixture";
import { supportConversation } from "../support-conversation";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, onTestFinished } from "vitest";
import { ConversationAssigneeMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationAssigneeMenu";
import {
  forgetSupportWrites,
  useApplyRoundRobinAssignment,
  useRunSupportMacro,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";

import { toast } from "sonner";

afterEach(() => {
  cleanup();
  forgetSupportWrites();
});

test("runs round-robin and explains when no other agent is available", async () => {
  const { client, staffWrapper, fetchSupport } = supportQueries();

  const agent = {
    id: "agent-1",
    name: "Morgan",
    email: "staff@example.test",
    title: null,
    avatarUrl: null,
  };

  const unexpected: string[] = [];
  onTestFinished(() => expect(unexpected).toEqual([]));
  fetchSupport.mockImplementation(async (path, init) => {
    if ((init?.method ?? "GET") === "GET") {
      if (path === "/api/admin/support/agents") {
        return Response.json({ agents: [agent] });
      }

      if (path === "/api/admin/support/inboxes/cover") {
        return Response.json({ inboxes: [], agents: [agent.id], staff: null });
      }

      if (path === "/api/admin/support/conversations") {
        return Response.json({
          conversations: [
            { ...supportConversation, id: "conversation-1", assignee: agent },
          ],
        });
      }
    }

    unexpected.push(path);
    throw new Error(`Unexpected request to ${path}`);
  });
  const prior = toast.getHistory().length;
  const generatedId: unknown = expect.any(Number);
  render(
    <ConversationAssigneeMenu
      conversation={{
        ...supportConversation,
        id: "conversation-1",
        assignee: null,
      }}
    />,
    { wrapper: staffWrapper },
  );
  fireEvent.click(screen.getByRole("button", { name: "Unassigned" }));
  await screen.findByText("Morgan");
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Round-robin assign" }),
  );
  await waitFor(() =>
    expect(toast.getHistory().slice(prior)).toContainEqual({
      type: "info",
      title: "No other agent is available.",
      dismissible: true,
      id: generatedId,
    }),
  );
  expect(
    client
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.variables),
  ).toContainEqual({
    conversationId: "conversation-1",
    authorAgentId: "agent-1",
    expectedAssigneeAgentId: null,
  });
});

test("round-robin and a macro work on an open conversation that the shared list leaves out", async () => {
  const { client, staffWrapper, fetchSupport } = supportQueries();
  const old = { ...supportConversation, id: "old" };
  const sent: [string, ReturnType<typeof supportWriteBody>][] = [];

  const agent = {
    id: "agent-2",
    name: "Sam",
    email: "sam@example.test",
    title: null,
    avatarUrl: null,
  };

  client.setQueryData(keys.conversations, { conversations: [] });
  client.setQueryData(keys.conversation(old.id), old);
  client.setQueryData(keys.agents, [agent]);
  client.setQueryData(keys.cannedResponses, []);
  client.setQueryData(keys.macros, [
    {
      id: "macro-1",
      tenantId: old.tenantId,
      ownerAgentId: null,
      name: "Close it",
      description: null,
      actions: [{ kind: "set_status", status: "resolved" }],
      createdAt: old.createdAt,
      updatedAt: old.updatedAt,
    },
  ]);
  fetchSupport.mockImplementation(async (path, init) => {
    if ((init.method ?? "GET") === "GET") {
      return Response.json({ error: "Not now" }, { status: 503 });
    }

    sent.push([path.split("/").slice(-2).join("/"), supportWriteBody(init)]);

    return path.endsWith("/run-macro")
      ? Response.json({
          result: {
            macroId: "macro-1",
            conversationId: old.id,
            outcomes: [],
            ok: true,
          },
        })
      : Response.json({ conversation: { ...old, assignee: agent } });
  });

  const { result } = renderHook(
    () => ({
      macro: useRunSupportMacro(),
      roundRobin: useApplyRoundRobinAssignment(),
    }),
    { wrapper: staffWrapper },
  );

  await act(async () => {
    await expect(
      result.current.roundRobin.mutateAsync({
        conversationId: old.id,
        expectedAssigneeAgentId: null,
      }),
    ).resolves.toBe(agent.id);
  });
  client.setQueryData(keys.conversation(old.id), old);
  await act(async () => {
    await expect(
      result.current.macro.mutateAsync({
        conversationId: old.id,
        macroId: "macro-1",
      }),
    ).resolves.toMatchObject({ ok: true });
  });

  const requestId: unknown = expect.any(String);

  expect(sent).toEqual([
    [
      "old/assign",
      {
        requestId,
        conversationId: old.id,
        assigneeAgentId: agent.id,
        expectedAssigneeAgentId: null,
        reason: "round_robin",
      },
    ],
    ["old/run-macro", { conversationId: old.id, macroId: "macro-1" }],
  ]);
});
