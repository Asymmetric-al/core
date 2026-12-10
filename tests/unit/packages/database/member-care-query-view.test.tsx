// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  useCareActivity,
  useCarePersonnel,
  useCarePrivateNotes,
  useCareProfile,
  useMemberCareDashboardQuery,
  useMemberCareDetailQuery,
} from "../../../../packages/database/hooks/member-care";
import type {
  MemberCareActivity,
  MemberCareDashboardResponse,
  MemberCareDetailResponse,
  MemberCarePersonnel,
  MemberCarePrivateNote,
} from "../../../../packages/database/hooks/member-care";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";
import { getAdminSurfaceQueryKey } from "../../../../packages/database/query-keys";

const PERSON_ID = "p-1";
const DASHBOARD_URL = "/api/admin/member-care/dashboard";
const DETAIL_URL = `/api/admin/member-care/directory/${PERSON_ID}`;
const DASHBOARD_KEY = getAdminSurfaceQueryKey("memberCareDashboard");
const DETAIL_KEY = [...getAdminSurfaceQueryKey("memberCareDetail"), PERSON_ID];

function person(id: string, name: string): MemberCarePersonnel {
  return {
    id,
    name,
    nameMissing: false,
    location: "Nairobi",
    timezone: "Africa/Nairobi",
    status: "Healthy",
    lastCheckIn: null,
    initials: "AD",
    role: "Field worker",
    region: "Africa",
    healthSignals: {
      emotional: null,
      spiritual: null,
      physical: null,
      financial: null,
    },
    careGaps: [],
  };
}

function activity(id: string, personnelId: string): MemberCareActivity {
  return {
    kind: "activity",
    id,
    personnelId,
    type: "Check-in",
    content: "Called this week",
    date: "2026-12-01",
    authorId: "staff-1",
    authorName: "Jo Staff",
    isPrivate: false,
  };
}

function note(id: string): MemberCarePrivateNote {
  return {
    id,
    personnelId: PERSON_ID,
    content: "Prayer for the family",
    date: "2026-12-01",
    authorId: "staff-1",
    authorName: "Jo Staff",
  };
}

const DASHBOARD: MemberCareDashboardResponse = {
  lastContacts: {},
  personnelTotal: 2,
  personnel: [person(PERSON_ID, "Ana Diaz"), person("p-2", "Ben Ode")],
  activities: [activity("a-1", PERSON_ID), activity("a-2", "p-2")],
  goals: [],
  requirements: [],
};

const DETAIL: MemberCareDetailResponse = {
  personnel: person(PERSON_ID, "Ana Diaz"),
  activities: [activity("a-1", PERSON_ID)],
  privateNotes: [note("n-1")],
  goals: [],
  requirements: [],
};

const QUERY_FIELDS_BESIDE_DATA = [
  "status",
  "fetchStatus",
  "isPending",
  "isSuccess",
  "isError",
  "isLoading",
  "dataUpdatedAt",
  "error",
  "errorUpdatedAt",
  "failureCount",
  "failureReason",
  "errorUpdateCount",
  "isFetched",
  "isFetchedAfterMount",
  "isFetching",
  "isRefetching",
  "isLoadingError",
  "isPaused",
  "isPlaceholderData",
  "isRefetchError",
  "isStale",
  "isEnabled",
] as const;

type QueryFields = Pick<
  | ReturnType<typeof useMemberCareDashboardQuery>
  | ReturnType<typeof useMemberCareDetailQuery>,
  (typeof QUERY_FIELDS_BESIDE_DATA)[number]
>;

type View = QueryFields & { readonly data: unknown; readonly refetch: unknown };

type Case = {
  name: string;
  url: string;
  key: readonly unknown[];
  seed: unknown;
  changed: unknown;
  useView: () => View;
  useRaw: () => QueryFields;
};

const CASES: Case[] = [
  {
    name: "useCarePersonnel",
    url: DASHBOARD_URL,
    key: DASHBOARD_KEY,
    seed: DASHBOARD,
    changed: {
      ...DASHBOARD,
      personnelTotal: 3,
      personnel: [...DASHBOARD.personnel, person("p-3", "Cy Lee")],
    },
    useView: () => useCarePersonnel(),
    useRaw: () => useMemberCareDashboardQuery(),
  },
  {
    name: "useCareActivity",
    url: DASHBOARD_URL,
    key: DASHBOARD_KEY,
    seed: DASHBOARD,
    changed: {
      ...DASHBOARD,
      activities: [...DASHBOARD.activities, activity("a-3", PERSON_ID)],
    },
    useView: () => useCareActivity(PERSON_ID),
    useRaw: () => useMemberCareDashboardQuery(),
  },
  {
    name: "useCareProfile",
    url: DETAIL_URL,
    key: DETAIL_KEY,
    seed: DETAIL,
    changed: { ...DETAIL, personnel: person(PERSON_ID, "Ana Diaz-Ode") },
    useView: () => useCareProfile(PERSON_ID),
    useRaw: () => useMemberCareDetailQuery(PERSON_ID),
  },
  {
    name: "useCarePrivateNotes",
    url: DETAIL_URL,
    key: DETAIL_KEY,
    seed: DETAIL,
    changed: { ...DETAIL, privateNotes: [...DETAIL.privateNotes, note("n-2")] },
    useView: () => useCarePrivateNotes(PERSON_ID),
    useRaw: () => useMemberCareDetailQuery(PERSON_ID),
  },
];

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

function heldAnswers(url: string) {
  const answers: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const requested = input instanceof Request ? input.url : String(input);
      if (requested !== url) return new Response(null, { status: 404 });
      return await new Promise<Response>((resolve) => {
        answers.push(resolve);
      });
    }),
  );
  return {
    answer: (response: Response) => {
      const next = answers.shift();
      if (!next) throw new Error(`No request to ${url} is waiting`);
      next(response);
    },
    waiting: () => answers.length,
  };
}

async function settleNotifications() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

function startRefetch(key: readonly unknown[]) {
  let refetched = Promise.resolve();
  act(() => {
    refetched = getQueryClient().refetchQueries({ queryKey: key });
  });
  return refetched;
}

function fieldsOf(result: QueryFields) {
  return Object.fromEntries(
    QUERY_FIELDS_BESIDE_DATA.map((key) => [key, result[key]]),
  );
}

beforeEach(() => {
  getQueryClient().clear();
});

afterEach(() => {
  globalThis.dispatchEvent(new Event("online"));
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
});

describe.each(CASES)("$name", (hook) => {
  it("forwards every query field but the deprecated isInitialLoading through each result variant, in the query's order", async () => {
    const server = heldAnswers(hook.url);
    const { result } = renderHook(
      () => ({ view: hook.useView(), raw: hook.useRaw() }),
      { wrapper: Wrapper },
    );
    const same = () =>
      expect(fieldsOf(result.current.view)).toEqual(
        fieldsOf(result.current.raw),
      );

    await waitFor(() => expect(server.waiting()).toBe(1));
    expect(result.current.view.isLoading).toBe(true);
    same();

    await act(async () => {
      server.answer(Response.json({ error: "No access" }, { status: 403 }));
    });
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({ isLoadingError: true }),
    );
    same();

    const recovered = startRefetch(hook.key);
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({
        errorUpdateCount: 1,
        isFetching: true,
        isPending: true,
      }),
    );
    same();
    await act(async () => {
      server.answer(Response.json(hook.seed));
      await recovered;
    });
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({ isSuccess: true }),
    );
    same();

    act(() => {
      globalThis.dispatchEvent(new Event("offline"));
    });
    const resumed = startRefetch(hook.key);
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({ isPaused: true }),
    );
    same();

    act(() => {
      globalThis.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({ isRefetching: true }),
    );
    same();

    await act(async () => {
      server.answer(Response.json({ error: "No access" }, { status: 403 }));
      await resumed;
    });
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({ isRefetchError: true }),
    );
    same();
    expect(result.current.view.refetch).toBeTypeOf("function");

    const rawKeys = Object.keys(result.current.raw);
    expect(rawKeys).toContain("isInitialLoading");
    expect(result.current.view).not.toHaveProperty("isInitialLoading");
    const forwardedKeys = rawKeys.filter((key) => key !== "isInitialLoading");
    expect(Object.keys(result.current.view)).toEqual(
      hook.name === "useCarePersonnel"
        ? [
            ...forwardedKeys,
            "personnelTotal",
            "activities",
            "requirements",
            "lastContacts",
          ]
        : forwardedKeys,
    );
  });

  it("forwards the fields of a result cached before it mounted", async () => {
    const server = heldAnswers(hook.url);
    getQueryClient().setQueryData(hook.key, hook.seed, {
      updatedAt: Date.now() - 120_000,
    });
    const { result } = renderHook(
      () => ({ view: hook.useView(), raw: hook.useRaw() }),
      { wrapper: Wrapper },
    );
    await waitFor(() =>
      expect(result.current.raw).toMatchObject({
        isFetched: true,
        isFetchedAfterMount: false,
        isFetching: true,
        isStale: true,
      }),
    );
    expect(fieldsOf(result.current.view)).toEqual(fieldsOf(result.current.raw));
    await act(async () => {
      server.answer(Response.json(hook.seed));
    });
  });

  it("re-renders a consumer of isFetching alone when fetching starts, not when only the data changes", async () => {
    const server = heldAnswers(hook.url);
    getQueryClient().setQueryData(hook.key, hook.seed);
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return hook.useView().isFetching;
      },
      { wrapper: Wrapper },
    );
    const mounted = renders;
    expect(result.current).toBe(false);

    act(() => {
      getQueryClient().setQueryData(hook.key, hook.changed);
    });
    await settleNotifications();
    expect(renders).toBe(mounted);

    const refetched = startRefetch(hook.key);
    await waitFor(() => expect(result.current).toBe(true));
    expect(renders).toBeGreaterThan(mounted);
    await act(async () => {
      server.answer(Response.json(hook.changed));
      await refetched;
    });
  });

  it("re-renders a consumer of data alone when the data changes, not when only fetching starts or ends", async () => {
    const server = heldAnswers(hook.url);
    getQueryClient().setQueryData(hook.key, hook.seed);
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return JSON.stringify(hook.useView().data);
      },
      { wrapper: Wrapper },
    );
    const mounted = renders;
    const before = result.current;

    const refetched = startRefetch(hook.key);
    await waitFor(() => expect(server.waiting()).toBe(1));
    expect(getQueryClient().getQueryState(hook.key)?.fetchStatus).toBe(
      "fetching",
    );
    await act(async () => {
      server.answer(Response.json(hook.seed));
      await refetched;
    });
    await waitFor(() =>
      expect(getQueryClient().getQueryState(hook.key)?.fetchStatus).toBe(
        "idle",
      ),
    );
    await settleNotifications();
    expect(renders).toBe(mounted);

    act(() => {
      getQueryClient().setQueryData(hook.key, hook.changed);
    });
    await waitFor(() => expect(result.current).not.toBe(before));
    expect(renders).toBeGreaterThan(mounted);
  });
});

it("keeps useCareActivity's filtered list the same array across renders while the activities are unchanged", async () => {
  getQueryClient().setQueryData(DASHBOARD_KEY, DASHBOARD);
  const { result, rerender } = renderHook(
    ({ id }: { id?: string }) => useCareActivity(id).data,
    { wrapper: Wrapper, initialProps: { id: PERSON_ID } },
  );
  const first = result.current;
  expect(first.map((entry) => entry.id)).toEqual(["a-1"]);

  rerender({ id: PERSON_ID });
  expect(result.current).toBe(first);

  rerender({ id: undefined });
  expect(result.current).toBe(DASHBOARD.activities);
  expect(result.current.map((entry) => entry.id)).toEqual(["a-1", "a-2"]);
});

it.each([
  {
    name: "useCarePersonnel",
    useBoth: () => ({
      view: useCarePersonnel({ enabled: false }),
      raw: useMemberCareDashboardQuery({ enabled: false }),
    }),
  },
  {
    name: "useCareProfile",
    useBoth: () => ({
      view: useCareProfile(""),
      raw: useMemberCareDetailQuery(""),
    }),
  },
  {
    name: "useCarePrivateNotes",
    useBoth: () => ({
      view: useCarePrivateNotes(""),
      raw: useMemberCareDetailQuery(""),
    }),
  },
])(
  "$name forwards the fields of a query that is not enabled",
  ({ useBoth }) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(useBoth, { wrapper: Wrapper });
    expect(result.current.raw).toMatchObject({
      isPending: true,
      isLoading: false,
      isEnabled: false,
    });
    expect(fieldsOf(result.current.view)).toEqual(fieldsOf(result.current.raw));
    expect(fetchMock).not.toHaveBeenCalled();
  },
);
