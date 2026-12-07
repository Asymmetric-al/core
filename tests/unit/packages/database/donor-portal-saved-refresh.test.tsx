/** @vitest-environment jsdom */

import { act, cleanup, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answers = vi.hoisted(() => ({ body: {} as unknown }));

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch: async () =>
    new Response(JSON.stringify(answers.body), { status: 200 }),
}));

const { useUpdateDonorPortal } =
  await import("../../../../packages/database/hooks/donor-portal");
const { getQueryClient } =
  await import("../../../../packages/database/providers/query-client");
const { QueryProvider } =
  await import("../../../../packages/database/providers/query-provider");

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"];

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
});

describe("the donor settings save when the portal refresh fails (AL-2681 WP8c-2 Piece 7b)", () => {
  it("keeps the shown portal and marks it stale instead of replacing it with nothing", async () => {
    const shown = { summary: { giftCount: 3 } };
    getQueryClient().setQueryData(DONOR_PORTAL_QUERY_KEY, shown);
    answers.body = { portal: null, saved: true, refreshError: "Try again." };
    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });
    await act(async () => {
      await result.current.mutateAsync({ doNotEmail: true });
    });
    const state = getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY);
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      shown,
    );
    expect(state?.isInvalidated).toBe(true);
  });

  it("stores the refreshed portal when the save returns one", async () => {
    const fresh = { summary: { giftCount: 4 } };
    answers.body = { portal: fresh, saved: true };
    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });
    await act(async () => {
      await result.current.mutateAsync({ doNotEmail: false });
    });
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      fresh,
    );
  });
});
