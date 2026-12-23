// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { useDonorHistoryTransactions } from "../../../../packages/database/hooks/donor-history";
import * as reactQuery from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

const queryModule = z.object({
  onlineManager: z.object({
    setOnline: z.function({ input: [z.boolean()] }),
  }),
});

function hasOnlineManager(
  module: typeof reactQuery,
): module is typeof reactQuery & z.infer<typeof queryModule> {
  return queryModule.safeParse(module).success;
}

/**
 * The device's connection, set on TanStack Query's online manager itself, so
 * it holds even before a mounted provider listens for the browser's events.
 */
function setOnline(online: boolean) {
  act(() => {
    if (!hasOnlineManager(reactQuery)) {
      throw new TypeError("Expected TanStack Query's online manager");
    }

    reactQuery.onlineManager.setOnline(online);
  });
}

afterEach(() => {
  cleanup();
  setOnline(true);
});

// Giving history shows its skeleton while `isLoading`, so a first load that
// waits offline must read as loading, not as failed or as an empty history.
test("keeps a first load loading, not failed or empty, while it waits offline for the connection", async () => {
  setOnline(false);
  const { result } = renderHook(() => useDonorHistoryTransactions());
  // Long enough for a load that could run to answer.
  await act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, 200);
      }),
  );
  expect(result.current.status).toBe("loading");
  expect(result.current.isLoading).toBe(true);
  expect(result.current.isError).toBe(false);
  expect(result.current.isReady).toBe(false);
  expect(result.current.data).toEqual([]);

  // The connection returns, so the load runs and answers.
  setOnline(true);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(result.current.isLoading).toBe(false);
  expect(result.current.isError).toBe(false);
  expect(result.current.data.length).toBeGreaterThan(0);
});

test("reads legacy portal gifts over HTTP, preserving the receipt, signed amount and exact incomplete flag", async () => {
  const gift = {
    id: "gift-1",
    date: "2026-02-28",
    amount: -2,
    method: "Card",
    type: "One-Time",
    status: "Reversed",
    designation: { name: "General", type: "general", avatarUrl: null },
    missionary: null,
    fund: null,
    statementYear: null,
    refundedAmountCents: 0,
    reversedAmountCents: 200,
    receiptFile: { state: "reissuing" },
  };

  vi.resetModules();
  vi.stubEnv("NODE_ENV", "development");

  const send = vi.fn(async () =>
    Response.json({ portal: { donations: [gift], donationsComplete: false } }),
  );

  vi.stubGlobal("fetch", send);

  try {
    const { donorHistoryTransactionsCollection: history } =
      await import("../../../../packages/database/collections/donor-history");

    await history.preload();
    expect(send).toHaveBeenCalledWith(
      "/api/donor/portal",
      expect.objectContaining({ method: "GET" }),
    );
    expect(history.get("gift-1")).toMatchObject({
      amount: -2,
      refundedAmount: 0,
      reversedAmountCents: 200,
      statementYear: null,
      receiptFile: { state: "reissuing" },
      olderGiftsOmitted: true,
    });
    send.mockResolvedValueOnce(
      Response.json({
        portal: {
          donations: [
            {
              ...gift,
              id: "gift-2",
              receiptFile: { state: "ready", url: "/receipt" },
            },
          ],
          donationsComplete: null,
        },
      }),
    );
    await history.utils.refetch();
    expect(history.get("gift-2")).toMatchObject({
      receiptFile: { state: "ready", url: "/receipt" },
    });
    expect(history.get("gift-2")).not.toHaveProperty("olderGiftsOmitted");
    await history.cleanup();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

test("one gift with no date does not lose the donor's other gifts", async () => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "development");

  const gift = {
    id: "dated",
    date: "2026-05-01",
    amount: 50,
    designation: { name: "Clean Water", type: "fund", avatarUrl: null },
    receiptFile: null,
    type: "One-Time",
    method: "Card",
    status: "Paid",
  };

  vi.stubGlobal("fetch", async () =>
    Response.json({
      portal: { donations: [gift, { ...gift, id: "undated", date: "" }] },
    }),
  );

  try {
    const { donorHistoryTransactionsCollection: history } =
      await import("../../../../packages/database/collections/donor-history");

    await history.preload();
    expect(history.get("dated")?.date).toBe("2026-05-01");
    expect(history.get("undated")?.date).toBe("");
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
