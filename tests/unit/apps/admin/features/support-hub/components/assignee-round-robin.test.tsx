// @vitest-environment jsdom
import { supportQueries } from "../support-fixture";
import { supportConversation } from "../support-conversation";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, onTestFinished } from "vitest";
import { ConversationAssigneeMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationAssigneeMenu";

import { toast } from "sonner";

afterEach(cleanup);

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
  });
});
