import { describe, expect, it } from "vitest";

import manifest from "../../../../docs/security/field-policies/manifest.json";
import * as census from "../../../../scripts/verify/field-policy-census.mjs";

const publicWebsiteHostPolicy = {
  type: "text",
  nullable: false,
  category: "public",
  mission_control: "v--",
  donor: "v--",
  missionary: "---",
  public: "---",
  export: "---",
};

describe("anonymous host projection", () => {
  it("pins the eight same-name overrides (D-18: AL-2676: ruling WP3b part 2 Q1 adds donor_portal_hosts.primary_domain, public over an internal floor; AL-2680: ruling WP7 4b (c) 3 adds currency_metadata.code, public over giving_source_codes.code's internal floor; AL-2680: the WP7 4c ruling on the release ID to anon adds site_releases.id and site_release_heads.release_id, public over the internal floors of id and release_id; AL-2680: the WP7 4e go adds missionaries.id and funds.id, public over the internal floor of id, because a public page's Give link carries the one checkout already accepts, and missionaries.id keeps the census's semantic class, internal; AL-2680: the coordinator's WP7 4e-2c ruling of 7 December 2026 adds the derived organization_website_hosts.host, public over site_domains.host's internal floor, while sites.primary_domain stays internal on Mission Control alone)", () => {
    expect(census.HOST_PROJECTION_FLOORS).toEqual({
      "site_domains.tenant_id": { category: "public", floor: "internal" },
      "donor_portal_hosts.primary_domain": {
        category: "public",
        floor: "internal",
      },
      "currency_metadata.code": { category: "public", floor: "internal" },
      "site_releases.id": { category: "public", floor: "internal" },
      "site_release_heads.release_id": {
        category: "public",
        floor: "internal",
      },
      "missionaries.id": { category: "public", floor: "internal" },
      "funds.id": { category: "public", floor: "internal" },
      "organization_website_hosts.host": {
        category: "public",
        floor: "internal",
      },
      "sites.name": { category: "public", floor: "contact" },
    });
    expect(
      (
        manifest.derived_record_types as Record<
          string,
          Record<string, unknown> | undefined
        >
      ).organization_website_hosts,
    ).toEqual({
      host: {
        type: "text",
        nullable: false,
        category: "public",
        mission_control: "v--",
        donor: "v--",
        missionary: "---",
        public: "---",
        export: "---",
      },
    });
    expect(manifest.record_types.sites.primary_domain).toEqual({
      type: "text",
      nullable: true,
      category: "internal",
      mission_control: "v--",
      donor: "---",
      missionary: "---",
      public: "---",
      export: "---",
    });
    expect(manifest.record_types.missionaries.id).toEqual({
      type: "uuid",
      nullable: false,
      category: "public",
      semantic_category: "internal",
      mission_control: "ve-",
      donor: "---",
      missionary: "---",
      public: "v--",
      export: "---",
    });
    expect(manifest.record_types.funds.id).toEqual({
      type: "uuid",
      nullable: false,
      category: "public",
      mission_control: "v--",
      donor: "---",
      missionary: "---",
      public: "v--",
      export: "---",
    });

    const admissionColumn = {
      category: "public",
      mission_control: "v--",
      donor: "---",
      missionary: "---",
      public: "v--",
      export: "---",
    };

    expect(manifest.record_types.site_releases.id).toMatchObject(
      admissionColumn,
    );
    expect(manifest.record_types.site_release_heads.release_id).toMatchObject(
      admissionColumn,
    );
    expect(manifest.record_types.site_releases.reach).toMatchObject(
      admissionColumn,
    );
    expect(manifest.record_types.site_releases.body).toMatchObject(
      admissionColumn,
    );
    expect(manifest.record_types.currency_metadata.code).toEqual({
      type: "text",
      nullable: false,
      category: "public",
      mission_control: "v--",
      donor: "---",
      missionary: "---",
      public: "v--",
      export: "---",
    });
    expect(manifest.record_types.donor_portal_hosts.primary_domain).toEqual({
      type: "text",
      nullable: true,
      category: "public",
      mission_control: "v--",
      donor: "---",
      missionary: "---",
      public: "v--",
      export: "---",
    });
    expect(census.manifestProblems(manifest)).toEqual([]);
  });

  it("rejects an obsolete donor_portal_hosts.primary_domain exception", () => {
    const copy = structuredClone(manifest);
    copy.record_types.donor_portal_hosts.primary_domain.category = "internal";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*donor_portal_hosts\.primary_domain.*stale/,
    );
  });

  it("rejects a public sites.primary_domain: the floor would become public", () => {
    const copy = structuredClone(manifest);
    copy.record_types.sites.primary_domain.category = "public";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*donor_portal_hosts\.primary_domain.*stale/,
    );
  });

  it("rejects an obsolete organization_website_hosts.host exception: a derived field's entry is checked as a physical one is", () => {
    const copy = {
      ...manifest,
      derived_record_types: {
        ...manifest.derived_record_types,
        organization_website_hosts: {
          host: { ...publicWebsiteHostPolicy, category: "internal" },
        },
      },
    };

    expect(census.manifestProblems(copy)).toContain(
      "FLOOR organization_website_hosts.host override is stale or no longer matches its reviewed categories",
    );
  });

  it("rejects a public site_domains.host: the floor of the derived host would become public", () => {
    const copy = structuredClone(manifest);
    copy.record_types.site_domains.host.category = "public";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*organization_website_hosts\.host.*stale/,
    );
  });

  it("rejects a public derived host with no reviewed entry", () => {
    const copy = {
      ...manifest,
      derived_record_types: {
        ...manifest.derived_record_types,
        other_hosts: { host: publicWebsiteHostPolicy },
      },
    };

    expect(census.manifestProblems(copy)).toContain(
      "FLOOR other_hosts.host is public but site_domains.host is internal; one column name has one category",
    );
  });

  it("rejects an adjacent public tenant ID", () => {
    const copy = structuredClone(manifest);
    copy.record_types.sites.tenant_id.category = "public";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*sites\.tenant_id/,
    );
  });

  it("rejects an obsolete currency_metadata.code exception", () => {
    const copy = structuredClone(manifest);
    copy.record_types.currency_metadata.code.category = "internal";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*currency_metadata\.code.*stale/,
    );
  });

  it.each([
    ["site_releases", "id"],
    ["site_release_heads", "release_id"],
    ["missionaries", "id"],
    ["funds", "id"],
  ] as const)("rejects an obsolete %s.%s exception", (record, column) => {
    const copy = structuredClone(manifest) as {
      record_types: Record<string, Record<string, { category: string }>>;
    };

    copy.record_types[record]![column]!.category = "internal";
    expect(census.manifestProblems(copy as typeof manifest).join("\n")).toMatch(
      new RegExp(`FLOOR .*${record}\\.${column}.*stale`),
    );
  });

  it("rejects an adjacent public release ID", () => {
    const copy = structuredClone(manifest);
    copy.record_types.media_uses.release_id.category = "public";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*site_release_heads\.release_id.*stale/,
    );
  });

  it("rejects any other public ID: only the reviewed IDs pass the floor", () => {
    const copy = structuredClone(manifest);
    copy.record_types.parties.id.category = "public";
    expect(census.manifestProblems(copy).join("\n")).toMatch(/FLOOR \w+\.id /);
  });

  it("rejects an obsolete exception", () => {
    const copy = structuredClone(manifest);
    copy.record_types.site_domains.tenant_id.category = "internal";
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*site_domains\.tenant_id.*stale/,
    );
  });

  it("rejects the override once its column leaves a manifest that keeps the table", () => {
    const copy = structuredClone(manifest);
    delete (copy.record_types.site_domains as Record<string, unknown>)
      .tenant_id;
    expect(census.manifestProblems(copy).join("\n")).toMatch(
      /FLOOR .*site_domains\.tenant_id.*stale/,
    );
  });

  it("holds the repository's manifest to the reviewed column, and leaves a manifest without Sites alone", () => {
    expect(manifest.record_types.site_domains.tenant_id.category).toBe(
      "public",
    );

    const copy = structuredClone(manifest) as {
      record_types: Record<string, unknown>;
    };

    delete copy.record_types.site_domains;
    expect(
      census
        .manifestProblems(copy as typeof manifest)
        .filter((problem: string) => problem.startsWith("FLOOR")),
    ).toEqual([]);
  });
});
