// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { useSupportReport } from "../../../../../../apps/admin/features/support-hub/hooks/use-support-reports";
import type { SupportReportRequest } from "../../../../../../apps/admin/features/support-hub/types";

import { supportQueries } from "./support-fixture";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { supportHubQueryKeys as keys } from "@asym/database/query-keys";

const care = {
  id: "care",
  name: "Care",
  slug: "care",
  description: null,
  initials: "C",
};

function reportQueries() {
  const queries = supportQueries();
  queries.client.setQueryData(keys.labels, []);
  queries.client.setQueryData(keys.businessHours, []);
  queries.client.setQueryData(keys.reports("volume", null), {
    conversations: [],
    messages: [],
  });

  return queries;
}

const request: SupportReportRequest = {
  slice: "volume",
  scope: { kind: "team" },
  range: { from: "2026-04-01T00:00:00.000Z", to: "2026-05-01T00:00:00.000Z" },
  groupBy: "day",
  businessHoursOnly: false,
};

afterEach(cleanup);

test.each(["agent", "inbox", "label"] as const)(
  "withholds the report while the linked %s is unavailable",
  (kind) => {
    const { client, wrapper, fetchSupport } = reportQueries();
    client.setQueryData(keys.teams, []);
    client.setQueryData(keys.agents, []);
    client.setQueryData(keys.inboxes, []);
    client.setQueryData(keys.reports("volume", "missing"), {
      conversations: [],
      messages: [],
    });

    const { result } = renderHook(
      () => useSupportReport({ ...request, scope: { kind, id: "missing" } }),
      { wrapper },
    );

    expect(fetchSupport).not.toHaveBeenCalled();
    expect(result.current.isReady).toBe(false);
    expect(result.current.isError).toBe(true);
  },
);

test("keeps an unselected team report unavailable instead of presenting All as the team", () => {
  const { client, wrapper, fetchSupport } = reportQueries();
  client.setQueryData(keys.teams, [care]);
  const { result } = renderHook(() => useSupportReport(request), { wrapper });
  expect(fetchSupport).not.toHaveBeenCalled();
  expect(result.current.isReady).toBe(false);
  expect(result.current.isLoading).toBe(true);
});

test("gates a team scope on the teams lookup and retries that failed dependency", async () => {
  const { wrapper, fetchSupport } = reportQueries();
  fetchSupport
    .mockResolvedValueOnce(
      Response.json({ error: "Unavailable" }, { status: 500 }),
    )
    .mockResolvedValueOnce(Response.json({ teams: [care] }));

  const { result } = renderHook(
    () => useSupportReport({ ...request, scope: { kind: "team", id: "care" } }),
    { wrapper },
  );

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/support/teams",
    expect.anything(),
  );
  fetchSupport.mockClear();
  expect(result.current.isError).toBe(true);
  await act(async () => {
    await result.current.refetch();
  });
  expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
    "/api/admin/support/teams",
    expect.anything(),
  );
  expect(fetchSupport).not.toHaveBeenCalledWith(
    "/api/admin/support/reports",
    expect.anything(),
  );
  await waitFor(() => expect(result.current.isReady).toBe(true));
});

test.each([
  ["labels", keys.labels],
  ["business-hours", keys.businessHours],
  ["reports", keys.reports("volume", null)],
])(
  "keeps the report ready when only the %s reread fails, and retries only that read",
  async (read, queryKey) => {
    const { client, wrapper, fetchSupport } = reportQueries();
    client.setQueryData(keys.teams, []);

    const all: SupportReportRequest = { ...request, scope: { kind: "all" } };
    const { result } = renderHook(() => useSupportReport(all), { wrapper });
    expect(result.current).toMatchObject({ isReady: true, isStale: false });

    fetchSupport.mockResolvedValue(
      Response.json({ error: "Unavailable" }, { status: 500 }),
    );
    await act(async () => {
      await client.invalidateQueries({ queryKey, exact: true });
    });
    await waitFor(() => expect(result.current.isStale).toBe(true));
    expect(result.current).toMatchObject({ isReady: true, isError: true });

    fetchSupport.mockClear();
    fetchSupport.mockResolvedValue(
      Response.json({ error: "Denied" }, { status: 403 }),
    );
    await act(async () => {
      await result.current.refetch();
    });
    expect(fetchSupport).toHaveBeenCalledExactlyOnceWith(
      `/api/admin/support/${read}`,
      expect.anything(),
    );
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current).toMatchObject({ isReady: false, isStale: false });
  },
);

test("does not bring back a report a 403 withdrew when the next reread only fails", async () => {
  const client = getQueryClient();
  const { wrapper, fetchSupport } = supportQueries(client);
  const all: SupportReportRequest = { ...request, scope: { kind: "all" } };

  for (const key of [keys.teams, keys.labels, keys.businessHours]) {
    client.setQueryData(key, []);
  }

  const queryKey = keys.reports("volume", null);
  client.setQueryData(queryKey, { conversations: [], messages: [] });
  const { result } = renderHook(() => useSupportReport(all), { wrapper });
  expect(result.current.isReady).toBe(true);

  for (const status of [403, 500]) {
    fetchSupport.mockResolvedValueOnce(
      Response.json({ error: "Failed" }, { status }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey, exact: true });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current).toMatchObject({ isReady: false, isStale: false });
  }

  expect(fetchSupport).toHaveBeenCalledTimes(2);
});

test("names the window only when the server cut the report", async () => {
  const { client, wrapper } = reportQueries();
  client.setQueryData(keys.teams, []);
  const all: SupportReportRequest = { ...request, scope: { kind: "all" } };
  const { result } = renderHook(() => useSupportReport(all), { wrapper });
  expect(result.current.truncatedAt).toBeNull();

  await act(async () => {
    client.setQueryData(keys.reports("volume", null), {
      conversations: [],
      messages: [],
      truncated: true,
      limit: 2000,
    });
  });
  await waitFor(() => expect(result.current.truncatedAt).toBe(2000));
});
