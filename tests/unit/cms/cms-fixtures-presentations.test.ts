import { BasePayload } from "../../../apps/admin/node_modules/payload/dist/index.js";
import { assert, describe, expect, it, vi } from "vitest";

type PresentationStep =
  typeof import("../../../apps/admin/src/cms/site-presentation-step.ts");

const h = {
  ensure: vi.fn<PresentationStep["ensureSitePresentation"]>(),
};

const TENANT_A = "00000000-0000-0000-0000-000000000001";
const TENANT_B = "00000000-0000-0000-0000-000000000002";
const SITE_1 = "5b53f899-8988-6455-fb3d-bb9fe896184c";
const SITE_2 = "fb579386-29aa-f665-03e5-84adfaaff133";
const NOT_A_SITE = "0b0f4a52-38b4-4c55-a1d2-2b2a3e9f0c11";

describe("AL-2679 WP6 rest: the local and CI fixtures present the seed's Sites", () => {
  it("keeps the strict journey's menu separate from the default site's main menu", async () => {
    const { seedScopeDocuments } =
      await import("../../../scripts/cms/lib/cms-fixtures.mjs");

    const { CMS_SCOPE } =
      await import("../../../scripts/cms/lib/local-data.mjs");

    const sites = Object.values(CMS_SCOPE.sites);
    const menus: unknown[] = [];

    await seedScopeDocuments({
      async find({
        collection,
        where,
      }: {
        collection: string;
        where: { id?: { equals: string } };
      }) {
        const site = sites.find((item) => item.mediaId === where.id?.equals);

        return {
          docs:
            collection === "media" && site
              ? [{ id: site.mediaId, tenant: site.tenantId }]
              : [],
        };
      },
      async create({
        collection,
        data,
      }: {
        collection: string;
        data: { site: string };
      }) {
        if (collection === "navigation") {
          menus.push(data);
        }

        return { id: data.site, ...data };
      },
    });

    expect(menus).toMatchObject(
      sites.map(({ siteId, marker }) => ({
        label: marker,
        site: siteId,
        purpose: "footer",
        items: [{ label: marker, page: siteId }],
      })),
    );
  });

  it("makes each Site's presentation through the one CMS step, reading the Site from the Sites the fixture read from Core", async () => {
    h.ensure.mockImplementation(async (_payload, { siteId }) => ({
      id: siteId,
    }));

    const { seedCmsFixtures } =
      await import("../../../scripts/cms/lib/cms-fixtures.mjs");

    const payload = new BasePayload();
    const directLookup = vi.spyOn(payload, "find");
    const direct = vi.spyOn(payload, "create");

    const sites = [
      { id: SITE_1, tenantId: TENANT_A, isDefault: false, mediaId: NOT_A_SITE },
      { id: SITE_2, tenantId: TENANT_B, isDefault: false, mediaId: NOT_A_SITE },
    ];

    const summary = await seedCmsFixtures(payload, sites, h.ensure);
    expect(directLookup).not.toHaveBeenCalled();
    expect(direct).not.toHaveBeenCalled();
    expect(h.ensure).toHaveBeenCalledTimes(2);

    for (const [index, site] of sites.entries()) {
      const mockCall = h.ensure.mock.calls[index];
      assert.isDefined(mockCall);
      const [given, args] = mockCall;
      expect(given).toBe(payload);
      expect(args.siteId).toBe(site.id);
      expect(args.actingTenantId).toBeUndefined();
      await expect(args.readSite(site.id)).resolves.toEqual({
        id: site.id,
        tenantId: site.tenantId,
      });
      await expect(args.readSite(NOT_A_SITE)).resolves.toBeNull();
    }

    expect(summary["site presentations"]).toBe("2");
  });

  it("finds a Site the way the step asks for it, whatever the letter case of the id it was given", async () => {
    h.ensure.mockReset();
    h.ensure.mockImplementation(async (_payload, { siteId }) => ({
      id: siteId,
    }));

    const { seedCmsFixtures } =
      await import("../../../scripts/cms/lib/cms-fixtures.mjs");

    await seedCmsFixtures(
      new BasePayload(),
      [
        {
          id: SITE_1.toUpperCase(),
          tenantId: TENANT_A,
          isDefault: false,
          mediaId: NOT_A_SITE,
        },
      ],
      h.ensure,
    );
    const firstCall = h.ensure.mock.calls[0];
    assert.isDefined(firstCall);
    const [, args] = firstCall;
    await expect(args.readSite(SITE_1)).resolves.toEqual({
      id: SITE_1,
      tenantId: TENANT_A,
    });
  });
});
