import { readFileSync } from "node:fs";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import {
  isString,
  isJsonBodyRecord,
} from "../../../apps/admin/lib/value-guards";
import { saveRetryDelay } from "../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-save-status";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TENANT = "00000000-0000-0000-0000-000000000001";
const SEED_SITE = "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8";
const OTHER_SITE = "5b53f899-8988-6455-fb3d-bb9fe896184c";
const PARENT_PAGE = "21000000-0000-0000-0000-000000000010";
const MISSIONARY = "20000000-0000-0000-0000-000000000001";
const RESTRICTED_MISSIONARY = "20000000-0000-0000-0000-000000000002";
const FUND = "21000000-0000-0000-0000-000000000001";
const RESTRICTED_FUND = "21000000-0000-0000-0000-000000000002";

interface SessionFixture {
  fault?: "missing" | "incompatible" | "hidden";
  available: boolean;
  session: boolean | "unavailable";
  rpc: { fn: string; args: unknown }[];
  headers: Record<string, string>;
}

const supabase = vi.hoisted((): SessionFixture => ({
  session: true,
  available: true,
  rpc: [],
  headers: {},
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Inspect tenant headers at SSR construction and vary getSession independently of the caller's subject RPCs, so missing sessions and restricted missionary and fund names can be tested without a CMS login.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      options: { global?: { headers?: Record<string, string> } },
    ) => {
      supabase.headers = options.global?.headers ?? {};

      return {
        auth: {
          getSession: async () => ({
            data: {
              session:
                supabase.session === true ? { user: { id: USER } } : null,
            },
            error:
              supabase.session === "unavailable" ? new Error("offline") : null,
          }),
        },
        rpc: async (
          fn: string,
          args: {
            p_tenant_id: string;
            p_missionary_id?: string;
            p_fund_id?: string;
          },
        ) => {
          supabase.rpc.push({ fn, args });

          if (supabase.fault === "missing") {
            return { data: null, error: { code: "PGRST202" } };
          }

          if (supabase.fault === "incompatible") {
            return {
              data: [
                { id: args.p_missionary_id ?? args.p_fund_id, name: "Private" },
              ],
              error: null,
            };
          }

          if (supabase.fault === "hidden") {
            return { data: [], error: null };
          }

          if (fn === "web_studio_missionary_subject") {
            if (
              args.p_tenant_id === TENANT &&
              args.p_missionary_id === MISSIONARY
            ) {
              return {
                data: [
                  {
                    id: MISSIONARY,
                    public_name: "Ana Field",
                    security_level: "standard",
                    security_level_source: "confirmed",
                  },
                ],
                error: null,
              };
            }

            if (
              args.p_tenant_id === TENANT &&
              args.p_missionary_id === RESTRICTED_MISSIONARY
            ) {
              return {
                data: [
                  {
                    id: RESTRICTED_MISSIONARY,
                    public_name: "A. North",
                    security_level: "restricted",
                    security_level_source: "manual",
                  },
                ],
                error: null,
              };
            }

            return { data: [], error: null };
          }

          if (fn === "web_studio_fund_subject") {
            if (args.p_tenant_id === TENANT && args.p_fund_id === FUND) {
              return {
                data: [
                  {
                    id: FUND,
                    public_name: "Clean Water",
                    public_description: "Wells",
                    is_active: true,
                    missionary_id: null,
                    worker_security_level: null,
                    worker_security_level_source: null,
                  },
                ],
                error: null,
              };
            }

            if (
              args.p_tenant_id === TENANT &&
              args.p_fund_id === RESTRICTED_FUND
            ) {
              return {
                data: [
                  {
                    id: RESTRICTED_FUND,
                    public_name: "A. North",
                    public_description: null,
                    is_active: true,
                    missionary_id: RESTRICTED_MISSIONARY,
                    worker_security_level: "restricted",
                    worker_security_level_source: "manual",
                  },
                ],
                error: null,
              };
            }

            return { data: [], error: null };
          }

          throw new Error(fn);
        },
      };
    },
  ),
}));

let handler: (typeof import("../../../apps/admin/src/cms/create-from-template-endpoint"))["webStudioCreateFromTemplateEndpoint"]["handler"];
let PAGE_STARTERS: (typeof import("../../../apps/admin/src/cms/starters"))["PAGE_STARTERS"];

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

  const module =
    await import("../../../apps/admin/src/cms/create-from-template-endpoint");

  handler = module.webStudioCreateFromTemplateEndpoint.handler;
  ({ PAGE_STARTERS } = await import("../../../apps/admin/src/cms/starters"));
}, 60_000);

beforeEach(() => {
  delete supabase.fault;
  supabase.available = true;
  supabase.session = true;
  supabase.rpc = [];
});

const actor = {
  id: USER,
  collection: "principal-links",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000201",
  staffRole: "development",
  isTenantAdmin: false,
};

type MockDoc = JsonBodyObject & { id: string };

async function makeReq({
  body,
  sites = [SEED_SITE],
  pages = [],
  user = actor,
  contentType = "application/json",
}: {
  body: unknown;
  sites?: string[];
  pages?: MockDoc[];
  user?:
    | (Omit<typeof actor, "staffRole"> & { staffRole: string | null })
    | null;
  contentType?: string;
}) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  Object.assign(payload, {
    db: {
      pool: {
        query: async () => ({
          rows: [
            { missionary: supabase.available, project: supabase.available },
          ],
        }),
      },
    },
  });

  const find = vi
    .spyOn(payload, "find")
    .mockImplementation(async ({ collection }) => {
      let docs: MockDoc[] = [];

      if (collection === "site-presentations") {
        docs = sites.map((id) => ({ id, tenant: TENANT }));
      } else if (collection === "pages") {
        docs = pages;
      }

      return {
        docs,
        hasNextPage: false,
        hasPrevPage: false,
        limit: 0,
        pagingCounter: 1,
        totalDocs: docs.length,
        totalPages: 1,
      };
    });

  const create = vi
    .spyOn(payload, "create")
    .mockImplementation(async ({ data }) => ({
      id: "00000000-0000-4000-8000-00000000c0de",
      ...data,
    }));

  const req = await createPayloadRequest({
    payload,
    user,
    req: new Request(
      "https://admin.test/web-studio/api/web-studio/create-from-template",
      {
        method: "POST",
        headers: { "content-type": contentType, cookie: "sb-token=1" },
        body: isString(body) ? body : JSON.stringify(body),
      },
    ),
  });

  return { req, find, create };
}

async function respond(options: Parameters<typeof makeReq>[0]) {
  const made = await makeReq(options);
  const response = await handler(made.req);

  const body: unknown = await response.json();

  if (!isJsonBodyRecord(body)) {
    throw new Error("Expected a JSON response object");
  }

  return {
    ...made,
    status: response.status,
    body,
  };
}

describe("test 10: starters in code and the create-from-template endpoint", () => {
  it("lists the starters from code, one per family, with no ministry-update starter", () => {
    expect(
      PAGE_STARTERS.map((starter) => [starter.key, starter.family]),
    ).toEqual([
      ["standard", "standard"],
      ["article", "article"],
      ["missionary-giving", "missionary"],
      ["project", "project"],
    ]);

    const gallery = readFileSync(
      "apps/admin/src/cms-ui/web-studio/flows/studio-templates.tsx",
      "utf-8",
    );

    expect(gallery).toContain("cms/starters");
    expect(gallery).not.toMatch(/page-templates|PAGE_TEMPLATES_SLUG/);
  });

  it("refuses the wrong kind and makes both ordinary starts without a missionary or project source", async () => {
    supabase.session = false;

    const input = {
      starterKey: "article",
      site: SEED_SITE,
      title: "News",
      slug: "news",
    };

    const wrong = await respond({ body: { ...input, family: "standard" } });
    expect(wrong.status).toBe(400);
    expect(wrong.create).not.toHaveBeenCalled();

    for (const family of ["standard", "article"]) {
      const answer = await respond({
        body: { ...input, starterKey: family, family },
      });

      expect(answer.status).toBe(200);
      expect(answer.create.mock.calls[0]?.[0].data).toMatchObject({
        family,
        templateVersion: 1,
      });
      expect(answer.create.mock.calls[0]?.[0].data).toHaveProperty(
        "templateDigest",
        expect.stringMatching(/^[a-f0-9]{64}$/),
      );
    }

    expect(supabase.rpc).toEqual([]);
  });

  it.each([undefined, null, "", "2024-02-29"])(
    "passes the supplied day %s to the article draft without choosing one",
    async (articleDate) => {
      const { create, status } = await respond({
        body: {
          starterKey: "article",
          site: SEED_SITE,
          title: "News",
          slug: "news",
          articleDate,
        },
      });

      expect(status).toBe(200);
      expect(create.mock.calls[0]?.[0].data.articleDate).toBe(articleDate);
    },
  );

  it("requires a single address part for a nested page", async () => {
    const { status, create } = await respond({
      body: {
        starterKey: "standard",
        site: SEED_SITE,
        title: "Visiting",
        slug: "about/visiting",
        parentPage: PARENT_PAGE,
      },
    });

    expect(status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it("creates a pages draft with family, Site and starter through the actor port", async () => {
    const { status, body, create } = await respond({
      body: {
        starterKey: "standard",
        site: SEED_SITE,
        title: "About us",
        slug: "About Us",
        parentPage: PARENT_PAGE,
      },
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      id: "00000000-0000-4000-8000-00000000c0de",
      collectionSlug: "pages",
    });
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      collection: "pages",
      draft: true,
      overrideAccess: false,
      data: {
        site: SEED_SITE,
        family: "standard",
        templateKey: "standard",
        title: "About us",
        slug: "about-us",
        parentPage: PARENT_PAGE,
        legacyContentFallback: true,
      },
    });
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty("data.tenant");
  });

  describe.each([
    { starterKey: "missionary-giving", missionaryId: MISSIONARY },
    { starterKey: "project", fundId: FUND },
  ])("$starterKey", (input) => {
    it("refuses an owner answer of another shape at once, even after a successful gallery check", async () => {
      supabase.fault = "incompatible";
      const result = await respond({ body: input });
      expect(saveRetryDelay(result.status, new Headers())).toBeNull();
      expect(result.body.error).toMatch(/template.*unavailable/i);
      expect(result.create).not.toHaveBeenCalled();
    });

    it("lets the form ask again when the owner could not be read", async () => {
      supabase.fault = "missing";
      await expect(respond({ body: input })).rejects.toThrow(
        /could not check the (missionary|fund)/,
      );
    });

    it("checks the contract again on direct submission and leaves ordinary starts working", async () => {
      supabase.available = false;
      const result = await respond({ body: input });
      expect(saveRetryDelay(result.status, new Headers())).toBeNull();
      expect(result.body.error).toMatch(/template.*unavailable/i);
      expect(result.create).not.toHaveBeenCalled();

      for (const starterKey of ["standard", "article"]) {
        const ordinary = await respond({
          body: { starterKey, title: "News", slug: "news" },
        });

        expect(ordinary.status).toBe(200);
        expect(ordinary.create).toHaveBeenCalledOnce();
      }

      expect(supabase.rpc).toEqual([]);
    });

    it("does not disclose whether an unavailable record exists", async () => {
      supabase.fault = "hidden";
      const result = await respond({ body: input });
      expect(result.status).toBe(404);
      expect(result.body.error).toMatch(/missionary|fund/i);
      expect(result.create).not.toHaveBeenCalled();
    });
  });

  it("names a missionary page from web_studio_missionary_subject public_name on the caller's own session", async () => {
    const { status, create } = await respond({
      body: {
        starterKey: "missionary-giving",
        site: SEED_SITE,
        missionaryId: RESTRICTED_MISSIONARY,
      },
    });

    expect(status).toBe(200);
    expect(supabase.rpc).toEqual([
      {
        fn: "web_studio_missionary_subject",
        args: {
          p_tenant_id: TENANT,
          p_missionary_id: RESTRICTED_MISSIONARY,
        },
      },
    ]);
    expect(supabase.headers).toEqual({
      "x-asym-tenant": TENANT,
      "x-asym-assignment": actor.assignmentId,
    });
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        family: "missionary",
        missionaryId: RESTRICTED_MISSIONARY,
        title: "A. North — Give",
        slug: `a-north-${RESTRICTED_MISSIONARY.slice(0, 8)}`,
      },
    });
  });

  it("names a project page from web_studio_fund_subject and masks restricted worker funds", async () => {
    const { status, create } = await respond({
      body: { starterKey: "project", site: SEED_SITE, fundId: FUND },
    });

    expect(status).toBe(200);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        family: "project",
        fundId: FUND,
        title: "Clean Water",
        summary: "Wells",
      },
    });

    const restricted = await respond({
      body: { starterKey: "project", site: SEED_SITE, fundId: RESTRICTED_FUND },
    });

    expect(restricted.status).toBe(200);
    expect(restricted.create.mock.calls[0]?.[0]).toMatchObject({
      data: {
        family: "project",
        fundId: RESTRICTED_FUND,
        title: "A. North",
        summary: null,
      },
    });
  });

  it("refuses in JSON when the organization has no presentation", async () => {
    const { status, body, create } = await respond({
      body: { starterKey: "standard", title: "x", slug: "x" },
      sites: [],
    });

    expect(status).toBe(409);
    expect(body.error).toMatch(/no website/);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a Site that is not one of the organization's presentations", async () => {
    const { status, body, create } = await respond({
      body: { starterKey: "standard", site: OTHER_SITE, title: "x", slug: "x" },
    });

    expect(status).toBe(403);
    expect(body).toMatchObject({ code: "website_unavailable" });
    expect(create).not.toHaveBeenCalled();
  });

  it("does not ask for sign-in when the check of a page reference is unavailable", async () => {
    supabase.session = "unavailable";

    const body = {
      starterKey: "missionary-giving",
      site: SEED_SITE,
      missionaryId: MISSIONARY,
    };

    const result = await respond({ body });

    expect.soft(result.status).toBe(503);
    expect(result.create).not.toHaveBeenCalled();

    const { pageFamilyRule } =
      await import("../../../apps/admin/src/cms/tenancy/page-rules");

    const { req } = await makeReq({ body });
    const data = { family: "missionary", missionaryId: MISSIONARY };

    await expect(
      pageFamilyRule({
        req,
        data,
        merged: data,
        originalDoc: undefined,
        operation: "create",
        tenant: TENANT,
        asActor: true,
      }),
    ).rejects.toMatchObject({ name: "Forbidden" });
  });

  it("refuses a missionary page with no session, and a person who cannot edit", async () => {
    supabase.session = false;

    const noSession = await respond({
      body: {
        starterKey: "missionary-giving",
        site: SEED_SITE,
        missionaryId: MISSIONARY,
      },
    });

    expect(noSession.status).toBe(403);
    expect(noSession.create).not.toHaveBeenCalled();
    supabase.session = true;

    await expect(
      respond({
        body: {
          starterKey: "standard",
          site: SEED_SITE,
          title: "x",
          slug: "x",
        },
        user: { ...actor, staffRole: null },
      }),
    ).rejects.toMatchObject({ name: "Forbidden", status: 403 });
  });

  it("accepts PostgreSQL UUIDs that are not RFC 4122 (seed Sites, missionaries and funds) in the request body (D-16 ruling)", async () => {
    for (const body of [
      { starterKey: "standard", site: SEED_SITE, title: "x", slug: "x" },
      {
        starterKey: "missionary-giving",
        site: SEED_SITE,
        missionaryId: MISSIONARY,
      },
      { starterKey: "project", site: SEED_SITE, fundId: FUND },
    ]) {
      expect((await respond({ body })).status).toBe(200);
    }

    expect(
      (
        await respond({
          body: {
            starterKey: "standard",
            site: "not-a-uuid",
            title: "x",
            slug: "x",
          },
        })
      ).status,
    ).toBe(400);
  });

  it("keeps its refusals: 415 for a body that is not JSON, 400 for a bad body, an unknown starter or an empty address", async () => {
    expect(
      (
        await respond({
          body: "starterKey=standard",
          contentType: "text/plain",
        })
      ).status,
    ).toBe(415);
    expect((await respond({ body: { title: "x" } })).status).toBe(400);
    expect(
      (await respond({ body: { starterKey: "nope", site: SEED_SITE } })).status,
    ).toBe(404);

    const empty = await respond({
      body: {
        starterKey: "standard",
        site: SEED_SITE,
        title: "x",
        slug: "!!!",
      },
    });

    expect(empty.status).toBe(400);
    expect(empty.body.fieldErrors).toEqual({
      slug: ["Enter an address with at least one letter or number."],
    });
  });

  it("carries over parentPage when copying a nested page", async () => {
    const originalId = "31000000-0000-0000-0000-000000000001";
    const updatedAt = "2026-12-01T07:00:00.000Z";

    const { status, create } = await respond({
      pages: [
        {
          id: originalId,
          tenant: TENANT,
          site: SEED_SITE,
          family: "standard",
          slug: "team",
          parentPage: PARENT_PAGE,
          title: "Team",
          summary: "Our team",
          seoDescription: "About our team",
          layout: [],
          content: null,
          legacyContentFallback: true,
          updatedAt,
        },
      ],
      body: {
        starterKey: "article",
        family: "article",
        site: SEED_SITE,
        slug: "team-story",
        articleDate: "2026-12-29",
        source: { id: originalId, updatedAt },
      },
    });

    expect(status).toBe(200);
    expect(create).toHaveBeenCalledOnce();
    expect(create.mock.calls[0]?.[0]?.data).toMatchObject({
      parentPage: PARENT_PAGE,
      slug: "team-story",
      family: "article",
    });
  });
});
