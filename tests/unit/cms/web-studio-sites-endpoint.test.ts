import { randomUUID } from "node:crypto";

import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { beforeValidate } from "../../../apps/admin/node_modules/payload/dist/fields/hooks/beforeValidate/index.js";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createSitesEndpoint } from "../../../apps/admin/src/cms/sites-endpoint";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";

type Ports = Parameters<typeof createSitesEndpoint>[0];

const TENANT = randomUUID();
const FIRST = randomUUID();
const SECOND = randomUUID();
const THIRD = randomUUID();

const ports = {
  open: vi.fn<Ports["open"]>(),
  find: vi.fn<Ports["find"]>(),
};

const active = new Map<string, string | null>();
const hostReads: unknown[] = [];

const transport: typeof fetch = async (input, init) => {
  expect(postgrestRequestUrl(input).pathname).toBe(
    "/rest/v1/rpc/web_studio_active_sites",
  );

  const args = z
    .strictObject({ p_tenant_id: z.guid() })
    .parse(await new Response(init?.body).json());

  hostReads.push(args);

  return Response.json([...active].map(([id, host]) => ({ id, host })));
};

const staff = {
  id: randomUUID(),
  collection: "principal-links",
  tenantId: TENANT,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

async function requestAs(user: typeof staff | null = staff) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({
    payload,
    user,
    req: new Request("https://admin.test/web-studio/api/web-studio/sites"),
  });
}

async function readSites() {
  const response = await createSitesEndpoint(ports).handler(await requestAs());

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");

  return z.unknown().parse(await response.json());
}

beforeEach(() => {
  active.clear();
  active.set(THIRD, null);
  active.set(FIRST, null);
  active.set(SECOND, "give.example.org");
  hostReads.length = 0;
  ports.open.mockReset().mockResolvedValue({
    tenantId: TENANT,
    client: createFakeSupabaseClient(transport),
  });
  ports.find.mockReset().mockResolvedValue([
    { id: THIRD, createdAt: "2026-12-03T00:00:00.000Z" },
    { id: FIRST, createdAt: "2026-12-01T00:00:00.000Z" },
    { id: SECOND, createdAt: "2026-12-02T00:00:00.000Z" },
  ]);
});

describe("GET /web-studio/sites names each Site of the organization", () => {
  it("labels a Site with its live web address and numbers the others by age", async () => {
    await expect(readSites()).resolves.toEqual({
      sites: [
        { id: FIRST, label: "Site 1" },
        { id: SECOND, label: "give.example.org" },
        { id: THIRD, label: "Site 3" },
      ],
    });
    expect(hostReads).toEqual([{ p_tenant_id: TENANT }]);
    expect(ports.find).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      collection: "site-presentations",
    });
  });

  it("leaves out inactive websites and active websites without a presentation", async () => {
    active.delete(FIRST);
    active.set(randomUUID(), "not-ready.example.org");

    await expect(readSites()).resolves.toEqual({
      sites: [
        { id: SECOND, label: "give.example.org" },
        { id: THIRD, label: "Site 2" },
      ],
    });
  });

  it.each(["session", "websites", "presentations"])(
    "reports missing %s instead of guessing website names or showing an empty list",
    async (missing) => {
      if (missing === "session") {
        ports.open.mockResolvedValue(null);
      } else if (missing === "websites") {
        ports.open.mockResolvedValue({
          tenantId: TENANT,
          client: createFakeSupabaseClient(async () => Response.json(null)),
        });
      } else {
        ports.find.mockRejectedValue(new Error("Offline"));
      }

      const response = await createSitesEndpoint(ports).handler(
        await requestAs(),
      );

      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      await expect(response.json()).resolves.toEqual({
        error: "Web Studio couldn't check your websites. Try again.",
      });
    },
  );

  it("refuses a caller who may not edit in Web Studio", async () => {
    await expect(
      createSitesEndpoint(ports).handler(await requestAs(null)),
    ).rejects.toMatchObject({ status: 403 });
    expect(ports.find).not.toHaveBeenCalled();
  });

  it("is mounted on Web Studio's API", async () => {
    const config = await (
      await import("../../../apps/admin/payload.config")
    ).default;

    expect(config.endpoints).toContainEqual(
      expect.objectContaining({ method: "get", path: "/web-studio/sites" }),
    );
  });
});

describe("a new page or menu takes the organization's only Site", () => {
  async function siteOfNew(
    slug: "pages" | "navigation",
    sites: string[],
    data: { site?: string } = {},
    user: typeof staff | null = staff,
  ) {
    const req = await requestAs(user);
    const find = vi.fn(async () => ({ docs: sites.map((id) => ({ id })) }));
    Object.assign(req.payload, { find });

    const collection = req.payload.config.collections.find(
      (candidate) => candidate.slug === slug,
    );

    assert.isDefined(collection);

    const prepared = await beforeValidate({
      collection,
      context: req.context,
      data: { tenant: TENANT, ...data },
      doc: {},
      global: null,
      operation: "create",
      overrideAccess: true,
      req,
    });

    const { site } = z.object({ site: z.string().optional() }).parse(prepared);

    return { site, find };
  }

  it.each(["pages", "navigation"] as const)(
    "%s: the only Site, read inside the caller's organization",
    async (slug) => {
      const { site, find } = await siteOfNew(slug, [FIRST]);
      expect(site).toBe(FIRST);
      expect(find).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          collection: "site-presentations",
          overrideAccess: false,
          where: { tenant: { equals: TENANT } },
        }),
      );
    },
  );

  it.each(["pages", "navigation"] as const)(
    "%s: no Site is assumed when there are two or none, when one was sent, or with no editor",
    async (slug) => {
      expect((await siteOfNew(slug, [FIRST, SECOND])).site).toBeUndefined();
      expect((await siteOfNew(slug, [])).site).toBeUndefined();

      const sent = await siteOfNew(slug, [FIRST], { site: SECOND });
      expect(sent.site).toBe(SECOND);
      expect(sent.find).not.toHaveBeenCalled();

      const nobody = await siteOfNew(slug, [FIRST], {}, null);
      expect(nobody.site).toBeUndefined();
      expect(nobody.find).not.toHaveBeenCalled();
    },
  );
});
