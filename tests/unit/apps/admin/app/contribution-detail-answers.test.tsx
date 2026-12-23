// @vitest-environment jsdom

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fullContributionDetail } from "./contribution-detail-fixture";
import { useContributionDetail } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";

const DONATION_ID = "00000000-0000-4000-8000-0000000000d1";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderDetailHook() {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryProvider, null, children);

  return renderHook(() => useContributionDetail(DONATION_ID), { wrapper });
}

describe("The contribution detail reads its route's answer through its schema", () => {
  it.each([true, false])(
    "preserves posted-change review permission %s",
    async (allowed) => {
      const contribution = {
        ...fullContributionDetail(DONATION_ID),
        canReviewPostedChanges: allowed,
      };

      fetchMock.mockResolvedValue(
        Response.json({ contribution, requestId: "req-access" }),
      );
      const { result } = renderDetailHook();
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data?.canReviewPostedChanges).toBe(allowed);
    },
  );

  it("reads a whole detail when both viewer flags are absent", async () => {
    const contribution = fullContributionDetail(DONATION_ID);
    fetchMock.mockResolvedValue(
      Response.json({ contribution, requestId: "req-1" }),
    );
    const { result } = renderDetailHook();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toStrictEqual(contribution);
  });

  it.each([
    { canReviewPostedChanges: true },
    { canReviewPostedChanges: false },
    { receiptFileVisible: true },
    { receiptFileVisible: false },
  ])("preserves %j from the detail response", async (viewerFlag) => {
    const contribution = {
      ...fullContributionDetail(DONATION_ID),
      ...viewerFlag,
    };

    fetchMock.mockResolvedValue(
      Response.json({ contribution, requestId: "req-1" }),
    );
    const { result } = renderDetailHook();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toStrictEqual(contribution);
  });

  it.each([
    [
      "with a non-boolean posted-change review flag",
      {
        contribution: {
          ...fullContributionDetail(DONATION_ID),
          canReviewPostedChanges: "false",
        },
        requestId: "req-1",
      },
    ],
    [
      "with a non-boolean receipt file visibility flag",
      {
        contribution: {
          ...fullContributionDetail(DONATION_ID),
          receiptFileVisible: "false",
        },
        requestId: "req-1",
      },
    ],
    ["of the wrong shape", { contribution: { id: DONATION_ID } }],
    [
      "with a payment status the screen does not know",
      {
        contribution: {
          ...fullContributionDetail(DONATION_ID),
          shared: {
            ...fullContributionDetail(DONATION_ID).shared,
            paymentStatus: "settled",
          },
        },
        requestId: "req-1",
      },
    ],
  ])(
    "says the contribution couldn't be read, with no amount, when its answer is %s",
    async (_case, body) => {
      vi.useFakeTimers();
      fetchMock.mockImplementation(async () => Response.json(body));
      const { result } = renderDetailHook();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6900);
      });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(result.current.isError).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(result.current.isError).toBe(true);
      expect(result.current.error?.message).toBe(
        "The contribution couldn’t be read.",
      );
      expect(result.current.data).toBeUndefined();
    },
  );
});
