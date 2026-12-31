import { beforeAll, describe, expect, it, vi } from "vitest";

import { mayHaveChildren } from "../../../apps/admin/src/cms/page-family";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

import type {
  DocumentData,
  DocumentRule,
} from "../../../apps/admin/src/cms/tenancy/tenant-scoped";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TENANT = "00000000-0000-4000-8000-000000000101";
const OTHER = "00000000-0000-4000-8000-000000000102";
const MISSIONARY = "20000000-0000-0000-0000-000000000001";
const DO_NOT_PUBLISH_MISSIONARY = "20000000-0000-0000-0000-000000000002";
const FOREIGN_MISSIONARY = "20000000-0000-0000-0000-000000000009";
const FUND = "21000000-0000-0000-0000-000000000001";
const SYSTEM_FUND = "21000000-0000-0000-0000-000000000002";
const DO_NOT_PUBLISH_FUND = "21000000-0000-0000-0000-000000000003";
const FOREIGN_FUND = "21000000-0000-0000-0000-000000000009";

const missionaries = [
  {
    id: MISSIONARY,
    tenant_id: TENANT,
    public_name: "Ana",
    security_level: "standard",
    security_level_source: "confirmed",
    do_not_publish: false,
  },
  {
    id: DO_NOT_PUBLISH_MISSIONARY,
    tenant_id: TENANT,
    public_name: "Hidden Worker",
    security_level: "restricted",
    security_level_source: "manual",
    do_not_publish: true,
  },
  {
    id: FOREIGN_MISSIONARY,
    tenant_id: OTHER,
    public_name: "Bo",
    security_level: "standard",
    security_level_source: "confirmed",
    do_not_publish: false,
  },
];

const funds = [
  {
    id: FUND,
    tenant_id: TENANT,
    system_purpose: null,
    public_name: "Wells",
    public_description: null,
    is_active: true,
    missionary_id: null,
    do_not_publish: false,
  },
  {
    id: SYSTEM_FUND,
    tenant_id: TENANT,
    system_purpose: "fee_cover",
    public_name: "Fees",
    public_description: null,
    is_active: true,
    missionary_id: null,
    do_not_publish: false,
  },
  {
    id: DO_NOT_PUBLISH_FUND,
    tenant_id: TENANT,
    system_purpose: null,
    public_name: "Hidden Fund",
    public_description: null,
    is_active: true,
    missionary_id: DO_NOT_PUBLISH_MISSIONARY,
    do_not_publish: true,
  },
  {
    id: FOREIGN_FUND,
    tenant_id: OTHER,
    system_purpose: null,
    public_name: "Other",
    public_description: null,
    is_active: true,
    missionary_id: null,
    do_not_publish: false,
  },
];

interface SessionState {
  session: boolean;
  headers: Record<string, string>;
}

const state: SessionState = {
  session: true,
  headers: {},
};

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Page-family checks must inspect both scope headers at client construction and vary session and reference ownership without reading live missionary or fund rows.
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(
    (
      _url: string,
      _key: string,
      options: { global?: { headers?: Record<string, string> } },
    ) => {
      state.headers = options.global?.headers ?? {};

      return {
        auth: {
          getSession: async () => ({
            data: { session: state.session ? { user: { id: USER } } : null },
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
          if (fn === "web_studio_missionary_subject") {
            return {
              data: missionaries.flatMap((row) =>
                row.tenant_id === args.p_tenant_id &&
                row.id === args.p_missionary_id &&
                !row.do_not_publish
                  ? [
                      {
                        id: row.id,
                        public_name: row.public_name,
                        security_level: row.security_level,
                        security_level_source: row.security_level_source,
                      },
                    ]
                  : [],
              ),
              error: null,
            };
          }

          if (fn === "web_studio_fund_subject") {
            return {
              data: funds.flatMap((row) =>
                row.tenant_id === args.p_tenant_id &&
                row.id === args.p_fund_id &&
                row.system_purpose === null &&
                !row.do_not_publish
                  ? [
                      {
                        id: row.id,
                        public_name: row.public_name,
                        public_description: row.public_description,
                        is_active: row.is_active,
                        missionary_id: row.missionary_id,
                        worker_security_level: null,
                        worker_security_level_source: null,
                      },
                    ]
                  : [],
              ),
              error: null,
            };
          }

          throw new Error(fn);
        },
      };
    },
  ),
}));

let pageFamilyRule: DocumentRule;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  ({ pageFamilyRule } =
    await import("../../../apps/admin/src/cms/tenancy/page-rules"));
});

const actor = {
  id: USER,
  collection: "principal-links",
  tenantId: TENANT,
  assignmentId: "00000000-0000-4000-8000-000000000201",
  staffRole: "development",
  isTenantAdmin: false,
};

async function judge(
  merged: DocumentData,
  {
    user = actor,
    cookie = "sb-token=1",
    available = true,
  }: { user?: typeof actor | null; cookie?: string; available?: boolean } = {},
) {
  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  Object.assign(payload, {
    db: {
      pool: {
        query: async () => ({
          rows: [{ missionary: available, project: available }],
        }),
      },
    },
  });

  const req = await createPayloadRequest({
    payload,
    user,
    req: { headers: new Headers(cookie ? { cookie } : {}) },
  });

  const { url: _url, ...request } = req;

  return await pageFamilyRule({
    req: request,
    operation: "create",
    data: merged,
    merged,
    originalDoc: undefined,
    tenant: TENANT,
    asActor: user !== null,
  });
}

const paths = async (refusals: Promise<{ path: string }[]>) =>
  (await refusals).map((item) => item.path);

describe("test 6: each page family's rule, checked on the caller's own session", () => {
  it("a page can have children while an article is a leaf", () => {
    expect(mayHaveChildren("standard")).toBe(true);
    expect(mayHaveChildren("article")).toBe(false);
  });

  it.each(["standard", "project", "missionary"])(
    "rejects an article date on a %s page",
    async (family) => {
      await expect(
        paths(judge({ family, articleDate: "2024-02-29" })),
      ).resolves.toContain("articleDate");
    },
  );

  it("accepts a blank article draft or a leap day but never a home address or an impossible date", async () => {
    const article = { family: "article", slug: "news" };
    await expect(judge(article)).resolves.toEqual([]);
    await expect(
      judge({ ...article, articleDate: "2028-02-29" }),
    ).resolves.toEqual([]);
    await expect(
      paths(judge({ ...article, articleDate: "2026-02-31" })),
    ).resolves.toEqual(["articleDate"]);
    await expect(paths(judge({ ...article, slug: "home" }))).resolves.toEqual([
      "slug",
    ]);
    await expect(paths(judge({ ...article, slug: "/" }))).resolves.toEqual([
      "slug",
    ]);
    await expect(paths(judge({ ...article, fundId: FUND }))).resolves.toEqual([
      "fundId",
    ]);
  });

  it.each([
    ["hero", "Hero"],
    ["cards", "Cards"],
    ["faq", "FAQ"],
    ["form", "Form"],
    ["impact-stats", "Impact statistics"],
  ])("refuses %s by name in an article", async (blockType, label) => {
    const result = await judge({
      family: "article",
      layout: [{ blockType }],
    });

    expect(result).toMatchObject([{ path: "layout.0" }]);
    expect(result[0]?.message).toContain(label);
  });

  it.each([
    [
      "standard with a missionary",
      { family: "standard", missionaryId: MISSIONARY },
      ["missionaryId"],
    ],
    ["standard with a fund", { family: "standard", fundId: FUND }, ["fundId"]],
    [
      "missionary without a missionary",
      { family: "missionary" },
      ["missionaryId"],
    ],
    [
      "missionary with a fund",
      { family: "missionary", missionaryId: MISSIONARY, fundId: FUND },
      ["fundId"],
    ],
    ["project without a fund", { family: "project" }, ["fundId"]],
    [
      "project with a missionary",
      { family: "project", fundId: FUND, missionaryId: MISSIONARY },
      ["missionaryId"],
    ],
    [
      "a reference that is not a UUID",
      { family: "missionary", missionaryId: "not-a-uuid" },
      ["missionaryId"],
    ],
  ])("refuses %s", async (_label, merged, expected) => {
    await expect(paths(judge(merged))).resolves.toEqual(expected);
  });

  it("keeps a standard page with neither reference", async () => {
    await expect(judge({ family: "standard" })).resolves.toEqual([]);
  });

  it.each([
    { family: "missionary", missionaryId: MISSIONARY },
    { family: "project", fundId: FUND },
  ])(
    "refuses a direct $family create without a compatible owner",
    async (data) => {
      const refusals = await judge(data, { available: false });
      expect(refusals).toHaveLength(1);
      expect(refusals[0]?.message).toMatch(/template.*unavailable/i);
    },
  );

  it("keeps the organization's own missionary and fund, read with both scope headers", async () => {
    await expect(
      judge({ family: "missionary", missionaryId: MISSIONARY }),
    ).resolves.toEqual([]);
    expect(state.headers).toEqual({
      "x-asym-tenant": TENANT,
      "x-asym-assignment": actor.assignmentId,
    });
    await expect(judge({ family: "project", fundId: FUND })).resolves.toEqual(
      [],
    );
  });

  it.each([
    [
      "another organization's missionary",
      { family: "missionary", missionaryId: FOREIGN_MISSIONARY },
      "missionaryId",
    ],
    [
      "another organization's fund",
      { family: "project", fundId: FOREIGN_FUND },
      "fundId",
    ],
    [
      "a fund with system_purpose set",
      { family: "project", fundId: SYSTEM_FUND },
      "fundId",
    ],
    [
      "a do_not_publish missionary",
      { family: "missionary", missionaryId: DO_NOT_PUBLISH_MISSIONARY },
      "missionaryId",
    ],
    [
      "a fund of a do_not_publish worker",
      { family: "project", fundId: DO_NOT_PUBLISH_FUND },
      "fundId",
    ],
  ])("refuses %s", async (_label, merged, path) => {
    await expect(paths(judge(merged))).resolves.toEqual([path]);
  });

  it("refuses every check with no session: no cookie, no Supabase session, or no actor (the E2E bypass and the service port)", async () => {
    const missionary = { family: "missionary", missionaryId: MISSIONARY };
    await expect(paths(judge(missionary, { cookie: "" }))).resolves.toEqual([
      "missionaryId",
    ]);
    state.session = false;

    try {
      await expect(paths(judge(missionary))).resolves.toEqual(["missionaryId"]);
    } finally {
      state.session = true;
    }

    await expect(
      paths(judge({ family: "project", fundId: FUND }, { user: null })),
    ).resolves.toEqual(["fundId"]);
  });
});
