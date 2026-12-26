// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DonorPortalSnapshot } from "../../../../packages/database/hooks/donor-portal";

interface PortalAnswers {
  body: unknown;
  getStatus: number;
  getBody: unknown;
  getCalls: number;
  getHandler: ((init?: RequestInit) => Promise<Response> | Response) | null;
}

const answers: PortalAnswers = {
  body: {},
  getStatus: 200,
  getBody: {},
  getCalls: 0,
  getHandler: null,
};

function jsonReply(body: unknown, status: number) {
  return Response.json(body, {
    status,
    headers: { "content-type": "text/plain;charset=UTF-8" },
  });
}

const respond: typeof fetch = async (path, init) => {
  if (path !== "/api/donor/portal") {
    throw new Error("Unexpected donor route");
  }

  if ((init?.method ?? "GET") === "GET") {
    answers.getCalls += 1;

    if (answers.getHandler) {
      return await answers.getHandler(init);
    }

    return jsonReply(answers.getBody, answers.getStatus);
  }

  if (init?.method !== "PATCH") {
    throw new Error("Unexpected portal request");
  }

  return jsonReply(answers.body, 200);
};

const { useDonorPortalSnapshot, useUpdateDonorPortal } =
  await import("../../../../packages/database/hooks/donor-portal");

const { getQueryClient } =
  await import("../../../../packages/database/providers/query-client");

const { QueryProvider } =
  await import("../../../../packages/database/providers/query-provider");

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"];

function makeSnapshot(): DonorPortalSnapshot &
  Required<Pick<DonorPortalSnapshot, "profile" | "donor">> {
  return {
    profile: {
      id: "profile-1",
      displayName: "Jane Doe",
      email: "jane@example.test",
      phone: "555-0100",
      avatarUrl: "https://example.test/jane.png",
    },
    donor: {
      id: "donor-1",
      status: "active",
      joinedDate: "2025-01-01",
      preferredContact: "email",
      receiptEmailFrequency: "per_gift",
      defaultUpdateFrequency: "monthly",
      preferredLanguage: "en",
      doNotContact: false,
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: {
        causes: ["water"],
        defaultAnonymousToRecipient: true,
      },
      address: {
        street: "12 Elm St",
        street2: "",
        city: "Portland",
        state: "OR",
        zip: "97201",
        country: "US",
      },
      stripeCustomerConfigured: false,
    },
    summary: {
      yearToDateCents: 10_000,
      lifetimeGivenCents: 30_000,
      giftCount: 3,
      activeRecurringGiftCount: 1,
      supportedDesignationCount: 1,
      receiptCount: 3,
      statementYears: [2026],
      latestImpactLabel: null,
    },
    donations: [],
    recurringGifts: [],
    paymentMethods: [],
    feedPreferences: {
      showOrgPosts: true,
      showMissionaryPosts: true,
      followOrg: true,
      emailOrgPosts: true,
      emailMissionaryPosts: true,
      pushOrgPosts: false,
      pushMissionaryPosts: false,
    },
  };
}

function Wrapper({ children }: { children: React.ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

beforeEach(() => {
  vi.stubGlobal("fetch", respond);
  answers.body = {};
  answers.getStatus = 200;
  answers.getBody = {};
  answers.getCalls = 0;
  answers.getHandler = null;
  const queryClient = getQueryClient();
  queryClient.clear();
  queryClient.setDefaultOptions({
    queries: {
      ...queryClient.getDefaultOptions().queries,
      retry: false,
    },
  });
});

function deferredResponse() {
  const { promise, resolve } = Promise.withResolvers<Response>();

  return { promise, resolve };
}

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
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
      await result.current.mutateAsync({ newsOptOut: true });
    });
    const state = getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY);
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      shown,
    );
    expect(state?.isInvalidated).toBe(true);
  });

  it("applies committed profile, preference, and address fields onto the cached snapshot when portal is null", async () => {
    getQueryClient().setQueryData(DONOR_PORTAL_QUERY_KEY, makeSnapshot());
    answers.body = { portal: null, saved: true, refreshError: "Try again." };

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({
        firstName: "Janet",
        lastName: "Smith",
        phone: "555-0199",
        avatarUrl: null,
        newsOptOut: true,
        doNotContact: true,
        preferredContact: "phone",
        receiptEmailFrequency: "annual",
        defaultUpdateFrequency: null,
        preferredLanguage: "es",
        givingPreferences: { defaultAnonymousToRecipient: false },
        address: { city: "Seattle", state: "WA" },
      });
    });

    const cached = getQueryClient().getQueryData<DonorPortalSnapshot>(
      DONOR_PORTAL_QUERY_KEY,
    );

    expect(cached?.profile).toMatchObject({
      displayName: "Janet Smith",
      phone: "555-0199",
      avatarUrl: null,
    });
    expect(cached?.donor).toMatchObject({
      newsOptOut: true,
      doNotContact: true,
      preferredContact: "phone",
      receiptEmailFrequency: "annual",
      defaultUpdateFrequency: null,
      preferredLanguage: "es",
      givingPreferences: {
        causes: ["water"],
        defaultAnonymousToRecipient: false,
      },
      address: {
        street: "12 Elm St",
        street2: "",
        city: "Seattle",
        state: "WA",
        zip: "97201",
        country: "US",
      },
    });
    expect(
      getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY)?.isInvalidated,
    ).toBe(true);

    await act(async () => {
      await result.current.mutateAsync({
        displayName: "Dr. Janet Smith",
        address: null,
      });
    });

    const updated = getQueryClient().getQueryData<DonorPortalSnapshot>(
      DONOR_PORTAL_QUERY_KEY,
    );

    expect(updated?.profile?.displayName).toBe("Dr. Janet Smith");
    expect(updated?.donor?.address).toBeNull();
  });

  it("Audit C1 F8.3: keeps an explicit display name the server keeps, and builds the shown name from a full-name-only profile as the server does", async () => {
    const withNames = (profile: Partial<DonorPortalSnapshot["profile"]>) => {
      const snapshot = makeSnapshot();
      snapshot.profile = { ...snapshot.profile, ...profile };

      return snapshot;
    };

    answers.body = { portal: null, saved: true, refreshError: "Try again." };

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    const cachedProfile = () =>
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.profile;

    getQueryClient().setQueryData(
      DONOR_PORTAL_QUERY_KEY,
      withNames({
        displayName: "Mimi",
        firstName: "Jane",
        lastName: "Doe",
        fullName: "Jane Doe",
      }),
    );
    await act(async () => {
      await result.current.mutateAsync({ firstName: "Janet" });
    });
    expect(cachedProfile()).toMatchObject({
      displayName: "Mimi",
      firstName: "Janet",
      lastName: "Doe",
    });

    getQueryClient().setQueryData(
      DONOR_PORTAL_QUERY_KEY,
      withNames({
        displayName: "Mary Ann Lee",
        firstName: null,
        lastName: null,
        fullName: "Mary Ann Lee",
      }),
    );
    await act(async () => {
      await result.current.mutateAsync({ lastName: "Smith" });
    });
    expect(cachedProfile()).toMatchObject({
      displayName: "Mary Smith",
      firstName: "Mary",
      lastName: "Smith",
      fullName: "Mary Smith",
    });
  });

  it("retains committed fields in cache even when the invalidated background refetch fails", async () => {
    const initial = makeSnapshot();
    answers.getStatus = 200;
    answers.getBody = { portal: initial };

    const { result } = renderHook(
      () => ({
        snapshot: useDonorPortalSnapshot(),
        update: useUpdateDonorPortal(),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(result.current.snapshot.data?.profile?.displayName).toBe(
        "Jane Doe",
      ),
    );

    answers.body = {
      portal: null,
      saved: true,
      refreshError: "Could not refresh",
    };
    answers.getStatus = 500;
    answers.getBody = { error: "Refresh failed" };

    await act(async () => {
      await result.current.update.mutateAsync({
        firstName: "Janet",
        lastName: "Smith",
        displayName: "Janet Smith",
        newsOptOut: true,
      });
    });

    await waitFor(() => expect(answers.getCalls).toBe(2));
    await waitFor(() => expect(result.current.snapshot.error).toBeTruthy());

    expect(result.current.snapshot.data?.profile?.displayName).toBe(
      "Janet Smith",
    );
    expect(result.current.snapshot.data?.donor?.newsOptOut).toBe(true);
  });

  it("lifts do-not-email on the cached snapshot only when news is turned on", async () => {
    const initial = makeSnapshot();
    getQueryClient().setQueryData(DONOR_PORTAL_QUERY_KEY, {
      ...initial,
      donor: { ...initial.donor, doNotEmail: true },
    });
    answers.body = { portal: null, saved: true, refreshError: "Try again." };

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    const donor = () =>
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor;

    await act(async () => {
      await result.current.mutateAsync({ newsOptOut: true });
    });
    expect(donor()).toMatchObject({ doNotEmail: true, newsOptOut: true });

    await act(async () => {
      await result.current.mutateAsync({ newsOptOut: false });
    });
    expect(donor()).toMatchObject({ doNotEmail: false, newsOptOut: false });
  });

  it("does not republish a delayed save over a newer refused read", async () => {
    const saved = deferredResponse();
    const started = Promise.withResolvers<undefined>();

    const transport: typeof fetch = (path, init) => {
      if (init?.method === "PATCH") {
        started.resolve(undefined);

        return saved.promise;
      }

      return respond(path, init);
    };

    vi.stubGlobal("fetch", transport);
    answers.getBody = { portal: makeSnapshot() };

    const { result } = renderHook(
      () => ({
        snapshot: useDonorPortalSnapshot(),
        update: useUpdateDonorPortal(),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(result.current.snapshot.isSuccess).toBe(true));
    const save = result.current.update.mutateAsync({ newsOptOut: true });
    await started.promise;
    answers.getStatus = 403;
    answers.getBody = { error: "Unavailable" };
    await act(async () => {
      await result.current.snapshot.refetch();
    });

    const state = () => getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY);
    expect(state()?.data).toBeUndefined();
    await act(async () => {
      saved.resolve(jsonReply({ saved: true, portal: makeSnapshot() }, 200));
      await expect(save).resolves.toMatchObject({ saved: true });
    });

    expect(state()?.data).toBeUndefined();
    expect(state()?.error).toMatchObject({ status: 403 });
    expect(answers.getCalls).toBe(2);
  });

  it("keeps the last authorized snapshot when the refreshed JSON is unreadable", async () => {
    answers.getBody = { portal: makeSnapshot() };

    const { result } = renderHook(() => useDonorPortalSnapshot(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    const shown = result.current.data;
    answers.getHandler = () => new Response("{");

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toEqual(shown);
  });

  it("stores the refreshed portal when the save returns one", async () => {
    const fresh = { summary: { giftCount: 4 } };
    answers.body = { portal: fresh, saved: true };

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({ newsOptOut: false });
    });
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      fresh,
    );
  });

  it("prevents an in-flight Save 1 background refetch from overwriting Save 2's fresh portal", async () => {
    const initial = makeSnapshot();

    const staleAfterSave1: DonorPortalSnapshot = {
      ...makeSnapshot(),
      donor: { ...initial.donor, newsOptOut: true },
    };

    const freshAfterSave2: DonorPortalSnapshot = {
      ...makeSnapshot(),
      donor: { ...initial.donor, newsOptOut: false },
    };

    const save1Refetch = deferredResponse();
    let save1Signal: AbortSignal | null | undefined;

    answers.getHandler = (init) => {
      if (answers.getCalls === 1) {
        return jsonReply({ portal: initial }, 200);
      }

      save1Signal = init?.signal;

      return save1Refetch.promise;
    };

    const { result } = renderHook(
      () => ({
        snapshot: useDonorPortalSnapshot(),
        update: useUpdateDonorPortal(),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(result.current.snapshot.data?.donor?.newsOptOut).toBe(false),
    );

    answers.body = {
      portal: null,
      saved: true,
      refreshError: "Could not refresh",
    };
    await act(async () => {
      await result.current.update.mutateAsync({ newsOptOut: true });
    });

    await waitFor(() => expect(answers.getCalls).toBe(2));
    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor?.newsOptOut,
    ).toBe(true);

    answers.body = { portal: freshAfterSave2, saved: true };
    await act(async () => {
      await result.current.update.mutateAsync({ newsOptOut: false });
    });

    await act(async () => {
      save1Refetch.resolve(jsonReply({ portal: staleAfterSave1 }, 200));
      await Promise.resolve();
    });

    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor?.newsOptOut,
    ).toBe(false);
    await waitFor(() =>
      expect(result.current.snapshot.data?.donor?.newsOptOut).toBe(false),
    );
    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor?.newsOptOut,
    ).toBe(false);
    expect(save1Signal?.aborted).toBe(true);
  });

  it("prevents an in-flight Save 1 background refetch from overwriting Save 2's committed patch when Save 2 also returns portal null", async () => {
    const initial = makeSnapshot();

    const staleAfterSave1: DonorPortalSnapshot = {
      ...makeSnapshot(),
      profile: { ...initial.profile, displayName: "Jane Doe" },
      donor: { ...initial.donor, newsOptOut: true },
    };

    const save1Refetch = deferredResponse();
    const save2Refetch = deferredResponse();
    let save1Signal: AbortSignal | null | undefined;

    answers.getHandler = (init) => {
      if (answers.getCalls === 1) {
        return jsonReply({ portal: initial }, 200);
      }

      if (answers.getCalls === 2) {
        save1Signal = init?.signal;

        return save1Refetch.promise;
      }

      return save2Refetch.promise;
    };

    const { result } = renderHook(
      () => ({
        snapshot: useDonorPortalSnapshot(),
        update: useUpdateDonorPortal(),
      }),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(result.current.snapshot.data?.donor?.newsOptOut).toBe(false),
    );

    answers.body = {
      portal: null,
      saved: true,
      refreshError: "Could not refresh",
    };
    await act(async () => {
      await result.current.update.mutateAsync({ newsOptOut: true });
    });
    await waitFor(() => expect(answers.getCalls).toBe(2));

    await act(async () => {
      await result.current.update.mutateAsync({
        displayName: "Janet Smith",
        newsOptOut: false,
      });
    });
    await waitFor(() => expect(answers.getCalls).toBe(3));
    expect(save1Signal?.aborted).toBe(true);

    await act(async () => {
      save1Refetch.resolve(jsonReply({ portal: staleAfterSave1 }, 200));
      await Promise.resolve();
    });

    const cached = getQueryClient().getQueryData<DonorPortalSnapshot>(
      DONOR_PORTAL_QUERY_KEY,
    );

    expect(cached?.donor?.newsOptOut).toBe(false);
    expect(cached?.profile?.displayName).toBe("Janet Smith");

    const freshAfterSave2: DonorPortalSnapshot = {
      ...makeSnapshot(),
      profile: { ...initial.profile, displayName: "Janet Smith" },
      donor: { ...initial.donor, newsOptOut: false },
    };

    await act(async () => {
      save2Refetch.resolve(jsonReply({ portal: freshAfterSave2 }, 200));
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(result.current.snapshot.data?.profile?.displayName).toBe(
        "Janet Smith",
      ),
    );
    expect(result.current.snapshot.data?.donor?.newsOptOut).toBe(false);
  });
});
