// @vitest-environment jsdom

import { useSupportInboxMoves } from "@asym/database/hooks";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  forgetSupportWrites,
  useTransferSupportConversation,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-mutations";
import { supportConversation } from "../support-conversation";
import { pendingSupportResponse, supportQueries } from "../support-fixture";

afterEach(forgetSupportWrites);

test("removes a transferred conversation from open move history before a fresh read returns", async () => {
  const { client, fetchSupport, staffWrapper } = supportQueries();
  const inboxId = "source";
  const base = `/api/admin/support/conversations/${supportConversation.id}`;
  const other = { ...supportConversation, id: "conv-2", subject: "Another" };
  const reason = "Something only a carer should read";
  const key = [...keys.inboxes, inboxId, "moves"];

  const moved = {
    id: "move-1",
    conversationId: supportConversation.id,
    source: "General",
    destination: "Finance",
    reason,
    postedAt: supportConversation.lastMessageAt,
  };

  const kept = {
    ...moved,
    id: "move-2",
    conversationId: other.id,
    reason: "Check receipt",
  };

  const original = { inboxId, moves: [moved, kept] };
  const stale = pendingSupportResponse();
  const fresh = pendingSupportResponse();
  let reads = 0;

  fetchSupport.mockImplementation(async (path) => {
    if (path === `${base}/transfer`) {
      return Response.json({ transferred: true });
    }

    if (path === `/api/admin/support/inboxes/${inboxId}/moves`) {
      reads += 1;

      if (reads === 1) {
        return Response.json(original);
      }

      return await (reads === 2 ? stale : fresh).promise;
    }

    return Response.json({ conversations: [other] });
  });

  const { result } = renderHook(
    () => ({
      history: useSupportInboxMoves(inboxId),
      transfer: useTransferSupportConversation(),
    }),
    { wrapper: staffWrapper },
  );

  await waitFor(() =>
    expect(result.current.history.data).toEqual(original.moves),
  );

  const oldRead = result.current.history.refetch();
  await waitFor(() => expect(reads).toBe(2));

  await act(async () => {
    await result.current.transfer.mutateAsync({
      conversationId: supportConversation.id,
    });
  });
  await waitFor(() => expect(reads).toBeGreaterThan(2));
  expect(client.getQueryData(key)).toEqual([kept]);
  await act(async () => stale.resolve(Response.json(original)));
  expect(client.getQueryData(key)).toEqual([kept]);
  await act(async () => {
    fresh.resolve(Response.json({ inboxId, moves: [kept] }));
    await oldRead;
  });
  expect(result.current.history.data).toEqual([kept]);

  const cached = client
    .getQueryCache()
    .getAll()
    .map(({ state }) => state.data);

  expect(JSON.stringify(cached)).not.toContain(reason);
});
