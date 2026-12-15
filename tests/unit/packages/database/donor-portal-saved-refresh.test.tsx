/** @vitest-environment jsdom */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DonorPortalSnapshot } from "../../../../packages/database/hooks/donor-portal";

const answers: {
  body: unknown;
  getStatus: number;
  getBody: unknown;
  getCalls: number;
  getHandler: ((init?: RequestInit) => Promise<Response> | Response) | null;
} = { body: {}, getStatus: 200, getBody: {}, getCalls: 0, getHandler: null };

const respond: typeof fetch = async (path, init) => {
  if (path !== "/api/donor/portal") {
    throw new Error("Unexpected donor route");
  }

  if ((init?.method ?? "GET") === "GET") {
    answers.getCalls += 1;

    if (answers.getHandler) {
      return await answers.getHandler(init);
    }

    return new Response(JSON.stringify(answers.getBody), {
      status: answers.getStatus,
    });
  }

  if (init?.method !== "PATCH") {
    throw new Error("Unexpected portal request");
  }

  return new Response(JSON.stringify(answers.body), { status: 200 });
};

const { useDonorPortalSnapshot, useUpdateDonorPortal } =
  await import("../../../../packages/database/hooks/donor-portal");

const { getQueryClient } =
  await import("../../../../packages/database/providers/query-client");

const { QueryProvider } =
  await import("../../../../packages/database/providers/query-provider");

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"];

function makeSnapshot(): DonorPortalSnapshot {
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
  let resolve!: (response: Response) => void;

  const promise = new Promise<Response>((settle) => {
    resolve = settle;
  });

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
      await result.current.mutateAsync({ doNotEmail: true });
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
        doNotEmail: true,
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
      doNotEmail: true,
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

    expect(updated?.profile.displayName).toBe("Dr. Janet Smith");
    expect(updated?.donor.address).toBeNull();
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
      expect(result.current.snapshot.data?.profile.displayName).toBe(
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
        doNotEmail: true,
      });
    });

    await waitFor(() => expect(answers.getCalls).toBe(2));
    await waitFor(() => expect(result.current.snapshot.error).toBeTruthy());

    expect(result.current.snapshot.data?.profile.displayName).toBe(
      "Janet Smith",
    );
    expect(result.current.snapshot.data?.donor.doNotEmail).toBe(true);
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

  it("prevents an in-flight Save 1 background refetch from overwriting Save 2's fresh portal", async () => {
    const initial = makeSnapshot();

    const staleAfterSave1: DonorPortalSnapshot = {
      ...makeSnapshot(),
      donor: { ...initial.donor, doNotEmail: true },
    };

    const freshAfterSave2: DonorPortalSnapshot = {
      ...makeSnapshot(),
      donor: { ...initial.donor, doNotEmail: false },
    };

    const save1Refetch = deferredResponse();
    let save1Signal: AbortSignal | null | undefined;

    answers.getHandler = (init) => {
      if (answers.getCalls === 1) {
        return new Response(JSON.stringify({ portal: initial }), {
          status: 200,
        });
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
      expect(result.current.snapshot.data?.donor.doNotEmail).toBe(false),
    );

    answers.body = {
      portal: null,
      saved: true,
      refreshError: "Could not refresh",
    };
    await act(async () => {
      await result.current.update.mutateAsync({ doNotEmail: true });
    });

    await waitFor(() => expect(answers.getCalls).toBe(2));
    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor.doNotEmail,
    ).toBe(true);

    answers.body = { portal: freshAfterSave2, saved: true };
    await act(async () => {
      await result.current.update.mutateAsync({ doNotEmail: false });
    });

    await act(async () => {
      save1Refetch.resolve(
        new Response(JSON.stringify({ portal: staleAfterSave1 }), {
          status: 200,
        }),
      );
      await Promise.resolve();
    });

    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor.doNotEmail,
    ).toBe(false);
    await waitFor(() =>
      expect(result.current.snapshot.data?.donor.doNotEmail).toBe(false),
    );
    expect(
      getQueryClient().getQueryData<DonorPortalSnapshot>(DONOR_PORTAL_QUERY_KEY)
        ?.donor.doNotEmail,
    ).toBe(false);
    expect(save1Signal?.aborted).toBe(true);
  });

  it("prevents an in-flight Save 1 background refetch from overwriting Save 2's committed patch when Save 2 also returns portal null", async () => {
    const initial = makeSnapshot();

    const staleAfterSave1: DonorPortalSnapshot = {
      ...makeSnapshot(),
      profile: { ...initial.profile, displayName: "Jane Doe" },
      donor: { ...initial.donor, doNotEmail: true },
    };

    const save1Refetch = deferredResponse();
    const save2Refetch = deferredResponse();
    let save1Signal: AbortSignal | null | undefined;

    answers.getHandler = (init) => {
      if (answers.getCalls === 1) {
        return new Response(JSON.stringify({ portal: initial }), {
          status: 200,
        });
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
      expect(result.current.snapshot.data?.donor.doNotEmail).toBe(false),
    );

    answers.body = {
      portal: null,
      saved: true,
      refreshError: "Could not refresh",
    };
    await act(async () => {
      await result.current.update.mutateAsync({ doNotEmail: true });
    });
    await waitFor(() => expect(answers.getCalls).toBe(2));

    await act(async () => {
      await result.current.update.mutateAsync({
        displayName: "Janet Smith",
        doNotEmail: false,
      });
    });
    await waitFor(() => expect(answers.getCalls).toBe(3));
    expect(save1Signal?.aborted).toBe(true);

    await act(async () => {
      save1Refetch.resolve(
        new Response(JSON.stringify({ portal: staleAfterSave1 }), {
          status: 200,
        }),
      );
      await Promise.resolve();
    });

    const cached = getQueryClient().getQueryData<DonorPortalSnapshot>(
      DONOR_PORTAL_QUERY_KEY,
    );

    expect(cached?.donor.doNotEmail).toBe(false);
    expect(cached?.profile.displayName).toBe("Janet Smith");

    const freshAfterSave2: DonorPortalSnapshot = {
      ...makeSnapshot(),
      profile: { ...initial.profile, displayName: "Janet Smith" },
      donor: { ...initial.donor, doNotEmail: false },
    };

    await act(async () => {
      save2Refetch.resolve(
        new Response(JSON.stringify({ portal: freshAfterSave2 }), {
          status: 200,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(result.current.snapshot.data?.profile.displayName).toBe(
        "Janet Smith",
      ),
    );
    expect(result.current.snapshot.data?.donor.doNotEmail).toBe(false);
  });
});
