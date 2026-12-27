// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchDonorFeedPosts,
  mapToRecentUpdate,
  postImages,
  postReadTime,
} from "../../../../packages/database/hooks/donor-feed-posts";
import {
  fetchDonorPortalSnapshot,
  useUpdateDonorPortal,
} from "../../../../packages/database/hooks/donor-portal";
import { fetchMissionaryPortalSnapshot } from "../../../../packages/database/hooks/missionary-portal";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

function respondWith(body: unknown) {
  vi.stubGlobal("fetch", async () => Response.json(body));
}

const UNEXPECTED = "Request returned an unexpected response.";

const DONOR_PORTAL_QUERY_KEY = ["donor", "portal"];

const SHOWN_PORTAL = {
  profile: { phone: "555-0100" },
  summary: { giftCount: 3 },
};

function Wrapper({ children }: { children: ReactNode }) {
  return <QueryProvider>{children}</QueryProvider>;
}

beforeEach(() => {
  const queryClient = getQueryClient();
  queryClient.clear();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("donor feed: the partial posts the endpoint sends stay whole", () => {
  it("keeps an ID-only post and a post whose nullable columns are null, extra keys included", async () => {
    const posts = [
      { id: "post-1" },
      {
        id: "post-2",
        title: null,
        content: null,
        media: null,
        like_count: null,
        prayer_count: null,
        comment_count: null,
        created_at: null,
        author: null,
        post_author_public_name: null,
        extra: "kept",
      },
    ];

    respondWith({ posts });

    await expect(fetchDonorFeedPosts()).resolves.toStrictEqual(posts);
  });

  it("reads an absent or null list as no posts", async () => {
    for (const body of [{}, { posts: null }]) {
      respondWith(body);

      await expect(fetchDonorFeedPosts()).resolves.toStrictEqual([]);
    }
  });
});

describe("donor feed: a post with no body, media or date", () => {
  it("shows the existing fallback title, no time, no image and no read time", () => {
    const post = { id: "post-1" };

    expect(mapToRecentUpdate(post)).toStrictEqual({
      id: "post-1",
      author: "Missionary",
      title: "Ministry Update",
      time: undefined,
      avatar: "",
    });
    expect(postImages(post)).toStrictEqual([]);
    expect(postReadTime(post)).toBeUndefined();
  });
});

describe("donor feed: a body that is not a feed is refused", () => {
  it.each([
    ["a list body", []],
    ["posts that are not a list", { posts: {} }],
    ["a post with no id", { posts: [{ content: "<p>Hi</p>" }] }],
    [
      "a count that is not a number",
      { posts: [{ id: "p", like_count: "12" }] },
    ],
    ["media that is not a list", { posts: [{ id: "p", media: "photo.jpg" }] }],
    [
      "a media item with no address",
      { posts: [{ id: "p", media: [{ type: "image" }] }] },
    ],
  ])("%s", async (_name, body) => {
    respondWith(body);

    await expect(fetchDonorFeedPosts()).rejects.toThrow(UNEXPECTED);
  });
});

const WHOLE_DONOR = {
  id: "donor-1",
  status: "active",
  joinedDate: null,
  preferredContact: "email",
  receiptEmailFrequency: "per_gift",
  defaultUpdateFrequency: null,
  preferredLanguage: "en",
  doNotContact: false,
  doNotEmail: false,
  newsOptOut: false,
  givingPreferences: { causes: ["water"] },
  address: null,
  stripeCustomerConfigured: false,
};

describe("donor portal: the partial snapshots the endpoint sends stay whole", () => {
  it.each([
    ["a summary with one count", { summary: { giftCount: 4 } }],
    [
      "a profile with null contact details and an empty gift list",
      {
        profile: { displayName: "Jane Doe", email: null, phone: null },
        recurringGifts: [],
        organizationWebsiteHost: null,
        extra: true,
      },
    ],
    ["a donor with no name", { donor: WHOLE_DONOR }],
    [
      "an offline pledge payment method",
      {
        paymentMethods: [
          {
            id: "pledge:Card",
            label: "Card",
            source: "pledge",
            stripeManaged: false,
            recurringGiftIds: ["pledge-1"],
          },
        ],
      },
    ],
  ])("%s", async (_name, portal) => {
    respondWith({ portal });

    await expect(fetchDonorPortalSnapshot()).resolves.toStrictEqual(portal);
  });
});

describe("donor portal: a body that is not a snapshot is refused", () => {
  it.each([
    ["no portal", {}],
    ["a gift with only an id", { portal: { donations: [{ id: "gift-1" }] } }],
    [
      "a count that is not a number",
      { portal: { summary: { giftCount: "4" } } },
    ],
    ["a profile that is not an object", { portal: { profile: "Jane Doe" } }],
    [
      "a donor missing its contact rules",
      { portal: { donor: { id: "donor-1", status: "active" } } },
    ],
  ])("%s", async (_name, body) => {
    respondWith(body);

    await expect(fetchDonorPortalSnapshot()).rejects.toThrow(UNEXPECTED);
  });
});

describe("donor portal save receipt", () => {
  it("requests pledge methods on both read and save", async () => {
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ portal: SHOWN_PORTAL, saved: true }),
    );

    vi.stubGlobal("fetch", transport);
    await fetchDonorPortalSnapshot();

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await result.current.mutateAsync({ newsOptOut: true });
    });

    expect(
      transport.mock.calls.map(([, init]) => [
        init?.method,
        new Headers(init?.headers).get("x-asym-pledge-methods"),
      ]),
    ).toEqual([
      ["GET", "1"],
      ["PATCH", "1"],
    ]);
  });

  it("keeps a saved receipt with no portal and a refresh error", async () => {
    const receipt = { saved: true, portal: null, refreshError: "Try again." };

    respondWith(receipt);

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ phone: "555-0101" }),
      ).resolves.toStrictEqual(receipt);
    });
  });

  it.each([
    ["an absent refresh", { saved: true }],
    [
      "a malformed refresh",
      { saved: true, portal: { summary: { giftCount: "4" } } },
    ],
    ["a malformed notice", { saved: true, refreshError: 7 }],
  ])(
    "keeps the confirmed edit and requests a refresh after %s",
    async (_name, body) => {
      const client = getQueryClient();
      client.setQueryData(DONOR_PORTAL_QUERY_KEY, SHOWN_PORTAL);
      respondWith(body);

      const { result } = renderHook(() => useUpdateDonorPortal(), {
        wrapper: Wrapper,
      });

      await act(async () => {
        await expect(
          result.current.mutateAsync({ phone: "555-0101" }),
        ).resolves.toMatchObject({
          saved: true,
          portal: null,
          refreshError:
            "Your changes were saved. Reload to see your latest giving history.",
        });
      });
      expect(client.getQueryData(DONOR_PORTAL_QUERY_KEY)).toMatchObject({
        profile: { phone: "555-0101" },
        summary: SHOWN_PORTAL.summary,
      });
      expect(client.getQueryState(DONOR_PORTAL_QUERY_KEY)?.isInvalidated).toBe(
        true,
      );
    },
  );

  it.each([
    ["no receipt", {}],
    ["a missing save flag", { portal: SHOWN_PORTAL }],
    ["a negative save receipt", { saved: false, portal: SHOWN_PORTAL }],
  ])("rejects %s and keeps the displayed portal", async (_name, body) => {
    getQueryClient().setQueryData(DONOR_PORTAL_QUERY_KEY, SHOWN_PORTAL);
    respondWith(body);

    const { result } = renderHook(() => useUpdateDonorPortal(), {
      wrapper: Wrapper,
    });

    await act(async () => {
      await expect(
        result.current.mutateAsync({ phone: "555-0101" }),
      ).rejects.toThrow(UNEXPECTED);
    });
    expect(getQueryClient().getQueryData(DONOR_PORTAL_QUERY_KEY)).toStrictEqual(
      SHOWN_PORTAL,
    );
    expect(
      getQueryClient().getQueryState(DONOR_PORTAL_QUERY_KEY)?.isInvalidated,
    ).toBe(false);
  });
});

describe("missionary portal: the partial snapshots the endpoint sends stay whole", () => {
  it("requests the snapshot without task cards and keeps them absent", async () => {
    const portal = { support: { monthlyPartnerCount: 3 } };

    const read = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ portal }));

    vi.stubGlobal("fetch", read);

    await expect(fetchMissionaryPortalSnapshot()).resolves.toStrictEqual(
      portal,
    );
    expect(read).toHaveBeenCalledExactlyOnceWith(
      "/api/missionary/portal",
      expect.objectContaining({ method: "GET", cache: "no-store" }),
    );
    const headers = new Headers(read.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-asym-omit-task-cards")).toBe("1");
  });

  it.each([null, "2026-10-05T02:21:00.123456+00:00"])(
    "keeps a task whose timestamps are %s",
    async (timestamp) => {
      const portal = {
        tasks: [
          {
            id: "task-1",
            donor_id: null,
            title: "Follow up",
            description: null,
            task_type: "to_do",
            status: "not_started",
            priority: "none",
            sort_key: 1,
            due_date: null,
            completed_at: null,
            is_auto_generated: false,
            created_at: timestamp,
            updated_at: timestamp,
            donor: null,
          },
        ],
      };

      respondWith({ portal });
      await expect(fetchMissionaryPortalSnapshot()).resolves.toStrictEqual(
        portal,
      );
    },
  );

  it.each([
    [
      "no support and a profile with a name only",
      { support: null, profile: { displayName: "Ruth" } },
    ],
    [
      "support with three figures",
      { support: { goalCents: 120_000, goalCurrency: "USD", giftCount: 3 } },
    ],
    [
      "a partner with no email or phone",
      {
        donorRelationships: [
          {
            id: "partner-1",
            displayName: "Sam",
            email: null,
            phone: null,
            preferredContact: null,
            avatarUrl: null,
            location: null,
            status: "active",
            totalGivenCents: null,
            lastGiftAt: null,
            lastGiftAmountCents: null,
            giftCount: 0,
            frequency: null,
            tags: [],
            hasActivePledge: false,
          },
        ],
      },
    ],
  ])("%s", async (_name, portal) => {
    respondWith({ portal });

    await expect(fetchMissionaryPortalSnapshot()).resolves.toStrictEqual(
      portal,
    );
  });
});

describe("missionary portal: a body that is not a snapshot is refused", () => {
  it.each([
    ["no portal", {}],
    ["a task with only an id", { portal: { tasks: [{ id: "task-1" }] } }],
    ["support that is not an object", { portal: { support: "full" } }],
    [
      "a gift amount that is not a number",
      {
        portal: {
          recentGifts: [
            {
              id: "gift-1",
              donorId: null,
              amountCents: "100",
              currency: "USD",
              type: "One-Time",
              date: "2026-07-01",
            },
          ],
        },
      },
    ],
  ])("%s", async (_name, body) => {
    respondWith(body);

    await expect(fetchMissionaryPortalSnapshot()).rejects.toThrow(UNEXPECTED);
  });
});
