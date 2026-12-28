// @vitest-environment jsdom

import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const LOCATION = {
  id: "8a1f0f5e-2a4b-4c7d-9e1f-0a2b3c4d5e6f",
  tenant_id: "tenant-1",
  title: "Nairobi team house",
  lat: -1.29,
  lng: 36.82,
  type: "missionary",
  linked_id: null,
  summary: null,
  image_public_id: null,
  status: "published",
  sort_key: 0,
  created_at: "2026-09-15T12:00:00.000Z",
  updated_at: "2026-09-15T12:00:00.000Z",
};

function locationsResponse(title: string, fullName: string) {
  return Response.json({
    locations: [{ ...LOCATION, title }],
    linkedEntities: {
      missionaries: [{ id: "worker", full_name: fullName }],
      projects: [],
    },
  });
}

const fetchMock = vi.fn(async (_input: string | URL) =>
  locationsResponse(LOCATION.title, "Wren"),
);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

// The collection is process-wide, so each test loads a fresh module graph.
async function loadLocations() {
  vi.resetModules();

  const hooks =
    await import("../../../../packages/database/hooks/admin-locations");

  const collections =
    await import("../../../../packages/database/collections/admin-locations");

  const { QueryProvider } =
    await import("../../../../packages/database/providers/query-provider");

  function LocationList() {
    const { data, isLoading, isError } = hooks.useLocations();

    if (isLoading) {
      return <p role="status">Loading locations</p>;
    }

    if (isError) {
      return <p role="alert">Locations could not load</p>;
    }

    return (
      <ul>
        {data?.map((location) => (
          <li key={location.id}>{location.title}</li>
        ))}
      </ul>
    );
  }

  function Directory() {
    const { data } = hooks.useLinkedEntities();

    return <p>{data?.missionaries[0]?.full_name}</p>;
  }

  function LocationsProbe() {
    return (
      <QueryProvider>
        <LocationList />
        <Directory />
      </QueryProvider>
    );
  }

  return {
    LocationsProbe,
    QueryProvider,
    hooks,
    collection: collections.adminLocationsCollection,
  };
}

async function flushMicrotasks() {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  vi.unstubAllGlobals();
});

test("renders the loading state on the server and starts no request", async () => {
  const { LocationsProbe, collection } = await loadLocations();

  const html = renderToString(<LocationsProbe />);
  await flushMicrotasks();

  expect(html).toContain('role="status"');
  expect(html).not.toContain('role="alert"');
  expect(fetchMock).not.toHaveBeenCalled();
  // Nothing syncs, so no failed server fetch can stick to the shared collection.
  expect(collection.status).toBe("idle");
});

test("hydrates without a mismatch and loads the map and editor in one GET", async () => {
  const { LocationsProbe } = await loadLocations();

  const html = renderToString(<LocationsProbe />);
  // Anything the server render started settles before the browser hydrates.
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  const host = document.createElement("div");
  container = host;
  host.innerHTML = html;
  document.body.append(host);

  const recoverableErrors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(host, <LocationsProbe />, {
      onRecoverableError: (error) => {
        recoverableErrors.push(error);
      },
    });
  });

  expect(recoverableErrors).toEqual([]);
  const item = await screen.findByRole("listitem", {}, { timeout: 2000 });
  expect(item.textContent).toBe("Nairobi team house");
  await expect(screen.findByText("Wren")).resolves.toBeDefined();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/api/admin/locations");
});

test("shares a transient retry and refreshes both projections on a map refetch", async () => {
  const { hooks, QueryProvider } = await loadLocations();
  fetchMock.mockRejectedValueOnce(new TypeError("Network unavailable"));

  const { result } = renderHook(
    () => ({
      locations: hooks.useLocations(),
      directory: hooks.useLinkedEntities(),
    }),
    { wrapper: QueryProvider },
  );

  await waitFor(
    () => {
      expect(result.current.locations.data?.[0]?.title).toBe(LOCATION.title);
      expect(result.current.directory.data?.missionaries[0]?.full_name).toBe(
        "Wren",
      );
    },
    { timeout: 3000 },
  );
  expect.soft(fetchMock).toHaveBeenCalledTimes(2);

  fetchMock.mockClear();
  fetchMock.mockResolvedValueOnce(locationsResponse("Updated house", "Robin"));
  await act(async () => {
    await result.current.locations.refetch();
  });

  await waitFor(() => {
    expect(result.current.locations.data?.[0]?.title).toBe("Updated house");
    expect(result.current.directory.data?.missionaries[0]?.full_name).toBe(
      "Robin",
    );
  });
  expect(fetchMock).toHaveBeenCalledOnce();
});

test("preserves the location, linked directory fields and both invalidations on save and delete", async () => {
  vi.resetModules();

  const { fetchAdminLocationsResponse } =
    await import("../../../../packages/database/collections/admin-locations");

  const { useUpsertLocation, useDeleteLocation } =
    await import("../../../../packages/database/hooks/admin-locations");

  const { QueryProvider } =
    await import("../../../../packages/database/providers/query-provider");

  const { getQueryClient } =
    await import("../../../../packages/database/providers/query-client");

  const location = { ...LOCATION, extra: true };

  const list = {
    locations: [location],
    linkedEntities: {
      missionaries: [{ id: "worker", full_name: null, active: true }],
      projects: [{ id: "p" }],
    },
    revision: 4,
  };

  const send = vi.fn(async (_path: string, init: RequestInit) => {
    if (init.method === "POST") {
      return Response.json({ location });
    }

    if (init.method === "DELETE") {
      return Response.json({ success: true });
    }

    return Response.json(list);
  });

  vi.stubGlobal("fetch", send);
  await expect(fetchAdminLocationsResponse()).resolves.toStrictEqual(list);
  const client = getQueryClient();

  const { result, unmount } = renderHook(
    () => ({ save: useUpsertLocation(), remove: useDeleteLocation() }),
    { wrapper: QueryProvider },
  );

  const keys = [
    ["admin", "locations"],
    ["admin", "locations", "linked-entities"],
  ];

  for (const key of keys) {
    client.setQueryData(key, []);
  }

  await act(async () => {
    await expect(
      result.current.save.mutateAsync({
        title: location.title,
        lat: location.lat,
        lng: location.lng,
        status: "published",
        type: "missionary",
      }),
    ).resolves.toStrictEqual({ location });
  });

  for (const key of keys) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    client.setQueryData(key, []);
  }

  await act(async () => {
    await result.current.remove.mutateAsync(location.id);
  });

  for (const key of keys) {
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  }

  unmount();
  client.clear();
});

test.each([
  {
    variant: "seeded",
    location: { ...LOCATION, id: "95000000-0000-0000-0000-000000000001" },
  },
  {
    variant: "newer",
    location: { ...LOCATION, type: "future-kind", status: "archived" },
  },
  {
    variant: "legacy",
    location: {
      ...LOCATION,
      type: null,
      status: null,
      sort_key: null,
      created_at: null,
      updated_at: null,
    },
  },
])(
  "loads a $variant location and its linked directory without rewriting it",
  async ({ location }) => {
    vi.resetModules();

    const { fetchAdminLocationsResponse } =
      await import("../../../../packages/database/collections/admin-locations");

    const answer = {
      locations: [location],
      linkedEntities: {
        missionaries: [{ id: "worker", full_name: "Wren" }],
        projects: [],
      },
    };

    vi.stubGlobal("fetch", async () => Response.json(answer));
    await expect(fetchAdminLocationsResponse()).resolves.toStrictEqual(answer);
  },
);

test("reports invalid coordinates instead of returning them in the location list", async () => {
  vi.resetModules();

  const { fetchAdminLocationsResponse } =
    await import("../../../../packages/database/collections/admin-locations");

  vi.stubGlobal("fetch", async () =>
    Response.json({
      locations: [{ ...LOCATION, lat: "1" }],
      linkedEntities: { missionaries: [], projects: [] },
    }),
  );
  await expect(fetchAdminLocationsResponse()).rejects.toThrow(
    "Request returned an unexpected response.",
  );
});
