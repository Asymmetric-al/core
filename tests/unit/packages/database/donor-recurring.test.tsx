/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import React from "react";
import { afterEach, expect, it, vi } from "vitest";

import { useMonthlyChange } from "../../../../packages/database/hooks/donor-recurring";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

const group = "20000000-0000-4000-8000-000000000001";
const key = "20000000-0000-4000-8000-000000000002";
const setupId = "20000000-0000-4000-8000-000000000003";

function monthlyChange() {
  const client = new QueryClient();
  const list = ["donor", "recurring", "current"];
  client.setQueryData(list, []);

  const { result } = renderHook(() => useMonthlyChange("current", group), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });

  return {
    submit: result.current.mutateAsync,
    invalidated: () => client.getQueryState(list)?.isInvalidated,
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("refreshes the monthly list only after reading the response for a recorded change", async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ revision: 5, status: "stop_pending" }, { status: 202 }),
    );

  vi.stubGlobal("fetch", send);
  const { submit, invalidated } = monthlyChange();
  const body = { key, revision: 4 };

  await act(async () => {
    await expect(submit({ action: "cancel", body })).resolves.toEqual({
      revision: 5,
      status: "stop_pending",
    });
  });
  expect(send).toHaveBeenCalledWith(
    `/api/donor/recurring/${group}/cancel`,
    expect.objectContaining({ method: "POST", body: JSON.stringify(body) }),
  );
  expect(invalidated()).toBe(true);
});

it("reads the card setup separately and refreshes the list only after confirmation", async () => {
  const setup = {
    account: "acct_Test",
    setupId,
    setupIntentId: "seti_Test",
    clientSecret: "example",
    publishableKey: "example",
  };

  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(setup))
      .mockResolvedValueOnce(Response.json({ revision: 5 }, { status: 202 })),
  );
  const { submit, invalidated } = monthlyChange();
  await act(async () => {
    await expect(
      submit({ action: "payment-method/setup", body: { revision: 4 } }),
    ).resolves.toEqual(setup);
  });
  expect(invalidated()).toBe(false);
  await act(async () => {
    await expect(
      submit({
        action: "payment-method/confirm",
        body: { key, revision: 4, setupId, setupIntentId: setup.setupIntentId },
      }),
    ).resolves.toEqual({ revision: 5 });
  });
  expect(invalidated()).toBe(true);
});

it("keeps the last confirmed gift when the amount response has no revision", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ effectiveDate: "2027-02-20" }, { status: 202 }),
      ),
  );
  const { submit, invalidated } = monthlyChange();
  await act(async () => {
    await expect(
      submit({
        action: "amount",
        body: { key, revision: 4, lineId: setupId, cents: 1250, fee: 0 },
      }),
    ).rejects.toThrow("unexpected response");
  });
  expect(invalidated()).toBe(false);
});
