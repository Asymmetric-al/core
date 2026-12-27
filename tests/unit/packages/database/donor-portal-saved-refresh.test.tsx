// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DonorPortalPatch,
  DonorPortalSnapshot,
} from "../../../../packages/database/hooks/donor-portal";

interface PortalAnswers {
  body: unknown;
  patchHandler: (() => Promise<Response>) | null;
  getStatus: number;
  getBody: unknown;
  getCalls: number;
  getHandler: ((init?: RequestInit) => Promise<Response> | Response) | null;
}

const answers: PortalAnswers = {
  body: {},
  patchHandler: null,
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

  if (answers.patchHandler) {
    return await answers.patchHandler();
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

const saveCases = [
  { expired: false, fullResponse: true },
  { expired: false, fullResponse: false },
  { expired: true, fullResponse: true },
  { expired: true, fullResponse: false },
];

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
  answers.patchHandler = null;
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

async function startDelayedSave(
  update: ReturnType<typeof useUpdateDonorPortal>,
  patch?: DonorPortalPatch,
) {
  const started = Promise.withResolvers<undefined>();
  const saved = Promise.withResolvers<Response>();
  answers.patchHandler = () => {
    answers.patchHandler = null;
    started.resolve(undefined);

    return saved.promise;
  };

  const save = update.mutateAsync(patch ?? { phone: "555-0199" });
  await started.promise;

  return async (portal: DonorPortalSnapshot | null) => {
    await act(async () => {
      saved.resolve(jsonReply({ saved: true, portal }, 200));
      await expect(save).resolves.toMatchObject({ saved: true });
    });
  };
}

async function openPortal(expired = false) {
  answers.getBody = { portal: makeSnapshot() };

  const view = renderHook(
    () => ({
      snapshot: useDonorPortalSnapshot(),
      update: useUpdateDonorPortal(),
    }),
    { wrapper: Wrapper },
  );

  await waitFor(() =>
    expect(view.result.current.snapshot.isSuccess).toBe(true),
  );

  if (!expired) {
    return view;
  }

  answers.getStatus = 401;
  answers.getBody = { error: "Unauthorized" };
  await act(async () => {
    await view.result.current.snapshot.refetch();
  });
  expect(getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY)).toMatchObject({
    data: undefined,
    error: { status: 401 },
  });

  return view;
}

async function startDelayedRead(
  snapshot: ReturnType<typeof useDonorPortalSnapshot>,
) {
  const response = deferredResponse();
  const started = Promise.withResolvers<RequestInit["signal"]>();
  answers.getHandler = (init) => {
    answers.getHandler = null;
    started.resolve(init?.signal);

    return response.promise;
  };

  const read = snapshot.refetch();
  const signal = await started.promise;

  return async (reply: Response) => {
    await act(async () => {
      response.resolve(reply);
      await read;
    });
    expect(signal?.aborted).toBe(false);
  };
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

  it.each([
    { expired: false, status: 403 },
    { expired: true, status: 401 },
    { expired: true, status: 403 },
  ])(
    "does not republish a delayed save over a newer $status (earlier 401: $expired)",
    async ({ expired, status }) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      answers.getStatus = status;
      answers.getBody = { error: "Unavailable" };
      await act(async () => {
        await result.current.snapshot.refetch();
      });

      const state = () =>
        getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY);

      expect(state()?.data).toBeUndefined();
      await finish(makeSnapshot());
      expect(state()?.data).toBeUndefined();
      expect(state()?.error).toMatchObject({ status });
      expect(answers.getCalls).toBe(expired ? 3 : 2);
    },
  );

  it.each(["clear", "remove", "reset"])(
    "does not restore a portal after %s while a retained draft saves",
    async (operation) => {
      const { result, unmount } = await openPortal(true);
      const finish = await startDelayedSave(result.current.update);
      unmount();
      const client = getQueryClient();
      const filter = { queryKey: DONOR_PORTAL_QUERY_KEY };

      if (operation === "clear") {
        client.clear();
      } else if (operation === "remove") {
        client.removeQueries(filter);
      } else {
        await client.resetQueries(filter);
      }

      await finish(makeSnapshot());
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toBeUndefined();
    },
  );

  it.each(saveCases)(
    "keeps committed fields after the same donor's summary updates (earlier 401: $expired, full response: $fullResponse)",
    async ({ expired, fullResponse }) => {
      const client = getQueryClient();
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const refreshed = { ...makeSnapshot(), summary: { giftCount: 4 } };
      answers.getStatus = 200;
      answers.getBody = { portal: refreshed };
      await act(async () => {
        await result.current.snapshot.refetch();
      });
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(refreshed);

      answers.getStatus = 500;
      answers.getBody = { error: "Unavailable" };

      const updated = {
        ...refreshed,
        profile: { ...refreshed.profile, phone: "555-0199" },
      };

      await finish(fullResponse ? updated : null);
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toMatchObject({
        profile: { phone: "555-0199" },
        summary: { giftCount: 4 },
      });
    },
  );

  it.each(saveCases)(
    "lets a pending 403 withdraw a save (earlier 401: $expired, full response: $fullResponse)",
    async ({ expired, fullResponse }) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const finishRead = await startDelayedRead(result.current.snapshot);
      await finish(fullResponse ? makeSnapshot() : null);
      await finishRead(jsonReply({ error: "Forbidden" }, 403));
      expect(answers.getCalls).toBe(expired ? 3 : 2);
      expect(
        getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY),
      ).toMatchObject({
        data: undefined,
        error: { status: 403 },
      });
    },
  );

  it.each(saveCases)(
    "honors a changed donor from a read finishing after the save (earlier 401: $expired, full response: $fullResponse)",
    async ({ expired, fullResponse }) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const finishRead = await startDelayedRead(result.current.snapshot);
      const receipt = makeSnapshot();
      receipt.profile.phone = "555-0199";
      await finish(fullResponse ? receipt : null);
      const other = makeSnapshot();
      other.donor.id = "donor-2";
      await finishRead(jsonReply({ portal: other }, 200));
      expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
        other,
      );
    },
  );

  it.each(saveCases)(
    "does not undo a confirmed phone change with a read begun during the save (earlier 401: $expired, full response: $fullResponse)",
    async ({ expired, fullResponse }) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const finishRead = await startDelayedRead(result.current.snapshot);
      const receipt = makeSnapshot();
      receipt.profile.phone = "555-0199";
      answers.getStatus = 500;
      answers.getBody = { error: "Unavailable" };
      await finish(fullResponse ? receipt : null);
      const read = makeSnapshot();
      read.donor.newsOptOut = true;
      read.summary = { giftCount: 6 };
      await finishRead(jsonReply({ portal: read }, 200));
      const client = getQueryClient();
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toMatchObject({
        profile: { phone: "555-0199" },
        donor: { newsOptOut: true },
        summary: { giftCount: 6 },
      });

      const fresh = makeSnapshot();
      fresh.profile.phone = "555-0200";
      answers.getStatus = 200;
      answers.getBody = { portal: fresh };
      await act(async () => {
        await result.current.snapshot.refetch();
      });
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(fresh);
    },
  );

  it.each([true, false])(
    "keeps a confirmed profile save when an overlapping email save fails (full response: %s)",
    async (fullResponse) => {
      const { result } = await openPortal();

      const email = renderHook(() => useUpdateDonorPortal(), {
        wrapper: Wrapper,
      });

      const finish = await startDelayedSave(result.current.update);
      answers.patchHandler = async () => jsonReply({ error: "Failed" }, 500);
      await act(async () => {
        await expect(
          email.result.current.mutateAsync({ newsOptOut: true }),
        ).rejects.toMatchObject({ status: 500 });
      });
      answers.getStatus = 500;
      answers.getBody = { error: "Unavailable" };
      const receipt = makeSnapshot();
      receipt.profile.phone = "555-0199";
      await finish(fullResponse ? receipt : null);
      expect(
        getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY),
      ).toMatchObject({
        profile: { phone: "555-0199" },
        donor: { newsOptOut: false },
      });
    },
  );

  it("applies both confirmed changes when overlapping saves finish in order", async () => {
    const { result } = await openPortal();

    const email = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    const profileSaved = await startDelayedSave(result.current.update);

    const emailSaved = await startDelayedSave(email.result.current, {
      newsOptOut: true,
    });

    const receipt = makeSnapshot();
    receipt.profile.phone = "555-0199";
    await profileSaved(receipt);
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      receipt,
    );
    answers.getStatus = 500;
    answers.getBody = { error: "Unavailable" };
    await emailSaved(null);
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toMatchObject(
      {
        profile: { phone: "555-0199" },
        donor: { newsOptOut: true },
      },
    );
  });

  it("keeps independent changes when the newest save finishes first during a read", async () => {
    const { result } = await openPortal();

    const earlier = await startDelayedSave(result.current.update, {
      phone: "555-0199",
      newsOptOut: false,
    });

    const later = await startDelayedSave(result.current.update, {
      newsOptOut: true,
    });

    const finishRead = await startDelayedRead(result.current.snapshot);
    const receipt = makeSnapshot();
    receipt.donor.newsOptOut = true;
    await later(receipt);
    await earlier(null);

    const confirmed = {
      profile: { phone: "555-0199" },
      donor: { newsOptOut: true },
    };

    const cached = () => getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY);
    expect(cached()).toMatchObject(confirmed);
    const read = makeSnapshot();
    read.summary = { giftCount: 7 };
    await finishRead(jsonReply({ portal: read }, 200));
    expect(cached()).toMatchObject({ ...confirmed, summary: read.summary });
  });

  it.each([false, true])(
    "keeps the failed refresh and confirmed changes after a late receipt (cancel read on unmount: %s)",
    async (cancel) => {
      const { result, unmount } = await openPortal();
      const phoneSaved = await startDelayedSave(result.current.update);

      const privacySaved = await startDelayedSave(result.current.update, {
        newsOptOut: true,
      });

      answers.getStatus = 500;
      answers.getBody = { error: "Unavailable" };
      await privacySaved(null);
      const client = getQueryClient();
      const state = () => client.getQueryState(DONOR_PORTAL_QUERY_KEY);
      await waitFor(() =>
        expect(state()?.error).toMatchObject({ status: 500 }),
      );
      const failed = state();
      const pending = deferredResponse();

      answers.getHandler = () => pending.promise;
      const read = cancel ? result.current.snapshot.refetch() : undefined;
      await waitFor(() => expect(answers.getCalls).toBe(cancel ? 3 : 2));

      const receipt = makeSnapshot();
      receipt.profile.phone = "555-0199";
      await phoneSaved(receipt);

      if (cancel) {
        unmount();
        pending.resolve(jsonReply({ portal: makeSnapshot() }, 200));
        await read;
      }

      expect(state()).toMatchObject({
        fetchStatus: "idle",
        data: {
          profile: { phone: "555-0199" },
          donor: { newsOptOut: true },
        },
        error: failed?.error,
        status: "error",
        isInvalidated: true,
        dataUpdatedAt: failed?.dataUpdatedAt,
      });
    },
  );

  it("does not replace a newer save for the same donor with an older receipt", async () => {
    const { result } = await openPortal();
    const finish = await startDelayedSave(result.current.update);
    const latest = makeSnapshot();
    latest.profile.phone = "555-0200";
    answers.body = { saved: true, portal: latest };
    await act(async () => {
      await result.current.update.mutateAsync({ phone: "555-0200" });
    });
    await finish(makeSnapshot());
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
      latest,
    );
  });

  it.each([true, false])(
    "rejects a receipt identifying a different account (earlier 401: %s)",
    async (expired) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const other = makeSnapshot();
      other.profile.id = "profile-2";
      await finish(other);
      expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
        expired ? undefined : makeSnapshot(),
      );
    },
  );

  it.each(["same", "profile", "donor"] as const)(
    "checks the retained draft owner after repeated 401s (%s)",
    async (identity) => {
      const { result } = await openPortal(true);
      await act(async () => {
        await result.current.snapshot.refetch();
      });
      const client = getQueryClient();
      expect(client.getQueryState(DONOR_PORTAL_QUERY_KEY)).toMatchObject({
        data: undefined,
        error: { status: 401 },
      });
      const finish = await startDelayedSave(result.current.update);
      const receipt = makeSnapshot();
      receipt.profile.phone = "555-0199";

      if (identity !== "same") {
        receipt[identity].id = "different";
      }

      await finish(receipt);
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
        identity === "same" ? receipt : undefined,
      );
    },
  );

  it("uses the loaded donor if the portal recovered while settings were unmounted", async () => {
    const { unmount } = await openPortal(true);
    unmount();
    const client = getQueryClient();
    const other = makeSnapshot();
    other.profile.id = "profile-2";
    other.donor.id = "donor-2";
    answers.getStatus = 200;
    answers.getBody = { portal: other };

    const header = renderHook(() => useDonorPortalSnapshot(), {
      wrapper: Wrapper,
    });

    await waitFor(() => expect(header.result.current.data).toEqual(other));

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    const finish = await startDelayedSave(result.current);
    await finish(makeSnapshot());
    expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(other);
  });

  it.each(saveCases)(
    "does not write over a read for another donor (earlier 401: $expired, full response: $fullResponse)",
    async ({ expired, fullResponse }) => {
      const { result } = await openPortal(expired);
      const finish = await startDelayedSave(result.current.update);
      const other = makeSnapshot();
      other.profile.id = "profile-2";
      other.donor.id = "donor-2";
      answers.getStatus = 200;
      answers.getBody = { portal: other };
      await act(async () => {
        await result.current.snapshot.refetch();
      });
      await finish(fullResponse ? makeSnapshot() : null);
      expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(
        other,
      );
      expect(answers.getCalls).toBe(expired ? 3 : 2);
    },
  );

  it.each(["portal", "patch"])(
    "never writes a delayed %s into a different donor's overlapping save",
    async (answer) => {
      const client = getQueryClient();
      const original = makeSnapshot();
      const other = makeSnapshot();
      other.profile.id = "profile-2";
      other.donor.id = "donor-2";
      client.setQueryData(DONOR_PORTAL_QUERY_KEY, original);

      const { result } = renderHook(() => useUpdateDonorPortal(), {
        wrapper: Wrapper,
      });

      const first = await startDelayedSave(result.current);

      if (answer === "portal") {
        client.removeQueries({ queryKey: DONOR_PORTAL_QUERY_KEY });
      }

      client.setQueryData(DONOR_PORTAL_QUERY_KEY, other);

      const second = await startDelayedSave(result.current, {
        newsOptOut: true,
      });

      await first(answer === "portal" ? original : null);
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(other);
      expect(client.getQueryState(DONOR_PORTAL_QUERY_KEY)?.isInvalidated).toBe(
        false,
      );

      const updated = { ...other, donor: { ...other.donor, newsOptOut: true } };
      await second(updated);
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toEqual(updated);
    },
  );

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
