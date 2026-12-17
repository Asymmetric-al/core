// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";

import { supportQueries, pendingSupportResponse } from "../support-fixture";

afterEach(cleanup);

describe("ConversationDetail sheet loading state", () => {
  it("keeps a visible close control while the conversation is loading", () => {
    const { wrapper, fetchSupport } = supportQueries();
    const read = pendingSupportResponse();
    fetchSupport.mockReturnValue(read.promise);
    const onClose = vi.fn<() => void>();
    render(
      <ConversationDetail
        conversationId="conversation-1"
        layout="sheet"
        onClose={onClose}
      />,
      { wrapper },
    );
    expect(fetchSupport).toHaveBeenCalledWith(
      "/api/admin/support/conversations/conversation-1",
      expect.objectContaining({
        credentials: "same-origin",
        cache: "no-store",
      }),
    );

    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
