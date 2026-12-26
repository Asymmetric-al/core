// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { MotionProvider } from "@asym/lib/motion-provider";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { PENDING_FOLLOW_REQUESTS_QUERY_KEY as followers } from "../../../packages/database/hooks/missionary-portal";
import type { MissionaryPortalSnapshot } from "../../../packages/database/hooks/missionary-portal";
import { DashboardHome } from "../../../packages/missionary/components/dashboard-home";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../apps/missionary/task-server";

const portalKey = ["missionary", "portal"];
const client = getQueryClient();
const defaults = client.getDefaultOptions();

const snapshot: MissionaryPortalSnapshot = {
  profile: {
    id: "profile-1",
    displayName: "Jane Missionary",
    email: "missionary@example.test",
    phone: null,
    avatarUrl: null,
  },
  publicPage: null,
  support: {
    goalCents: null,
    goalCurrency: null,
    raisedCents: null,
    recurringMonthlyCents: 0,
    recurringCurrency: "USD",
    monthlyPartnerCount: 0,
    percentFunded: null,
    giftCount: 0,
    lastGiftAt: null,
  },
  donorRelationships: [],
  recentGifts: [],
  tasks: [],
  ministryUpdates: [],
};

let followPending: ReturnType<typeof Promise.withResolvers<Response>>;

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });

  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    value: NoopResizeObserver,
  });
});

beforeEach(() => {
  followPending = Promise.withResolvers<Response>();
  client.setDefaultOptions({
    queries: {
      ...defaults.queries,
      retry: false,
      retryOnMount: false,
      refetchOnMount: false,
    },
  });
  client.setQueryData(portalKey, snapshot);
  client.removeQueries({ queryKey: followers });

  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/auth/session?profile=1") {
      return Response.json({
        user: { id: "user-1", email: "missionary@example.test" },
        profile: {
          id: "profile-1",
          user_id: "user-1",
          email: "missionary@example.test",
          first_name: null,
          last_name: null,
          display_name: "Jane Missionary",
          avatar_url: null,
        },
      });
    }

    if (path === "/api/follower-requests?status=pending") {
      return await followPending.promise;
    }

    if (isTaskCountsRead(path)) {
      return taskCountsAnswer(path, []);
    }

    if (path.startsWith("/api/missionaries/profile-1/metrics?months=25")) {
      return Response.json({ currency: "USD", donations: [] });
    }

    throw new Error(`Unexpected dashboard request: ${path}`);
  });
});

afterEach(() => {
  cleanup();
  followPending.resolve(Response.json({ requests: [] }));
  client.clear();
  client.setDefaultOptions(defaults);
  vi.unstubAllGlobals();
});

test("waits for follow requests before saying nothing is waiting on Home", async () => {
  render(
    <MotionProvider>
      <QueryProvider>
        <DashboardHome />
      </QueryProvider>
    </MotionProvider>,
  );

  const card = await screen.findByRole("region", { name: "Needs you" });
  await waitFor(() => {
    expect(within(card).getByText("Checking follow requests…")).toBeTruthy();
  });
  expect(within(card).queryByText("You’re all caught up.")).toBeNull();

  await act(async () => {
    followPending.resolve(Response.json({ requests: [] }));
  });

  await waitFor(() => {
    expect(within(card).getByText("You’re all caught up.")).toBeTruthy();
  });
  expect(within(card).queryByText("Checking follow requests…")).toBeNull();
});
