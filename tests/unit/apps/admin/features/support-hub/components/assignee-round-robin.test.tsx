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
import { afterEach, expect, test, vi } from "vitest";
import { ConversationAssigneeMenu } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationAssigneeMenu";

const mocks = vi.hoisted(() => ({
  run: vi.fn().mockResolvedValue(null),
  info: vi.fn(),
}));

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations",
  () => ({
    useAssignSupportConversation: () => ({
      mutate: vi.fn(),
      heldFor: () => false,
      readAgain: vi.fn(),
    }),
    useApplyRoundRobinAssignment: () => ({
      mutateAsync: mocks.run,
      isPending: false,
    }),
  }),
);

vi.mock("sonner", () => ({ toast: { info: mocks.info, error: vi.fn() } }));

afterEach(cleanup);

test("runs round-robin and explains when no other agent is available", async () => {
  const { staffWrapper, fetchSupport } = supportQueries();
  fetchSupport.mockImplementation(async () =>
    Response.json({
      agents: [
        {
          id: "agent-1",
          name: "Morgan",
          email: "staff@example.test",
          title: null,
          avatarUrl: null,
        },
      ],
    }),
  );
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
    expect(mocks.info).toHaveBeenCalledWith("No other agent is available."),
  );
  expect(mocks.run).toHaveBeenCalledWith({
    conversationId: "conversation-1",
    authorAgentId: "agent-1",
  });
});
