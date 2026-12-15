// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-conversation",
  () => ({
    useSupportConversation: () => ({
      data: undefined,
      isLoading: true,
      isReady: false,
      isError: false,
    }),
  }),
);

afterEach(cleanup);

describe("ConversationDetail sheet loading state", () => {
  it("keeps a visible close control while the conversation is loading", () => {
    const onClose = vi.fn<() => void>();
    render(
      <ConversationDetail
        conversationId="conversation-1"
        layout="sheet"
        onClose={onClose}
      />,
    );

    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
