// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import {
  useDonorRecurring,
  useMonthlyChange,
} from "../../../../packages/database/hooks/donor-recurring";
import type { MonthlyChange } from "../../../../packages/database/hooks/donor-recurring";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const group = "20000000-0000-4000-8000-000000000001";
const key = "20000000-0000-4000-8000-000000000002";
const setupId = "20000000-0000-4000-8000-000000000003";

function monthlyChange() {
  const client = getQueryClient();
  client.clear();
  const list = ["donor", "recurring", "current"];
  client.setQueryData(list, []);

  const { result } = renderHook(() => useMonthlyChange("current", group), {
    wrapper: QueryProvider,
  });

  return {
    submit: result.current.mutateAsync,
    invalidated: () => client.getQueryState(list)?.isInvalidated,
  };
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("refreshes the monthly list only after reading the response for a recorded change", async () => {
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

test("keeps a parked cancellation pending and refreshes the donor list", async () => {
  const recorded = { outcome: "parked", status: "stop_pending", revision: 5 };

  const send = vi
    .fn()
    .mockResolvedValueOnce(Response.json(recorded, { status: 202 }));

  vi.stubGlobal("fetch", send);
  const { submit, invalidated } = monthlyChange();

  await act(async () => {
    await expect(
      submit({ action: "cancel", body: { key, revision: 4 } }),
    ).resolves.toEqual(recorded);
  });

  expect(send).toHaveBeenCalledOnce();
  expect(invalidated()).toBe(true);
});

const refusable: MonthlyChange[] = [
  { action: "skip", body: { key, revision: 4, date: "2027-02-10" } },
  {
    action: "pause",
    body: { key, revision: 4, startsOn: "2027-02-01", resumesOn: null },
  },
  { action: "resume", body: { key, revision: 4, endsOn: "2027-02-01" } },
];

test.each(
  refusable.flatMap((change) => [
    { change, name: change.action, status: 409, refreshed: true },
    { change, name: change.action, status: 500, refreshed: false },
  ]),
)(
  "refreshes the list after a refused $name ($status: $refreshed)",
  async ({ change, status, refreshed }) => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ error: "No." }, { status })),
    );
    const { submit, invalidated } = monthlyChange();

    await act(async () => {
      await expect(submit(change)).rejects.toMatchObject({ status });
    });
    expect(invalidated()).toBe(refreshed);
  },
);

const pausedGifts = z.array(
  z.object({
    group_id: z.uuid(),
    status: z.string(),
    ctrl_state: z.string(),
    pause: z.object({ state: z.string() }),
  }),
);

function PausedGift() {
  const query = useDonorRecurring("current", (rows) => pausedGifts.parse(rows));

  return <p>{query.data?.[0]?.pause.state}</p>;
}

test.each([
  { state: "requested", requests: 2 },
  { state: "resume_requested", requests: 2 },
  { state: "paused", requests: 1 },
  { state: "uncertain", requests: 1 },
  { state: "resume_blocked", requests: 1 },
])(
  "polls a paused gift only while a request is open ($state)",
  async ({ state, requests }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const gift = {
      group_id: group,
      status: "active",
      ctrl_state: "managed",
      pause: { state },
    };

    const send = vi.fn(async () =>
      Response.json({ commitments: [gift], nextCursor: null }),
    );

    vi.stubGlobal("fetch", send);

    render(<PausedGift />, { wrapper: QueryProvider });
    await expect(screen.findByText(state)).resolves.toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(send).toHaveBeenCalledTimes(requests);
  },
);

const endingGifts = z.array(
  z.object({
    group_id: z.uuid(),
    status: z.string(),
    ctrl_state: z.string(),
    line_end: z.string().nullable(),
  }),
);

function EndingGift() {
  const query = useDonorRecurring("current", (rows) => endingGifts.parse(rows));

  return <p>{query.data?.[0] ? String(query.data[0].line_end) : ""}</p>;
}

test.each([
  { state: "requested", requests: 2 },
  { state: "postponed", requests: 1 },
  { state: null, requests: 1 },
])(
  "polls a gift with an ending line only while the provider is asked ($state)",
  async ({ state, requests }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const gift = {
      group_id: group,
      status: "active",
      ctrl_state: "managed",
      line_end: state,
    };

    const send = vi.fn(async () =>
      Response.json({ commitments: [gift], nextCursor: null }),
    );

    vi.stubGlobal("fetch", send);

    render(<EndingGift />, { wrapper: QueryProvider });
    await expect(screen.findByText(String(state))).resolves.toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(send).toHaveBeenCalledTimes(requests);
  },
);

const monthlyStops = z.array(
  z.object({
    group_id: z.uuid(),
    status: z.string(),
    ctrl_state: z.string(),
    stop_failed: z.boolean(),
  }),
);

function PendingStop() {
  const query = useDonorRecurring("current", (rows) =>
    monthlyStops.parse(rows),
  );

  return <p>{query.data?.[0]?.status}</p>;
}

const skippedGifts = z.array(
  z.object({
    group_id: z.uuid(),
    status: z.string(),
    ctrl_state: z.string(),
    skip: z.object({ date: z.iso.date(), state: z.string() }),
  }),
);

function SkippedGift() {
  const query = useDonorRecurring("current", (rows) =>
    skippedGifts.parse(rows),
  );

  return <p>{query.data?.[0]?.skip.state}</p>;
}

test.each([
  { control: "control_lost", requests: 1 },
  { control: "quarantined", requests: 1 },
  { control: "managed", requests: 2 },
])(
  "polls a pending stop only while managed ($control)",
  async ({ control, requests }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const gift = {
      group_id: group,
      status: "stop_pending",
      ctrl_state: control,
      stop_failed: false,
    };

    const send = vi.fn(async () =>
      Response.json({ commitments: [gift], nextCursor: null }),
    );

    vi.stubGlobal("fetch", send);

    render(<PendingStop />, { wrapper: QueryProvider });
    await expect(screen.findByText("stop_pending")).resolves.toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(send).toHaveBeenCalledTimes(requests);
  },
);

test.each([
  { state: "requested", requests: 2 },
  { state: "confirmed", requests: 1 },
  { state: "uncertain", requests: 1 },
  { state: "failed", requests: 1 },
])(
  "polls a skipped gift only while the request is open ($state)",
  async ({ state, requests }) => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });

    const gift = {
      group_id: group,
      status: "active",
      ctrl_state: "managed",
      stop_failed: false,
      skip: { date: "2027-02-10", state },
    };

    const send = vi.fn(async () =>
      Response.json({ commitments: [gift], nextCursor: null }),
    );

    vi.stubGlobal("fetch", send);

    render(<SkippedGift />, { wrapper: QueryProvider });
    await expect(screen.findByText(state)).resolves.toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(send).toHaveBeenCalledTimes(requests);
  },
);

test("reads the card setup separately and refreshes the list only after confirmation", async () => {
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

test("keeps the last confirmed gift when the amount response has no revision", async () => {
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

function SuspendedGifts() {
  const query = useDonorRecurring(
    "assignment",
    (rows) => monthlyStops.parse(rows),
    "suspended",
  );

  return <p>{query.data?.[0]?.status}</p>;
}

test("reads and stops a suspended organization's gifts on the one page's own routes and cache (AL-2671 FR-02)", async () => {
  const gift = {
    group_id: group,
    status: "active",
    ctrl_state: "managed",
    stop_failed: false,
  };

  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ commitments: [gift], nextCursor: null }),
    )
    .mockResolvedValueOnce(
      Response.json({ revision: 5, status: "stop_pending" }, { status: 202 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        commitments: [{ ...gift, status: "stop_pending" }],
        nextCursor: null,
      }),
    );

  vi.stubGlobal("fetch", send);
  const client = getQueryClient();
  client.clear();
  const portalList = ["donor", "recurring", "assignment"];
  client.setQueryData(portalList, []);

  render(<SuspendedGifts />, { wrapper: QueryProvider });
  await expect(screen.findByText("active")).resolves.toBeTruthy();

  const { result } = renderHook(
    () => useMonthlyChange("assignment", group, "suspended"),
    { wrapper: QueryProvider },
  );

  await act(async () => {
    await result.current.mutateAsync({
      action: "cancel",
      body: { key, revision: 4 },
    });
  });

  await expect(screen.findByText("stop_pending")).resolves.toBeTruthy();
  expect(send.mock.calls.map(([path]) => z.string().parse(path))).toEqual([
    "/api/donor/suspended/recurring",
    `/api/donor/suspended/recurring/${group}/cancel`,
    "/api/donor/suspended/recurring",
  ]);
  expect(client.getQueryState(portalList)?.isInvalidated).toBe(false);
});
