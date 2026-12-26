// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import {
  cleanup,
  configure,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import CareDirectoryPage from "../../../../../../apps/admin/app/(app)/care/directory/page-client";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

configure({ asyncUtilTimeout: 10_000 });

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

const SAMPLE_PERSON = {
  nameMissing: false,
  id: "p-1",
  name: "Grace Mwangi",
  initials: "GM",
  location: "Nairobi",
  timezone: "Africa/Nairobi",
  status: "Healthy",
  lastCheckIn: null,
  role: "Field nurse",
  region: "Africa",
  healthSignals: {
    emotional: null,
    spiritual: null,
    physical: null,
    financial: null,
  },
  careGaps: [],
};

const SAMPLE_DASHBOARD = {
  personnel: [SAMPLE_PERSON],
  personnelTotal: 1,
  goals: [],
  activities: [],
  requirements: [],
  lastContacts: {},
};

function showDirectory(fetchDirectory: () => Promise<Response>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  vi.stubGlobal("fetch", (url: string) => {
    if (url === "/api/auth/session") {
      return Promise.resolve(
        Response.json({ user: { id: "user-1", email: "staff@example.test" } }),
      );
    }

    if (url === "/api/admin/member-care/emergency-access/reviews") {
      return Promise.resolve(Response.json({ reviews: [] }));
    }

    if (url !== "/api/admin/member-care/dashboard") {
      throw new Error(`Unexpected request ${url}`);
    }

    return fetchDirectory();
  });

  const initialState = createMCBootstrapState({
    userId: "user-1",
    email: "staff@example.test",
    tenantId: "tenant-1",
    role: "staff",
    capabilities: ["care.access"],
  });

  render(
    <QueryClientProvider client={client}>
      <AppRouterContext value={router}>
        <MCProvider initialState={initialState}>
          <CareDirectoryPage />
        </MCProvider>
      </AppRouterContext>
    </QueryClientProvider>,
  );

  return client;
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("keeps the loaded directory on a transient refresh failure with a retry (ISM-04)", async () => {
  let calls = 0;

  const fetchDirectory = vi.fn(async () => {
    calls++;

    if (calls === 1) {
      return Response.json(SAMPLE_DASHBOARD);
    }

    return Response.json({ error: "Unavailable" }, { status: 503 });
  });

  const client = showDirectory(fetchDirectory);
  await screen.findByText("Grace Mwangi");
  await client.refetchQueries();
  await screen.findByText(/may be out of date/i);
  expect(screen.getByText("Grace Mwangi")).toBeTruthy();
});

test("withdraws the loaded directory on a later 403 refusal (ISM-04)", async () => {
  let calls = 0;

  const fetchDirectory = vi.fn(async () => {
    calls++;

    if (calls === 1) {
      return Response.json(SAMPLE_DASHBOARD);
    }

    return Response.json({ error: "Denied" }, { status: 403 });
  });

  const client = showDirectory(fetchDirectory);
  await screen.findByText("Grace Mwangi");
  await client.refetchQueries();
  await waitFor(() => {
    expect(screen.queryByText("Grace Mwangi")).toBeNull();
  });
});
