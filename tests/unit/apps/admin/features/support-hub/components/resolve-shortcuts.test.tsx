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
  beforeEach,
  onTestFinished,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { setConversationStatusSchema } from "../../../../../../../packages/api/src/admin/support-hub/schemas";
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

const NOW = "2026-11-09T12:00:00.000Z";
const AN_HOUR_AGO = "2026-11-09T11:00:00.000Z";
const IN_AN_HOUR = "2026-11-09T13:00:00.000Z";
const IN_TWO_HOURS = "2026-11-09T14:00:00.000Z";

function renderUndo(notices: ReturnType<typeof toast.getHistory>) {
  const success = notices[0];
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

  return screen.getByRole("button", { name: "Undo" });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("resolve shortcuts", () => {
  it("resolves with Undo restoring status and snooze, and reports failed Undo", async () => {
    const conversation: SupportConversation = {
      ...supportConversation,
      id: "conv-1",
      status: "snoozed",
      snoozedUntil: IN_AN_HOUR,
    };

    const { result, writes, beforeWrite, notices } = mountResolve();
    await act(async () => await result.current(conversation));
    expect(writes).toEqual([
      {
        conversationId: "conv-1",
        status: "resolved",
      },
    ]);
    const undo = renderUndo(notices());
    fireEvent.click(undo);
    await waitFor(() =>
      expect(writes.at(-1)).toEqual({
        conversationId: "conv-1",
        status: "snoozed",
        snoozedUntil: IN_AN_HOUR,
      }),
    );
    expect(setConversationStatusSchema.safeParse(writes.at(-1)).success).toBe(
      true,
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

  it.each([
    {
      name: "reopens a snooze that ends before Undo is pressed",
      status: "snoozed",
      snoozedUntil: IN_AN_HOUR,
      undoAt: IN_TWO_HOURS,
      restored: "open",
    },
    {
      name: "reopens a snooze that ends at the moment Undo is pressed",
      status: "snoozed",
      snoozedUntil: IN_AN_HOUR,
      undoAt: IN_AN_HOUR,
      restored: "open",
    },
    {
      name: "reopens a snooze that had already ended when it was resolved",
      status: "snoozed",
      snoozedUntil: AN_HOUR_AGO,
      undoAt: NOW,
      restored: "open",
    },
    {
      name: "restores open without a stale wake time",
      status: "open",
      snoozedUntil: AN_HOUR_AGO,
      undoAt: NOW,
      restored: "open",
    },
    {
      name: "restores pending without a stale wake time",
      status: "pending",
      snoozedUntil: AN_HOUR_AGO,
      undoAt: NOW,
      restored: "pending",
    },
  ] as const)("$name", async ({ status, snoozedUntil, undoAt, restored }) => {
    const { result, writes, notices } = mountResolve();
    await act(
      async () =>
        await result.current({ ...supportConversation, status, snoozedUntil }),
    );
    const undo = renderUndo(notices());
    vi.setSystemTime(new Date(undoAt));
    fireEvent.click(undo);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toStrictEqual({
      conversationId: "conv-1",
      status: restored,
    });
    expect(setConversationStatusSchema.safeParse(writes[1]).success).toBe(true);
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
