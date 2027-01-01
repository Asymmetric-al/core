import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  filterableRelationships,
  loadRelationshipFilterOptions,
  relationshipLabel,
} from "../../../../apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options";

/**
 * Web Studio list filters offer relationship fields (Tenant, authors…) by the
 * related document, as Payload's own filter did: the options are the related
 * collection's documents, named by its title field.
 */

function json(body: unknown, ok = true) {
  return Response.json(body, { status: ok ? 200 : 500 });
}

describe("filterableRelationships", () => {
  it("keeps single-collection relationships a viewer may filter on", () => {
    expect(
      filterableRelationships([
        { name: "title", type: "text" },
        { name: "tenant", type: "relationship", relationTo: "tenants" },
        { name: "related", type: "relationship", relationTo: ["a", "b"] },
        {
          name: "secret",
          type: "relationship",
          relationTo: "users",
          admin: { hidden: true },
        },
      ]),
    ).toEqual([{ name: "tenant", relationTo: "tenants" }]);
  });
});

describe("loadRelationshipFilterOptions", () => {
  it("names each related document by its collection's title field", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      json({
        docs: [
          { id: 1, name: "E2E Tenant" },
          { id: 2, name: "" },
        ],
      }),
    );

    const options = await loadRelationshipFilterOptions({
      relationships: [{ name: "tenant", relationTo: "tenants" }],
      apiURL: "/api",
      titleFieldOf: () => "name",
      fetcher,
    });

    expect(options).toEqual({
      tenant: [
        { label: "E2E Tenant", value: "1" },
        { label: "#2", value: "2" },
      ],
    });
    const url = z.string().parse(fetcher.mock.calls[0]?.[0]);
    expect(url.startsWith("/api/tenants?")).toBe(true);
    expect(url).toContain("depth=0");
    expect(url).toContain("sort=name");
  });

  it("names each Site by its web address or number, never by ID", async () => {
    const SITE = "6a1f3c2e-0d4b-4c8a-9e7f-1b2c3d4e5f60";
    const OTHER_SITE = "7b2e4d3f-1e5c-4d9b-8f80-2c3d4e5f6071";

    const fetcher = vi.fn<typeof fetch>(async (input) =>
      input === "/api/web-studio/sites"
        ? json({
            sites: [
              { id: SITE, label: "give.example.org" },
              { id: OTHER_SITE, label: "Site 2" },
            ],
          })
        : json({ docs: [{ id: SITE }, { id: OTHER_SITE }] }),
    );

    await expect(
      loadRelationshipFilterOptions({
        relationships: [{ name: "site", relationTo: "site-presentations" }],
        apiURL: "/api",
        titleFieldOf: () => "id",
        fetcher,
      }),
    ).resolves.toEqual({
      site: [
        { label: "give.example.org", value: SITE },
        { label: "Site 2", value: OTHER_SITE },
      ],
    });
  });

  it("names pages with their full address so siblings with the same title stay distinct", async () => {
    const ABOUT = "11111111-1111-4111-8111-111111111111";
    const TEAM = "22222222-2222-4222-8222-222222222222";
    const HOME = "33333333-3333-4333-8333-333333333333";

    const fetcher = vi.fn<typeof fetch>(async () =>
      json({
        docs: [
          { id: HOME, title: "Home", slug: "home", parentPage: null },
          { id: ABOUT, title: "About", slug: "about", parentPage: null },
          { id: TEAM, title: "Team", slug: "team", parentPage: ABOUT },
        ],
      }),
    );

    const options = await loadRelationshipFilterOptions({
      relationships: [{ name: "page", relationTo: "pages" }],
      apiURL: "/api",
      titleFieldOf: () => "title",
      fetcher,
    });

    expect(options).toEqual({
      page: [
        { label: "Home (/)", value: HOME },
        { label: "About (/about)", value: ABOUT },
        { label: "Team (/about/team)", value: TEAM },
      ],
    });
  });

  it("offers no options for a collection that fails to load", async () => {
    const options = await loadRelationshipFilterOptions({
      relationships: [{ name: "tenant", relationTo: "tenants" }],
      apiURL: "/api",
      titleFieldOf: () => "name",
      fetcher: async () => json({}, false),
    });

    expect(options).toEqual({ tenant: [] });
  });
});

describe("relationshipLabel", () => {
  const options = [
    { label: "Give Hope", value: "1" },
    { label: "Global Fellowship", value: "2" },
  ];

  it("names a related document from its id, so cards never show a placeholder", () => {
    expect(relationshipLabel(2, options)).toBe("Global Fellowship");
    expect(relationshipLabel("1", options)).toBe("Give Hope");
  });

  it("reads the id of a populated relationship", () => {
    expect(relationshipLabel({ id: 1, name: "Give Hope" }, options)).toBe(
      "Give Hope",
    );
  });

  it("returns null when the option is not loaded", () => {
    expect(relationshipLabel(9, options)).toBeNull();
    expect(relationshipLabel(null, options)).toBeNull();
    expect(relationshipLabel(1, undefined)).toBeNull();
  });
});
