// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ConversationDetail } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationDetail";
import { ConversationTimeline } from "../../../../../../../apps/admin/features/support-hub/components/detail/ConversationTimeline";

import { supportQueries } from "../support-fixture";

function failedRead(status: number) {
  vi.setSystemTime(new Date("2026-11-10T12:00:00.000Z"));
  const { staffWrapper, fetchSupport } = supportQueries();
  fetchSupport.mockImplementation(async () =>
    Response.json({ error: "failed" }, { status }),
  );

  return { staffWrapper, fetchSupport };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test.each(["sheet", "inline"] as const)(
  "offers retry for non-404 detail failure in %s layout",
  async (layout) => {
    const { staffWrapper, fetchSupport } = failedRead(500);
    render(
      <ConversationDetail
        conversationId="c1"
        onClose={vi.fn<() => void>()}
        layout={layout}
      />,
      { wrapper: staffWrapper },
    );
    await expect(
      screen.findByText("Couldn’t load conversation"),
    ).resolves.toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(fetchSupport).toHaveBeenCalledTimes(2);
    expect(fetchSupport).toHaveBeenNthCalledWith(
      2,
      "/api/admin/support/conversations/c1",
      expect.anything(),
    );
  },
);

test("reserves missing-conversation wording for a 404", async () => {
  const { staffWrapper } = failedRead(404);
  render(
    <ConversationDetail
      conversationId="c1"
      onClose={vi.fn<() => void>()}
      layout="inline"
    />,
    { wrapper: staffWrapper },
  );
  await expect(
    screen.findByText("Conversation not found"),
  ).resolves.toBeTruthy();
  expect(screen.queryByText("Couldn’t load conversation")).toBeNull();
});

test("does not turn a failed timeline into no messages", async () => {
  const { staffWrapper, fetchSupport } = failedRead(500);
  render(<ConversationTimeline conversationId="c1" />, {
    wrapper: staffWrapper,
  });
  await expect(
    screen.findByText("Couldn’t load messages"),
  ).resolves.toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(fetchSupport).toHaveBeenCalledTimes(2);
  expect(fetchSupport).toHaveBeenNthCalledWith(
    2,
    "/api/admin/support/conversations/c1/messages",
    expect.anything(),
  );
});
