// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useResolveSupportConversation } from "../../../../../../../apps/admin/features/support-hub/hooks/use-resolve-support-conversation";
import { supportConversation } from "../support-conversation";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

const mocks = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  success:
    vi.fn<
      (message: string, options: { action: { onClick: () => void } }) => void
    >(),
  error: vi.fn(),
}));

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations",
  () => ({
    useSetSupportConversationStatus: () => ({
      mutateAsync: mocks.mutateAsync,
      isPending: false,
    }),
  }),
);

vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mutateAsync.mockResolvedValue({});
});

afterEach(cleanup);

describe("resolve shortcuts", () => {
  it("resolves with Undo restoring status and snooze, and reports failed Undo", async () => {
    const conversation: SupportConversation = {
      ...supportConversation,
      id: "conv-1",
      status: "snoozed",
      snoozedUntil: "2026-11-12T00:00:00Z",
    };

    const { result } = renderHook(useResolveSupportConversation);
    await act(async () => await result.current(conversation));
    expect(mocks.mutateAsync).toHaveBeenCalledWith({
      conversationId: "conv-1",
      status: "resolved",
    });
    const success = mocks.success.mock.calls[0];
    assert.isDefined(success);
    const undo = success[1].action.onClick;
    await act(async () => {
      undo();
    });
    expect(mocks.mutateAsync).toHaveBeenLastCalledWith({
      conversationId: "conv-1",
      status: "snoozed",
      snoozedUntil: conversation.snoozedUntil,
    });
    mocks.mutateAsync.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      undo();
    });
    expect(mocks.error).toHaveBeenCalledWith(
      "Couldn’t undo. The conversation is still resolved.",
    );
  });

  it("does nothing for resolved conversations and reports resolve failure", async () => {
    const { result } = renderHook(useResolveSupportConversation);
    await act(
      async () =>
        await result.current({
          ...supportConversation,
          id: "conv",
          status: "resolved",
        }),
    );
    expect(mocks.mutateAsync).not.toHaveBeenCalled();
    mocks.mutateAsync.mockRejectedValueOnce(new Error("offline"));
    await act(
      async () =>
        await result.current({
          ...supportConversation,
          id: "conv",
          status: "open",
        }),
    );
    expect(mocks.error).toHaveBeenCalledWith(
      "Couldn’t resolve the conversation. Try again.",
    );
  });
});
