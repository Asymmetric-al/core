// @vitest-environment jsdom
import {
  act,
  cleanup,
  renderHook,
  waitFor,
  render,
  fireEvent,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useResolveSupportConversation } from "../../../../../../../apps/admin/features/support-hub/hooks/use-resolve-support-conversation";
import { supportConversation } from "../support-conversation";
import type { SupportConversation } from "../../../../../../../apps/admin/features/support-hub/types";

import { supportQueries, supportWriteBody } from "../support-fixture";
import { toast } from "../../../../../../../packages/ui/node_modules/sonner/dist/index.js";
import { isObjectValue } from "../../../../../../../packages/auth/guards";

function mountResolve() {
  const start = toast.getHistory().length;
  const notices = () => toast.getHistory().slice(start);
  const { client, wrapper, fetchSupport } = supportQueries();
  const beforeWrite = vi.fn(async (_variables: unknown) => {});
  client.setDefaultOptions({ mutations: { onMutate: beforeWrite } });
  const writes: unknown[] = [];
  const unexpected: string[] = [];
  fetchSupport.mockImplementation(async (path, init) => {
    if (
      path !== "/api/admin/support/conversations/conv-1/status" ||
      init.method !== "PATCH" ||
      writes.length >= 2
    ) {
      unexpected.push(path);
      throw new Error(`Unexpected status request ${path}`);
    }

    const input = supportWriteBody(init);
    writes.push(input);

    return Response.json({
      conversation: { ...supportConversation, ...input },
    });
  });
  onTestFinished(() => expect(unexpected).toEqual([]));

  return {
    ...renderHook(useResolveSupportConversation, { wrapper }),
    writes,
    beforeWrite,
    notices,
  };
}

afterEach(cleanup);

describe("resolve shortcuts", () => {
  it("resolves with Undo restoring status and snooze, and reports failed Undo", async () => {
    const conversation: SupportConversation = {
      ...supportConversation,
      id: "conv-1",
      status: "snoozed",
      snoozedUntil: "2026-11-12T00:00:00Z",
    };

    const { result, writes, beforeWrite, notices } = mountResolve();
    await act(async () => await result.current(conversation));
    expect(writes).toEqual([
      {
        conversationId: "conv-1",
        status: "resolved",
      },
    ]);
    const success = notices()[0];
    assert.isDefined(success);
    expect(success).toMatchObject({
      type: "success",
      title: "Conversation resolved.",
    });

    if (
      !("action" in success) ||
      !isObjectValue(success.action) ||
      !("onClick" in success.action)
    ) {
      throw new Error("Missing Undo action");
    }

    const { onClick, label } = success.action;
    render(
      <button type="button" onClick={onClick}>
        {label}
      </button>,
    );
    const undo = screen.getByRole("button", { name: "Undo" });
    fireEvent.click(undo);
    await waitFor(() =>
      expect(writes.at(-1)).toEqual({
        conversationId: "conv-1",
        status: "snoozed",
        snoozedUntil: conversation.snoozedUntil,
      }),
    );
    beforeWrite.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(undo);
    await waitFor(() =>
      expect(notices()).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Couldn’t undo. The conversation is still resolved.",
        }),
      ),
    );
  });

  it("does nothing for resolved conversations and reports resolve failure", async () => {
    const { result, writes, beforeWrite, notices } = mountResolve();
    await act(
      async () =>
        await result.current({
          ...supportConversation,
          id: "conv",
          status: "resolved",
        }),
    );
    expect(beforeWrite).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
    beforeWrite.mockRejectedValueOnce(new Error("offline"));
    await act(
      async () =>
        await result.current({
          ...supportConversation,
          id: "conv",
          status: "open",
        }),
    );
    await waitFor(() =>
      expect(notices()).toContainEqual(
        expect.objectContaining({
          type: "error",
          title: "Couldn’t resolve the conversation. Try again.",
        }),
      ),
    );
  });
});
