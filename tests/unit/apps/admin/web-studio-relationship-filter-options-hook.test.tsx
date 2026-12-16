// @vitest-environment jsdom

import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { useRelationshipFilterOptions } from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options";

import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import { ConfigProvider } from "../../../../apps/admin/node_modules/@payloadcms/ui/dist/exports/client/index.js";
import {
  buildConfig,
  createClientConfig,
  getLocalI18n,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";

/**
 * Web Studio list filters load the documents each relationship can point at
 * once per set of relationships and API route. Rebuilt fields or a rebuilt
 * Payload config with the same relationships must not load them again.
 */

async function relationshipConfig(api = "/api") {
  const config = await buildConfig({
    secret: "",
    telemetry: false,
    db: postgresAdapter({ pool: {} }),
    routes: { api },
    collections: [
      {
        slug: "tenants",
        fields: [{ name: "name", type: "text" }],
        admin: { useAsTitle: "name" },
      },
      { slug: "users", auth: true, fields: [], admin: { useAsTitle: "email" } },
    ],
  });

  return createClientConfig({
    config,
    i18n: await getLocalI18n({ config, language: "en" }),
    importMap: {},
    user: true,
  });
}

let config: Awaited<ReturnType<typeof relationshipConfig>>;

function wrapper({ children }: { children: ReactNode }) {
  return <ConfigProvider config={config}>{children}</ConfigProvider>;
}

const tenantField = {
  name: "tenant",
  type: "relationship",
  relationTo: "tenants",
};

const authorField = {
  name: "author",
  type: "relationship",
  relationTo: "users",
};

const fetchMock = vi.fn(
  async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();

    if (
      url.startsWith("/api/tenants?") ||
      url.startsWith("/cms-api/tenants?")
    ) {
      return Response.json({ docs: [{ id: 1, name: "E2E Tenant" }] });
    }

    if (url.startsWith("/api/users?")) {
      return Response.json({
        docs: [{ id: "u1", email: "editor@example.org" }],
      });
    }

    const error = new Error(`Unexpected request: ${url}`);

    onTestFinished(() => {
      throw error;
    });
    throw error;
  },
);

function requestedUrls() {
  return fetchMock.mock.calls.map(([input]) =>
    input instanceof Request ? input.url : input.toString(),
  );
}

beforeEach(async () => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  config = await relationshipConfig();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("loads each relationship's documents once, named by the related collection's title field", async () => {
  const { result } = renderHook(
    () => useRelationshipFilterOptions([tenantField]),
    { wrapper },
  );

  await waitFor(() =>
    expect(result.current).toEqual({
      tenant: [{ label: "E2E Tenant", value: "1" }],
    }),
  );
  expect(requestedUrls()).toHaveLength(1);
  const url = new URL(requestedUrls()[0] ?? "", "http://localhost");
  expect(url.pathname).toBe("/api/tenants");
  expect(url.searchParams.get("sort")).toBe("name");
});

test("does not load again when the fields or Payload's config are rebuilt with the same relationships", async () => {
  const { result, rerender } = renderHook(
    ({
      fields,
    }: {
      fields: Parameters<typeof useRelationshipFilterOptions>[0];
    }) => useRelationshipFilterOptions(fields),
    { wrapper, initialProps: { fields: [tenantField] } },
  );

  await waitFor(() => expect(result.current.tenant).toHaveLength(1));

  config = await relationshipConfig();
  rerender({ fields: [{ ...tenantField }] });
  rerender({ fields: [{ ...tenantField }] });

  await Promise.resolve();
  expect(requestedUrls()).toHaveLength(1);
  expect(result.current.tenant).toEqual([{ label: "E2E Tenant", value: "1" }]);
});

test("loads again when the relationships change", async () => {
  const { result, rerender } = renderHook(
    ({
      fields,
    }: {
      fields: Parameters<typeof useRelationshipFilterOptions>[0];
    }) => useRelationshipFilterOptions(fields),
    { wrapper, initialProps: { fields: [tenantField] } },
  );

  await waitFor(() => expect(result.current.tenant).toHaveLength(1));

  rerender({ fields: [tenantField, authorField] });
  await waitFor(() =>
    expect(result.current.author).toEqual([
      { label: "editor@example.org", value: "u1" },
    ]),
  );
  expect(requestedUrls()).toHaveLength(3);
});

test("loads again from a changed API route", async () => {
  const { result, rerender } = renderHook(
    () => useRelationshipFilterOptions([tenantField]),
    { wrapper },
  );

  await waitFor(() => expect(result.current.tenant).toHaveLength(1));

  config = await relationshipConfig("/cms-api");
  rerender();
  await waitFor(() => expect(requestedUrls()).toHaveLength(2));
  expect(requestedUrls()[1]?.startsWith("/cms-api/tenants?")).toBe(true);
});

test("requests nothing for a collection without relationships", async () => {
  const { result } = renderHook(
    () => useRelationshipFilterOptions([{ name: "title", type: "text" }]),
    { wrapper },
  );

  await Promise.resolve();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current).toEqual({});
});

test("cancels an unfinished load when the list unmounts", async () => {
  const { unmount } = renderHook(
    () => useRelationshipFilterOptions([tenantField]),
    { wrapper },
  );

  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  const signal = fetchMock.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
});
