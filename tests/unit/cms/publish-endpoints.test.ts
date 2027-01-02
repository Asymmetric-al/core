import { readSitePageLinks } from "@asym/api/cms/publish/reads";
import { PAGE_STARTERS } from "../../../apps/admin/src/cms/starters";
import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { randomUUID } from "node:crypto";

import { PictureRefusalError } from "@asym/api/cms/publish/fulfil";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";
import { loadWithLimits } from "../../fixtures/cms-capacity";
import { pageVideo, prose } from "../../fixtures/existing-page-text";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import {
  markWebStudioUnavailable,
  readWebStudioRefusal,
} from "../../../apps/admin/src/cms/auth/web-studio-refusal";
import { createPictureHandler } from "../../../apps/admin/src/cms/picture-endpoint";
import { createPublishEndpoints } from "../../../apps/admin/src/cms/publish-endpoints";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  GIVING_LIST_LINK_CASES,
  givingListHref,
} from "../acceptance/issue-2680/giving-list-link-cases";

type Ports = Parameters<typeof createPublishEndpoints>[0];

type Reply = { data: unknown; error: unknown };

const mocks = {
  links: vi.fn<(paths: string[]) => Record<string, string>>(),
  unchangedParent: vi.fn<() => boolean>(),
  redirects: vi.fn<() => Record<string, "repair" | "replacement">>(),
  returning: vi.fn<(paths: string[]) => Record<string, "page" | "repair">>(),
  audit: vi.fn<Ports["audit"]>(),
  open: vi.fn<Ports["open"]>(),
  readPublishDocuments: vi.fn<Ports["read"]>(),
  fulfilSitePublish: vi.fn<Ports["fulfil"]>(),
  actorFind: vi.fn<Ports["find"]>(),
  rpc: vi.fn<(command: string, args: unknown) => Promise<Reply>>(),
  from: vi.fn<(table: string, columns: string) => Promise<Reply>>(),
  livePages: vi.fn<() => { doc_id: string; path: string }[] | null>(),
  hosts: vi.fn<() => string[] | null>(),
  siteOf: vi.fn<(host: string) => string | null>(),
  givingFund: vi.fn<() => { fund_id: string | null }[] | null>(),
};

const DOWN = () =>
  Response.json({ message: "statement timeout" }, { status: 500 });

const {
  webStudioHeadsEndpoint,
  webStudioPageBranchEndpoint,
  webStudioPrepareBranchEndpoint,
  webStudioAddressesEndpoint,
  webStudioAddressTargetsEndpoint,
  webStudioRepairEndpoint,
  webStudioPagePublicationEndpoint,
  webStudioPublishEndpoint,
  webStudioPublishResultEndpoint,
  webStudioWithdrawEndpoint,
} = createPublishEndpoints({
  audit: mocks.audit,
  open: mocks.open,
  read: mocks.readPublishDocuments,
  fulfil: mocks.fulfilSitePublish,
  find: mocks.actorFind,
});

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const url = postgrestRequestUrl(input);
  const command = url.pathname.split("/").at(-1);

  if (!command || url.origin !== "https://example.supabase.co") {
    throw new Error("Unexpected publish endpoint");
  }

  if (init?.method === "POST" && url.pathname === `/rest/v1/rpc/${command}`) {
    const args: unknown = await new Response(init.body).json();

    if (command === "web_studio_publish_hosts") {
      z.object({ p_tenant_id: z.literal(TENANT) })
        .strict()
        .parse(args);

      const hosts = mocks.hosts();

      return hosts ? Response.json(hosts.map((host) => ({ host }))) : DOWN();
    }

    if (command === "web_studio_page_links") {
      const { p_paths: paths } = z
        .object({ p_paths: z.array(z.string()) })
        .parse(args);

      return Response.json({
        unchangedParent: mocks.unchangedParent(),
        links: mocks.links(paths),
        redirects: mocks.redirects(),
        returning: mocks.returning(paths),
      });
    }

    if (command === "web_studio_live_site_pages") {
      z.object({
        p_tenant_id: z.literal(TENANT),
        p_site_id: z.literal(SITE),
        p_locale: z.literal("en"),
      })
        .strict()
        .parse(args);

      const livePages = mocks.livePages();

      return livePages ? Response.json(livePages) : DOWN();
    }

    if (command === "admit_public_request_v2") {
      const { p_host: host } = z
        .strictObject({ p_host: z.string(), p_path: z.null() })
        .parse(args);

      const siteId = mocks.siteOf(host);

      if (siteId === "down") {
        return DOWN();
      }

      return Response.json(
        siteId === null
          ? []
          : [
              {
                tenant_id: TENANT,
                release_id: null,
                listed: null,
                site_id: siteId,
                generation: 1,
              },
            ],
      );
    }

    if (command === "web_studio_organization_giving_fund") {
      z.strictObject({ p_tenant_id: z.literal(TENANT) }).parse(args);
      const rows = mocks.givingFund();

      return rows ? Response.json(rows) : DOWN();
    }

    if (
      [
        "review_site_page_branch",
        "prepare_site_page_branch",
        "read_cms_picture_uses",
        "record_cms_picture_use",
        "request_site_publish",
        "read_site_publish_result",
        "withdraw_site_release",
        "withdraw_site_page_to",
        "repair_site_address",
        "web_studio_old_addresses",
        "web_studio_address_targets",
        "web_studio_address_source",
        "web_studio_site_live_host",
        "web_studio_release_fund_unavailable",
        "web_studio_release_standing",
      ].includes(command)
    ) {
      const { data, error } = await mocks.rpc(command, args);

      return error === null
        ? Response.json(data)
        : Response.json(error, { status: 400 });
    }
  }

  if (
    init?.method === "GET" &&
    url.pathname === `/rest/v1/${command}` &&
    [
      "media_uses",
      "site_release_heads",
      "site_releases",
      "publication_reach_defaults",
    ].includes(command) &&
    url.searchParams.get("tenant_id") === `eq.${TENANT}`
  ) {
    const columns = url.searchParams.get("select") ?? "";
    const { data, error } = await mocks.from(command, columns);

    if (error !== null) {
      return Response.json(error, { status: 400 });
    }

    if (Array.isArray(data)) {
      return Response.json(data);
    }

    return Response.json(data === null ? [] : [data]);
  }

  throw new Error("Unexpected publish request");
});

afterEach(() => {
  if (
    transport.mock.settledResults.some((result) => result.type !== "fulfilled")
  ) {
    throw new Error("Publish transport failed");
  }
});

const TENANT = randomUUID();
const SITE = randomUUID();
const USER = randomUUID();
const ASSIGNMENT = randomUUID();
const PAGE_DOC = randomUUID();
const PAGE_VER = randomUUID();
const PAGE_SAVED_AT = "2026-12-01T07:30:00.000Z";
const NAV_DOC = randomUUID();
const INTENT = randomUUID();
const PAGE_REL = randomUUID();
const NAV_REL = randomUUID();

function makeUser(staffRole: string | null = "development") {
  return {
    id: USER,
    collection: "principal-links",
    tenantId: TENANT,
    assignmentId: ASSIGNMENT,
    staffRole,
    isTenantAdmin: false,
  };
}

async function makeReq(
  url: string,
  method: "GET" | "POST",
  body?: unknown,
  user:
    | (ReturnType<typeof makeUser> & { siteId?: string | null })
    | null = makeUser(),
) {
  const headers = new Headers({ cookie: "sb-token=1" });
  const init: RequestInit = { method, headers };

  if (body !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(body);
  }

  const payload = new BasePayload();
  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  return await createPayloadRequest({
    payload,
    user,
    req: new Request(url, init),
  });
}

const OTHER_PAGE = randomUUID();
const LIVE_RELEASE = randomUUID();

const live = (served: boolean | "down", docId = OTHER_PAGE, path = "/") => {
  mocks.livePages.mockReturnValue([{ doc_id: docId, path }]);
  mocks.from.mockImplementation(async (_table, columns) => ({
    data:
      {
        "doc_id,status,path,release_id,withdrawal_cause": [
          {
            doc_id: docId,
            status: "live",
            path,
            release_id: LIVE_RELEASE,
            withdrawal_cause: null,
          },
        ],
        "id,reach,doc_version_id,doc_updated_at,published_at": [
          {
            id: LIVE_RELEASE,
            reach: "listed",
            doc_version_id: randomUUID(),
            doc_updated_at: "2026-12-01T06:00:00.000Z",
            published_at: "2026-12-01T06:00:00.000Z",
          },
        ],
      }[columns.replaceAll(/\s/g, "")] ?? null,
    error: null,
  }));
  mocks.rpc.mockImplementation(async (command) =>
    command === "web_studio_release_standing" && served !== "down"
      ? {
          data: [
            {
              release_id: LIVE_RELEASE,
              served,
              fund_unavailable: false,
              giving_list_empty: false,
              subject_giving_off: false,
            },
          ],
          error: null,
        }
      : { data: [], error: null },
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.audit.mockReset();
  mocks.rpc.mockReset();
  mocks.links.mockReturnValue({});
  mocks.unchangedParent.mockReturnValue(false);
  mocks.redirects.mockReturnValue({});
  mocks.returning.mockReturnValue({});
  mocks.from.mockReset();
  mocks.readPublishDocuments.mockReset();
  mocks.fulfilSitePublish.mockReset();
  mocks.open.mockResolvedValue({
    tenantId: TENANT,
    client: createFakeSupabaseClient(transport),
  });
  mocks.actorFind.mockResolvedValue([]);
  mocks.livePages.mockReturnValue([]);
  mocks.siteOf.mockImplementation((host) =>
    host === "hope.example" || host === "www.hope.example" ? SITE : null,
  );
  mocks.givingFund.mockReturnValue([{ fund_id: randomUUID() }]);
  mocks.hosts.mockReturnValue([
    "org-a.example",
    "hope.example",
    "donor.asymmetric.al",
  ]);
});

describe("AL-2680 Web Studio publish, withdraw and heads endpoints", () => {
  it.each([
    [
      webStudioPublishEndpoint,
      {
        siteId: SITE,
        page: {
          docId: PAGE_DOC,
          versionId: PAGE_VER,
          versionUpdatedAt: PAGE_SAVED_AT,
        },
        reach: "listed",
      },
    ],
    [webStudioPublishResultEndpoint, { siteId: SITE, requestKey: INTENT }],
    [
      webStudioWithdrawEndpoint,
      {
        siteId: SITE,
        docKind: "page",
        docId: PAGE_DOC,
        reason: "Event ended",
        expectedReleaseId: PAGE_REL,
      },
    ],
    [webStudioHeadsEndpoint, undefined],
    [webStudioPageBranchEndpoint, undefined],
  ] as const)(
    "keeps %s on the chosen website (case %#)",
    async (endpoint, body) => {
      const url = new URL(`https://admin.test/web-studio/api${endpoint.path}`);

      if (!body) {
        url.search = new URLSearchParams({
          siteId: SITE,
          docKind: "page",
          docId: PAGE_DOC,
        }).toString();
      }

      mocks.open.mockResolvedValue(null);

      for (const siteId of [randomUUID(), null]) {
        const user = { ...makeUser(), siteId };
        const req = await makeReq(url.href, body ? "POST" : "GET", body, user);
        const response = await endpoint.handler(req);
        expect(response.status).toBe(409);

        const refusal = z
          .object({ code: z.string().optional() })
          .parse(await response.json());

        expect(refusal.code).toBe(
          endpoint === webStudioPublishEndpoint ? "not_found" : undefined,
        );

        expect(response.headers.get("x-asym-web-studio-refusal")).toBe(
          "site_mismatch",
        );
      }

      expect(mocks.open).not.toHaveBeenCalled();
      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
      expect(mocks.actorFind).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["GET", webStudioAddressesEndpoint, { docId: PAGE_DOC }],
    ["GET", webStudioAddressTargetsEndpoint, { search: "wel" }],
    [
      "POST",
      webStudioRepairEndpoint,
      {
        path: "/old-page",
        targetReleaseId: null,
        revision: null,
        requestKey: INTENT,
      },
    ],
  ] as const)(
    "refuses %s of old addresses for another website before a read or write (case %#)",
    async (method, endpoint, fields) => {
      const input = { siteId: SITE, ...fields };
      const url = new URL(`https://admin.test/web-studio/api${endpoint.path}`);

      if (method === "GET") {
        url.search = new URLSearchParams(
          Object.entries(input).map(([key, value]) => [key, String(value)]),
        ).toString();
      }

      for (const siteId of [randomUUID(), null]) {
        const response = await endpoint.handler(
          await makeReq(
            url.href,
            method,
            method === "POST" ? input : undefined,
            { ...makeUser(), siteId },
          ),
        );

        expect(response.status).toBe(409);
        expect(response.headers.get("x-asym-web-studio-refusal")).toBe(
          "site_mismatch",
        );
      }

      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("refuses publish and withdraw when caller lacks web_studio.publish or session", async () => {
    const finance = makeUser("finance");

    const revoked = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
          page: { docId: PAGE_DOC, versionId: PAGE_VER },
          reach: "listed",
        },
        finance,
      ),
    );

    expect(revoked.status).toBe(403);
    await expect(revoked.json()).resolves.toMatchObject({ code: "revoked" });

    await expect(
      webStudioWithdrawEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/withdraw",
          "POST",
          {
            siteId: SITE,
            docKind: "page",
            docId: PAGE_DOC,
            reason: "Retract",
          },
          finance,
        ),
      ),
    ).rejects.toMatchObject({ name: "Forbidden" });

    mocks.open.mockResolvedValueOnce(null);
    await expect(
      webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            reach: "listed",
          },
        ),
      ),
    ).rejects.toMatchObject({ name: "Forbidden" });
    expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
  });

  it.each([
    { action: "confirm", source: "own", safety: "no", lastDay: null },
    { action: "withdraw", reason: "safety" },
  ])("hides a publisher’s $action action from an editor", async (answer) => {
    const req = await makeReq(
      "https://admin.test/web-studio/api/web-studio/media/answers",
      "POST",
      { siteId: SITE, assetId: randomUUID(), revision: 1, ...answer },
      makeUser("finance"),
    );

    const handler = createPictureHandler(mocks.open);
    const response = await handler(req);

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "This picture or website isn’t available.",
    });
    expect(mocks.open).toHaveBeenCalledWith(req);
    expect(transport).not.toHaveBeenCalled();
  });

  it("answers 503 instead of 404 when Core is unreachable during a picture check", async () => {
    const req = await makeReq(
      "https://admin.test/web-studio/api/web-studio/media/answers",
      "POST",
      { siteId: SITE, assetIds: [randomUUID()] },
    );

    const open = vi.fn<Ports["open"]>(async (request) => {
      markWebStudioUnavailable(request);

      return null;
    });

    const response = await createPictureHandler(open)(req);

    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({
      error: "We couldn’t check this picture. Try again.",
    });
    expect(open).toHaveBeenCalledWith(req);
    expect(transport).not.toHaveBeenCalled();
  });

  describe("the name of a website in the picture answers", () => {
    const SECOND = randomUUID();
    const PICTURE = randomUUID();

    const use = (siteId: string, website: string) => ({
      siteId,
      website,
      assetId: PICTURE,
      revision: 1,
      source: null,
      safety: null,
      lastDay: null,
      state: "needs_review",
      reason: "unanswered",
    });

    const ask = async (
      body: JsonBodyObject,
      websites: { id: string; label: string }[] | null,
    ) => {
      const req = await makeReq(
        "https://admin.test/web-studio/api/web-studio/media/answers",
        "POST",
        body,
      );

      vi.spyOn(req.payload, "find").mockImplementation(
        async ({ collection }) => {
          const docs =
            collection === "media"
              ? [{ id: PICTURE }]
              : [{ id: SITE }, { id: SECOND }];

          return {
            docs,
            hasNextPage: false,
            hasPrevPage: false,
            limit: 0,
            pagingCounter: 1,
            totalDocs: docs.length,
            totalPages: 1,
          };
        },
      );

      const handler = createPictureHandler(mocks.open, async () => websites);
      const response = await handler(req);

      const answer: unknown = await response.json();

      return { status: response.status, body: answer };
    };

    const LABELS = [
      { id: SITE, label: "www.hope.example" },
      { id: SECOND, label: "Site 2" },
    ];

    it("is the one from the top bar, in the same order", async () => {
      mocks.rpc.mockResolvedValue({
        data: [use(SECOND, "Main"), use(SITE, "Partners")],
        error: null,
      });

      await expect(
        ask({ siteId: null, assetIds: [PICTURE] }, LABELS),
      ).resolves.toEqual({
        status: 200,
        body: [use(SITE, "www.hope.example"), use(SECOND, "Site 2")],
      });
    });

    it("stays the same after an answer was saved", async () => {
      mocks.rpc.mockResolvedValue({ data: use(SECOND, "Main"), error: null });

      await expect(
        ask(
          {
            siteId: SECOND,
            assetId: PICTURE,
            revision: 1,
            action: "save",
            source: "own",
            safety: "no",
            lastDay: null,
          },
          LABELS,
        ),
      ).resolves.toEqual({ status: 200, body: use(SECOND, "Site 2") });
      expect(mocks.rpc).toHaveBeenCalledWith(
        "record_cms_picture_use",
        expect.objectContaining({ p_site_id: SECOND }),
      );
    });

    it.each([
      ["the list of websites can't be read", null],
      ["the list doesn't name this website", LABELS.slice(1)],
    ])("is the stored one while %s", async (_, websites) => {
      mocks.rpc.mockResolvedValue({ data: [use(SITE, "Main")], error: null });

      await expect(
        ask({ siteId: SITE, assetIds: [PICTURE] }, websites),
      ).resolves.toEqual({ status: 200, body: [use(SITE, "Main")] });
    });
  });

  it.each([
    "visible",
    "hidden",
    "unknown",
    "other site",
    "stale path",
    "new release",
    "no page",
    "no media",
  ])(
    "explains the picture blocking a branch review only to its editor (%s)",
    async (scenario) => {
      const assetId = randomUUID();
      const release = scenario === "new release" ? randomUUID() : LIVE_RELEASE;
      const oldPath = "/about/team";
      const generic = "Check the pictures on this page before moving it.";
      live(
        scenario === "unknown" ? "down" : scenario !== "hidden",
        OTHER_PAGE,
        oldPath,
      );

      if (scenario === "other site") {
        mocks.livePages.mockReturnValue([]);
      }

      const readTable = mocks.from.getMockImplementation();
      const readRpc = mocks.rpc.getMockImplementation();

      if (!readTable || !readRpc) {
        throw new Error("Missing live page fixture");
      }

      mocks.rpc.mockImplementation(async (command, args) => {
        if (command === "review_site_page_branch") {
          return {
            data: {
              count: 1,
              matches: 1,
              tooLarge: false,
              blockerCount: 1,
              rootBlocker: null,
              digest: "a".repeat(64),
              rows: [
                {
                  pageId: OTHER_PAGE,
                  title: "Team",
                  oldPath,
                  newPath: "/work/team",
                  blocker: generic,
                  pictureBlocked: true,
                },
              ],
            },
            error: null,
          };
        }

        if (command === "read_cms_picture_uses") {
          return {
            data: [
              {
                siteId: SITE,
                website: "Hope",
                assetId,
                revision: 2,
                source: null,
                safety: null,
                lastDay: null,
                state: "blocked",
                reason: "withdrawn",
              },
            ],
            error: null,
          };
        }

        return await readRpc(command, args);
      });

      mocks.from.mockImplementation(async (table, columns) => {
        if (table === "media_uses") {
          return {
            data: [{ release_id: release, asset_id: assetId }],
            error: null,
          };
        }

        if (columns.replaceAll(/\s/g, "") === "doc_id,release_id,path") {
          return {
            data: [
              {
                doc_id: OTHER_PAGE,
                release_id: release,
                path: scenario === "stale path" ? "/elsewhere" : oldPath,
              },
            ],
            error: null,
          };
        }

        return await readTable(table, columns);
      });

      mocks.actorFind.mockResolvedValueOnce([
        { id: PAGE_DOC, site: SITE, slug: "work", title: "Work" },
      ]);
      mocks.actorFind.mockImplementation(async (_req, { collection }) => {
        if (collection === "pages") {
          return scenario === "no page" ? [] : [{ id: OTHER_PAGE, site: SITE }];
        }

        return collection === "media" && scenario !== "no media"
          ? [{ id: assetId, alt: "Village well" }]
          : [];
      });

      const response = await webStudioPageBranchEndpoint.handler(
        await makeReq(
          `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}`,
          "GET",
        ),
      );

      expect(response.status).toBe(200);
      const payload: unknown = await response.json();
      expect(payload).toMatchObject({
        blockerCount: 1,
        rows: [
          {
            pageId: OTHER_PAGE,
            oldPath,
            blocker:
              scenario === "visible"
                ? "“Village well” can’t be used here. Permission was withdrawn. Choose another picture."
                : generic,
          },
        ],
      });
      expect(JSON.stringify(payload)).not.toContain(assetId);
      expect(JSON.stringify(payload)).not.toContain(LIVE_RELEASE);
      expect(JSON.stringify(payload)).not.toContain("pictureBlocked");

      const pictureReads = mocks.rpc.mock.calls.filter(
        ([command]) => command === "read_cms_picture_uses",
      );

      expect(pictureReads).toEqual(
        scenario === "visible" || scenario === "no media"
          ? [
              [
                "read_cms_picture_uses",
                {
                  p_tenant_id: TENANT,
                  p_site_id: SITE,
                  p_asset_ids: [assetId],
                },
              ],
            ]
          : [],
      );
    },
  );

  it.each([
    "current",
    "no media access",
    "visible child",
    "private child",
    "unverified child",
    "other site",
    "unreadable child",
    "unreadable child picture",
  ])(
    "only names a refused picture and page the publisher can see (%s)",
    async (scenario) => {
      const child =
        scenario === "current" || scenario === "no media access"
          ? undefined
          : OTHER_PAGE;

      if (child && scenario !== "other site") {
        live(
          scenario === "unverified child"
            ? "down"
            : scenario !== "private child",
          child,
          "/about/team",
        );
      }

      const asset = randomUUID();
      mocks.readPublishDocuments.mockResolvedValue({
        ok: true as const,
        pageVersion: {
          id: PAGE_VER,
          updatedAt: PAGE_SAVED_AT,
          parent: PAGE_DOC,
          version: {
            id: PAGE_DOC,
            tenant: TENANT,
            site: SITE,
            family: "standard",
            title: "About",
            slug: "about",
            layout: [],
          },
        },
        navigationDoc: null,
        sitePageSubjects: new Map(),
        sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
        readMediaAlt: async () => new Map<string, string>(),
      });

      mocks.rpc.mockResolvedValueOnce({
        data: { intent_id: INTENT, resolved_reach: "listed" },
        error: null,
      });
      mocks.actorFind.mockImplementation(async (_req, { collection }) => {
        if (collection === "pages" && scenario !== "unreadable child") {
          return [{ id: OTHER_PAGE, site: SITE }];
        }

        return collection === "media" &&
          scenario !== "no media access" &&
          scenario !== "unreadable child picture"
          ? [{ id: asset, alt: "Village well" }]
          : [];
      });
      mocks.fulfilSitePublish.mockRejectedValueOnce(
        new PictureRefusalError(asset, "consent", child),
      );

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            reach: "listed",
          },
        ),
      );

      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      await expect(response.json()).resolves.toEqual(
        scenario === "current" || scenario === "visible child"
          ? {
              code: "picture_not_allowed",
              error: `${child ? "Check the page at /about/team. " : ""}“Village well” can’t be used here. We can’t check consent yet. Choose another picture.`,
            }
          : { error: "A picture is unavailable. Choose another picture." },
      );
    },
  );

  it("does not start a publication without a durable attempt and discards an invalid build identifier", async () => {
    const previous = process.env.VERCEL_GIT_COMMIT_SHA;
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "unavailable");

    try {
      mocks.audit.mockRejectedValueOnce(new Error("Unavailable"));

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          { siteId: SITE, page: { docId: PAGE_DOC, versionId: PAGE_VER } },
        ),
      );

      expect(response.status).toBe(503);
      expect(mocks.audit.mock.calls[0]?.[1]).toMatchObject({
        phase: "started",
        build: null,
        intentId: null,
      });
      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    } finally {
      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", previous);
    }
  });

  it("refuses empty publish set or moved version before calling fulfilSitePublish", async () => {
    const empty = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
        },
      ),
    );

    expect(empty.status).toBe(400);

    const sampleRead = {
      ok: true as const,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "About",
          slug: "about",
          layout: [],
        },
      },
      navigationDoc: null,
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
      readMediaAlt: async () => new Map<string, string>(),
    };

    mocks.readPublishDocuments
      .mockResolvedValueOnce(sampleRead)
      .mockResolvedValueOnce({ ok: false, reason: "page_version_moved" });
    mocks.rpc.mockResolvedValueOnce({
      data: { intent_id: INTENT, resolved_reach: "listed" },
      error: null,
    });

    const moved = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
          page: { docId: PAGE_DOC, versionId: PAGE_VER },
          reach: "listed",
        },
      ),
    );

    expect(moved.status).toBe(409);
    await expect(moved.json()).resolves.toMatchObject({ code: "stale" });
    expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
  });

  it.each([
    ["page_not_found", 404, "not_found"],
    ["navigation_not_found", 404, "not_found"],
    ["navigation_moved", 409, "stale"],
  ] as const)(
    "names %s without exposing the requested IDs",
    async (reason, status, code) => {
      mocks.readPublishDocuments.mockResolvedValueOnce({ ok: false, reason });

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            navigation: { docId: NAV_DOC, updatedAt: PAGE_SAVED_AT },
          },
        ),
      );

      expect(response.status).toBe(status);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ code });
      expect(JSON.stringify(body)).not.toContain(PAGE_DOC);
      expect(JSON.stringify(body)).not.toContain(NAV_DOC);
    },
  );

  function readyPage() {
    const page = { docId: PAGE_DOC, versionId: PAGE_VER };
    mocks.readPublishDocuments.mockResolvedValueOnce({
      ok: true,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "About",
          slug: "about",
          layout: [],
        },
      },
      navigationDoc: null,
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
      readMediaAlt: async () => new Map<string, string>(),
    });

    return page;
  }

  async function publishReadyPage(page: ReturnType<typeof readyPage>) {
    return await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        { siteId: SITE, page, reach: "listed" },
      ),
    );
  }

  async function refusedCommands(error: {
    code: string;
    message: string;
    hint?: string;
  }) {
    const page = readyPage();
    const refusal = { data: null, error };
    mocks.rpc.mockResolvedValueOnce(refusal).mockResolvedValueOnce(refusal);

    const publish = await publishReadyPage(page);

    const withdraw = await webStudioWithdrawEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/withdraw",
        "POST",
        {
          siteId: SITE,
          docKind: "page",
          docId: PAGE_DOC,
          reason: "Event ended",
          expectedReleaseId: PAGE_REL,
        },
      ),
    );

    expect(mocks.rpc.mock.calls.map(([command]) => command)).toEqual([
      "request_site_publish",
      "withdraw_site_release",
    ]);

    return [publish, withdraw] as const;
  }

  it.each(["55P03", "40P01", "57014", "P0001", "08006"])(
    "replies to both commands with a definite result only when %s proves rollback",
    async (code) => {
      const [publish, withdraw] = await refusedCommands({
        code,
        message: "private database detail",
      });

      const rolledBack = code !== "08006";

      for (const [response, action] of [
        [publish, "published"],
        [withdraw, "withdrawn"],
      ] as const) {
        expect(response.status).toBe(503);

        const body = z
          .object({ code: z.string(), error: z.string() })
          .parse(await response.json());

        expect(body.code).toBe(rolledBack ? "busy" : "outcome_unknown");
        expect(body.error).toMatch(
          rolledBack ? `Nothing was ${action}.` : /^Could not complete request/,
        );
      }

      expect(mocks.audit.mock.calls.at(-1)?.[1].phase).toBe(
        rolledBack ? "refused" : "unknown",
      );
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    },
  );

  it.each(["initial", "verified"])(
    "answers busy when the %s address read fails",
    async (stage) => {
      const page = readyPage();

      if (stage === "verified") {
        readyPage();
        mocks.livePages.mockReturnValueOnce([]);
        mocks.rpc.mockResolvedValueOnce({
          data: { intent_id: INTENT, resolved_reach: "listed" },
          error: null,
        });
      }

      mocks.livePages.mockReturnValueOnce(null);

      const response = await publishReadyPage(page);
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        code: "busy",
        error:
          "Couldn't check the website's addresses and live pages. Try again.",
      });
      expect(mocks.rpc).toHaveBeenCalledTimes(stage === "initial" ? 0 : 1);
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    },
  );

  it.each(["SESSION_EXPIRED", "FRESH_PROOF_REQUIRED"] as const)(
    "preserves %s from an admitted publish or withdrawal",
    async (hint) => {
      const [publish, withdraw] = await refusedCommands({
        code: "42501",
        message: "Staff verification required.",
        hint,
      });

      for (const response of [publish, withdraw]) {
        expect(response.status).toBe(hint === "SESSION_EXPIRED" ? 401 : 403);
        await expect(response.json()).resolves.toMatchObject({ code: hint });
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.get("x-asym-fresh-proof")).toBe(
          hint === "FRESH_PROOF_REQUIRED" ? "required" : null,
        );
      }

      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    },
  );

  describe("a saved confirmation", () => {
    const requestKey = randomUUID();

    const choice = {
      siteId: SITE,
      requestKey,
      expected: { pageReleaseId: null, navigationReleaseId: null },
      page: {
        docId: PAGE_DOC,
        versionId: PAGE_VER,
        versionUpdatedAt: PAGE_SAVED_AT,
      },
      reach: "listed",
    };

    const replay = async (input: unknown = choice) =>
      await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          input,
        ),
      );

    const check = async () =>
      await webStudioPublishResultEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish-result",
          "POST",
          { siteId: SITE, requestKey },
        ),
      );

    const published = {
      status: "published",
      publishedAt: PAGE_SAVED_AT,
      pageState: "replaced",
      navigationState: null,
      pageReleaseId: PAGE_REL,
      navigationReleaseId: null,
      pageHeadRevision: 1,
      navigationHeadRevision: null,
    };

    const original = {
      tenantId: TENANT,
      siteId: SITE,
      intentId: INTENT,
      reach: "listed",
      path: "/home",
      alreadyFulfilled: true,
      pageReleaseId: PAGE_REL,
      navigationReleaseId: null,
      pageHeadRevision: 1,
      navigationHeadRevision: null,
    };

    const draft = (title: string) => ({
      ok: true as const,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title,
          slug: "about",
          layout: [],
        },
      },
      navigationDoc: null,
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
      readMediaAlt: async () => new Map<string, string>(),
    });

    async function failAudit(failedPhase: "intent" | "published") {
      const receipt = {
        ...original,
        path: "/about",
        code: "published" as const,
        reach: "listed" as const,
        alreadyFulfilled: false,
      };

      mocks.readPublishDocuments.mockResolvedValue(draft("About"));
      mocks.rpc.mockResolvedValueOnce({
        data: { intent_id: INTENT, resolved_reach: "listed" },
        error: null,
      });
      mocks.fulfilSitePublish.mockResolvedValueOnce(receipt);
      mocks.audit.mockImplementation(async (_req, event) => {
        if (event.phase === failedPhase) {
          throw new Error("Write failed");
        }
      });

      const answer = await replay({
        siteId: SITE,
        page: choice.page,
        reach: "listed",
      });

      const phases = mocks.audit.mock.calls.map(([, event]) => event.phase);

      return { answer, phases, receipt };
    }

    it("stops delivery when the intent audit write fails", async () => {
      const { answer, phases } = await failAudit("intent");
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
      expect(phases).toEqual(["started", "intent", "unknown"]);
      expect(answer.status).toBe(503);
      await expect(answer.json()).resolves.toMatchObject({
        code: "outcome_unknown",
      });
    });

    it("keeps the original receipt when the final audit write fails", async () => {
      const { answer, phases, receipt } = await failAudit("published");
      expect(mocks.fulfilSitePublish).toHaveBeenCalledOnce();
      expect(phases).toEqual(["started", "intent", "published"]);
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toEqual(receipt);
    });

    it("keeps result-read lock timeouts unconfirmed on both result lookup and publish retry", async () => {
      mocks.rpc.mockResolvedValue({
        data: null,
        error: {
          code: "55P03",
          message: "canceling statement due to lock timeout",
        },
      });

      for (const response of [await check(), await replay()]) {
        expect(response.status).toBe(503);
        await expect(response.json()).resolves.toEqual({
          code: "outcome_unknown",
          error: "We couldn't confirm the result. Please try again.",
        });
      }
    });

    it.each([
      ["initial", "read"],
      ["verified", "read"],
      ["initial", "serialization"],
      ["verified", "serialization"],
    ])(
      "returns a concurrent receipt before a refusal during %s draft %s",
      async (stage, failure) => {
        mocks.rpc.mockResolvedValueOnce({
          data: { status: "pending" },
          error: null,
        });

        if (stage === "verified") {
          mocks.readPublishDocuments.mockResolvedValueOnce(draft("About"));
          mocks.rpc.mockResolvedValueOnce({
            data: { intent_id: INTENT, resolved_reach: "listed" },
            error: null,
          });
        }

        mocks.readPublishDocuments.mockResolvedValueOnce(
          failure === "read"
            ? { ok: false, reason: "page_version_moved" }
            : draft(""),
        );
        mocks.rpc.mockResolvedValueOnce({
          data: { ...published, ...original },
          error: null,
        });
        const answer = await replay();
        expect(answer.status).toBe(200);
        await expect(answer.json()).resolves.toEqual({
          ...original,
          code: "replay",
        });
        expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
      },
    );

    it("resolves the original receipt before opening a draft, even after replacement", async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: { ...published, ...original },
        error: null,
      });
      const res = await replay();
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        ...original,
        code: "replay",
      });
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
        "read_site_publish_result",
        expect.objectContaining({
          p_request_key: requestKey,
          p_site_id: SITE,
          p_tenant_id: TENANT,
        }),
      );

      const args = z
        .object({ p_request_fingerprint: z.string() })
        .parse(mocks.rpc.mock.calls[0]?.[1]);

      expect(args.p_request_fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    });

    it.each([
      [{ code: "23505", hint: "request_key_used" }, 409, "request_key_used"],
      [
        { code: "40001", hint: "live_release_changed" },
        409,
        "live_release_changed",
      ],
      [{ code: "42501" }, 403, "revoked"],
      [{ code: "08006" }, 503, "outcome_unknown"],
      [{ code: "55P03" }, 503, "outcome_unknown"],
    ] as const)(
      "handles a refused lookup %j without opening another intent",
      async (refusal, status, code) => {
        mocks.rpc.mockResolvedValueOnce({ data: null, error: refusal });
        const res = await replay();
        expect(res.status).toBe(status);

        const answer = z
          .object({ code: z.string().optional() })
          .parse(await res.json());

        expect(answer.code).toBe(code);
        expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
      },
    );

    it("keeps the reason neutral when a receipt lookup is refused without a hint", async () => {
      mocks.rpc.mockResolvedValue({
        data: null,
        error: { code: "42501", message: "Cannot check this publication." },
      });

      for (const lookup of [check, replay]) {
        const response = await lookup();
        expect(response.status).toBe(403);

        await expect(response.json()).resolves.toEqual({
          code: "revoked",
          error: "This website or your access changed.",
        });
      }

      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
    });

    it("requires a new choice after expiry and rejects incomplete confirmations", async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: { status: "expired" },
        error: null,
      });
      const expired = await replay();
      expect(expired.status).toBe(409);
      await expect(expired.json()).resolves.toMatchObject({
        code: "intent_expired",
      });

      for (const input of [
        { ...choice, expected: undefined },
        { ...choice, requestKey: undefined },
        { ...choice, expected: { pageReleaseId: null } },
        { ...choice, page: { docId: PAGE_DOC, versionId: PAGE_VER } },
      ]) {
        await expect(replay(input)).resolves.toHaveProperty("status", 400);
      }

      expect(mocks.rpc).toHaveBeenCalledOnce();
      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
    });

    it("reports current position without releasing private data, and leaves unresolved work unconfirmed", async () => {
      mocks.rpc.mockResolvedValueOnce({
        data: { ...published, body: "Hidden title", requestedBy: USER },
        error: null,
      });
      const res = await check();
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      await expect(res.json()).resolves.toEqual(published);

      for (const data of [
        { status: "pending" },
        { status: "published" },
        null,
      ]) {
        mocks.rpc.mockResolvedValueOnce({ data, error: null });
        await expect(check()).resolves.toHaveProperty("status", 503);
      }

      expect(mocks.readPublishDocuments).not.toHaveBeenCalled();
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    });
  });

  it.each(["missionary-giving", "project"])(
    "keeps the designated giving button on the %s starter when /give moved",
    async (key) => {
      const starter = PAGE_STARTERS.find((page) => page.key === key);

      if (!starter) {
        throw new Error("Missing starter");
      }

      const missionary = starter.family === "missionary";
      const subject = randomUUID();

      mocks.readPublishDocuments.mockResolvedValue({
        ok: true,
        pageVersion: {
          id: PAGE_VER,
          updatedAt: PAGE_SAVED_AT,
          parent: PAGE_DOC,
          version: {
            id: PAGE_DOC,
            tenant: TENANT,
            site: SITE,
            family: starter.family,
            title: "Give",
            slug: "our-work",
            layout: starter.layout(),
            [missionary ? "missionaryId" : "fundId"]: subject,
          },
        },
        navigationDoc: null,
        sitePageSubjects: new Map(),
        sitePagePaths: new Map(),
        readMediaAlt: async () => new Map<string, string>(),
      });
      mocks.rpc.mockResolvedValueOnce({
        data: { intent_id: INTENT, resolved_reach: "listed" },
        error: null,
      });
      mocks.fulfilSitePublish.mockResolvedValueOnce({
        tenantId: TENANT,
        intentId: INTENT,
        siteId: SITE,
        pageReleaseId: PAGE_REL,
        navigationReleaseId: null,
        pageHeadRevision: 1,
        navigationHeadRevision: null,
        reach: "listed",
        path: "/our-work",
        code: "published",
        alreadyFulfilled: false,
      });
      mocks.links.mockReturnValue({ "/give": "/support" });

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            reach: "listed",
          },
        ),
      );

      expect(response.status).toBe(200);
      const href = `/checkout?${missionary ? "missionary_id" : "fund_id"}=${subject}`;
      expect(mocks.fulfilSitePublish.mock.calls[0]).toHaveProperty(
        "0.pageBody.blocks",
        expect.arrayContaining([
          expect.objectContaining({ primaryCtaHref: href }),
          expect.objectContaining({ buttonHref: href }),
        ]),
      );
    },
  );

  it("replaces padded old addresses in both page buttons and navigation links while preserving query and fragment", async () => {
    const navUpdatedAt = "2026-12-01T07:30:00.000Z";
    mocks.hosts.mockReturnValue(["hope.example"]);
    mocks.siteOf.mockReturnValue(SITE);
    mocks.links.mockReturnValue({ "/old": "/new" });

    mocks.readPublishDocuments.mockResolvedValue({
      ok: true,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "About",
          slug: "about",
          layout: [
            {
              blockType: "call-to-action",
              headline: "Read more",
              buttonLabel: "Open",
              buttonHref: " /old?open=yes#map ",
            },
          ],
        },
      },
      navigationDoc: {
        id: NAV_DOC,
        tenant: TENANT,
        site: SITE,
        label: "Main",
        updatedAt: navUpdatedAt,
        items: [
          {
            label: "Guide",
            href: " https://hope.example/old?open=yes#map ",
            openInNewTab: false,
          },
        ],
      },
      sitePageSubjects: new Map(),
      sitePagePaths: new Map(),
      readMediaAlt: async () => new Map<string, string>(),
    });
    mocks.rpc.mockResolvedValueOnce({
      data: { intent_id: INTENT, resolved_reach: "listed" },
      error: null,
    });
    mocks.fulfilSitePublish.mockResolvedValueOnce({
      code: "published",
      tenantId: TENANT,
      intentId: INTENT,
      siteId: SITE,
      pageReleaseId: PAGE_REL,
      navigationReleaseId: NAV_REL,
      pageHeadRevision: 1,
      navigationHeadRevision: 1,
      reach: "listed",
      path: "/about",
      alreadyFulfilled: false,
    });

    const response = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
          page: { docId: PAGE_DOC, versionId: PAGE_VER },
          navigation: { docId: NAV_DOC, updatedAt: navUpdatedAt },
          reach: "listed",
        },
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.fulfilSitePublish.mock.calls[0]?.[0]).toMatchObject({
      pageBody: {
        blocks: [
          expect.objectContaining({
            buttonHref: "/new?open=yes#map",
          }),
        ],
      },
      navigationBody: {
        items: [
          expect.objectContaining({
            href: "https://hope.example/new?open=yes#map",
          }),
        ],
      },
    });
  });

  it.each<{
    address: string;
    links: Record<string, string>;
    redirects: Record<string, "repair" | "replacement">;
    returning: Record<string, "page" | "repair">;
    published: string[];
  }>([
    {
      address: "another page",
      links: { "/camp": "/guide", "/cmap": "/guide" },
      redirects: { "/camp": "replacement", "/cmap": "repair" },
      returning: {},
      published: ["/camp", "/cmap", "/new"],
    },
    {
      address: "the returning page itself",
      links: {},
      redirects: {},
      returning: { "/camp": "page", "/cmap": "repair" },
      published: ["/about", "/cmap", "/new"],
    },
  ])(
    "keeps a link as it was typed, on the page and in the menu, when it names a repaired address of $address",
    async ({ links, redirects, returning, published }) => {
      mocks.hosts.mockReturnValue(["hope.example"]);
      mocks.siteOf.mockReturnValue(SITE);
      mocks.links.mockReturnValue({ "/old": "/new", ...links });
      mocks.redirects.mockReturnValue(redirects);
      mocks.returning.mockReturnValue(returning);

      const navUpdatedAt = "2026-12-01T07:30:00.000Z";

      mocks.readPublishDocuments.mockResolvedValue({
        ok: true,
        pageVersion: {
          id: PAGE_VER,
          updatedAt: PAGE_SAVED_AT,
          parent: PAGE_DOC,
          version: {
            id: PAGE_DOC,
            tenant: TENANT,
            site: SITE,
            family: "standard",
            title: "About",
            slug: "about",
            layout: ["/camp", "/cmap", "/old"].map((buttonHref) => ({
              blockType: "call-to-action",
              headline: "Read more",
              buttonLabel: "Open",
              buttonHref,
            })),
          },
        },
        navigationDoc: {
          id: NAV_DOC,
          tenant: TENANT,
          site: SITE,
          label: "Main",
          updatedAt: navUpdatedAt,
          items: ["/camp", "/cmap", "/old"].map((path) => ({
            label: path,
            href: `https://hope.example${path}?from=${path.slice(1)}`,
            openInNewTab: false,
          })),
        },
        sitePageSubjects: new Map(),
        sitePagePaths: new Map(),
        readMediaAlt: async () => new Map<string, string>(),
      });
      mocks.rpc.mockResolvedValueOnce({
        data: { intent_id: INTENT, resolved_reach: "listed" },
        error: null,
      });
      mocks.fulfilSitePublish.mockResolvedValueOnce({
        tenantId: TENANT,
        intentId: INTENT,
        siteId: SITE,
        pageReleaseId: PAGE_REL,
        navigationReleaseId: NAV_REL,
        pageHeadRevision: 1,
        navigationHeadRevision: 1,
        reach: "listed",
        path: "/about",
        alreadyFulfilled: false,
        code: "published",
      });

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            navigation: { docId: NAV_DOC, updatedAt: navUpdatedAt },
            reach: "listed",
          },
        ),
      );

      expect(response.status).toBe(200);
      expect(mocks.fulfilSitePublish.mock.calls[0]?.[0]).toMatchObject({
        pageBody: { blocks: published.map((buttonHref) => ({ buttonHref })) },
        navigationBody: {
          items: published.map((path, i) => ({
            href: `https://hope.example${path}?from=${["camp", "cmap", "old"][i]}`,
          })),
        },
      });
    },
  );

  it("looks up distinct old spellings in batches and keeps all matches", async () => {
    const paths = Array.from({ length: 502 }, (_, i) => `/old-${i}`);
    mocks.returning.mockImplementation(([path = ""]) => ({ [path]: "page" }));
    mocks.links.mockImplementation((list) =>
      Object.fromEntries(list.slice(1).map((path) => [path, `/new${path}`])),
    );

    const result = await readSitePageLinks(
      createFakeSupabaseClient(transport),
      { tenantId: TENANT, siteId: SITE, paths: [...paths, "/old-1"] },
    );

    expect(mocks.links.mock.calls.map(([list]) => list.length)).toEqual([
      500, 2,
    ]);
    expect(result.links).toMatchObject({
      "/old-1": "/new/old-1",
      "/old-501": "/new/old-501",
    });
    expect([...result.returning]).toEqual([
      ["/old-0", "page"],
      ["/old-500", "page"],
    ]);
  });

  it("names the parent to publish first when reviewing a branch", async () => {
    const parent = randomUUID();
    mocks.actorFind
      .mockResolvedValueOnce([
        { id: PAGE_DOC, slug: "team", family: "standard", parentPage: parent },
      ])
      .mockResolvedValueOnce([{ id: parent, title: "East" }]);

    const reply = await webStudioPageBranchEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}`,
        "GET",
      ),
    );

    expect(reply.status).toBe(400);
    await expect(reply.json()).resolves.toEqual({
      error: "Publish “East” first.",
    });
  });

  it.each([
    ["&resume=1", null],
    ["", ""],
  ] as const)(
    "requests the saved list position only for a resumed branch review (%s)",
    async (query, search) => {
      mocks.actorFind.mockResolvedValue([
        { id: PAGE_DOC, slug: "about", family: "standard" },
      ]);

      const position = {
        prepared: 250,
        search: "story",
        offset: 100,
        changed: false,
      };

      mocks.rpc.mockResolvedValueOnce({
        data: {
          ...position,
          count: 251,
          blockerCount: 0,
          matches: 110,
          rootBlocker: null,
          tooLarge: false,
          rows: [],
          digest: "a".repeat(64),
        },
        error: null,
      });

      const reply = await webStudioPageBranchEndpoint.handler(
        await makeReq(
          `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}${query}`,
          "GET",
        ),
      );

      expect(reply.status).toBe(200);
      expect(mocks.rpc).toHaveBeenCalledWith("review_site_page_branch", {
        p_tenant_id: TENANT,
        p_site_id: SITE,
        p_page_doc_id: PAGE_DOC,
        p_path: "/about",
        p_search: search,
        p_offset: 0,
      });

      await expect(reply.json()).resolves.toMatchObject(position);
    },
  );

  const branchPage = (pageId: string, oldPath: string) => ({
    pageId,
    title: "A letter",
    oldPath,
    newPath: `/work${oldPath}`,
    blocker: null,
  });

  const lastUnprepared = {
    count: 1001,
    matches: 1001,
    blockerCount: 0,
    tooLarge: true,
    rows: [branchPage(PAGE_DOC, "/about/page-907")],
  };

  const prepared = {
    count: 1500,
    matches: 1400,
    blockerCount: 3,
    tooLarge: false,
    rows: [
      branchPage(SITE, "/about/page-1"),
      branchPage(TENANT, "/about/page-2"),
    ],
  };

  it.each([
    ["", lastUnprepared],
    ["&prepares=1", prepared],
  ] as const)(
    "gives a tab that can't prepare a large move its own limit, list and counts (%s)",
    async (query, pages) => {
      mocks.actorFind.mockResolvedValue([
        { id: PAGE_DOC, slug: "about", family: "standard" },
      ]);

      mocks.rpc.mockResolvedValueOnce({
        data: {
          ...lastUnprepared,
          withPreparation: prepared,
          prepared: 0,
          rootBlocker: null,
          digest: "a".repeat(64),
        },
        error: null,
      });

      const reply = await webStudioPageBranchEndpoint.handler(
        await makeReq(
          `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}${query}`,
          "GET",
        ),
      );

      expect(reply.status).toBe(200);
      const answer: unknown = await reply.json();
      expect(answer).toMatchObject(pages);
      expect(answer).not.toHaveProperty("withPreparation");
    },
  );

  it("advances one private batch for the signed-in publisher without opening a confirmation", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: { prepared: 500 }, error: null });

    const input = {
      siteId: SITE,
      docId: PAGE_DOC,
      path: "/work",
      digest: "a".repeat(64),
      prepared: 250,
      search: "stories",
      offset: 100,
    };

    const reply = await webStudioPrepareBranchEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/prepare-branch",
        "POST",
        input,
      ),
    );

    expect(reply.status).toBe(200);
    await expect(reply.json()).resolves.toEqual({ prepared: 500 });
    expect(mocks.rpc).toHaveBeenCalledWith("prepare_site_page_branch", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_page_doc_id: PAGE_DOC,
      p_path: input.path,
      p_digest: input.digest,
      p_prepared: 250,
      p_search: input.search,
      p_offset: 100,
    });
    expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
  });

  it("rejects a branch offset past the 2,001 rows available for review", async () => {
    const query = `siteId=${SITE}&docId=${PAGE_DOC}`;

    const response = await webStudioPageBranchEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/page-branch?${query}&offset=2002`,
        "GET",
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.actorFind).not.toHaveBeenCalled();
  });

  it("asks for another try when the branch cannot be read", async () => {
    mocks.actorFind.mockResolvedValue([
      { id: PAGE_DOC, slug: "about", family: "standard" },
    ]);
    mocks.livePages.mockReturnValue(null);

    const reply = await webStudioPageBranchEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}`,
        "GET",
      ),
    );

    expect(reply.status).toBe(503);
    await expect(reply.json()).resolves.toEqual({
      error: "Could not check the addresses. Try again.",
    });
  });

  it("shows the blocker before moving pages below a new article", async () => {
    mocks.actorFind.mockResolvedValue([
      { id: PAGE_DOC, slug: "about", family: "article" },
    ]);
    mocks.rpc.mockResolvedValueOnce({
      data: {
        count: 1,
        blockerCount: 0,
        matches: 1,
        rootBlocker: null,
        tooLarge: false,
        rows: [],
        digest: "a".repeat(64),
      },
      error: null,
    });

    const reply = await webStudioPageBranchEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/page-branch?siteId=${SITE}&docId=${PAGE_DOC}`,
        "GET",
      ),
    );

    await expect(reply.json()).resolves.toMatchObject({
      rootBlocker: "Move the pages below this page first.",
    });
  });

  it.each(["initial", "verified"])(
    "keeps the last release when the %s picture read fails",
    async (stage) => {
      const picture = randomUUID();
      const readMediaAlt = vi.fn();

      if (stage === "verified") {
        readMediaAlt.mockResolvedValueOnce(new Map([[picture, "Well"]]));
      }

      readMediaAlt.mockRejectedValueOnce(new Error("private database detail"));
      mocks.readPublishDocuments.mockResolvedValue({
        ok: true,
        pageVersion: {
          id: PAGE_VER,
          parent: PAGE_DOC,
          updatedAt: PAGE_SAVED_AT,
          version: {
            id: PAGE_DOC,
            site: SITE,
            tenant: TENANT,
            title: "Home",
            slug: "home",
            layout: [{ blockType: "media-feature", media: picture }],
          },
        },
        navigationDoc: null,
        sitePagePaths: new Map([[PAGE_DOC, "/"]]),
        sitePageSubjects: new Map(),
        readMediaAlt,
      });
      mocks.rpc.mockResolvedValueOnce({
        data: { intent_id: INTENT, resolved_reach: "listed" },
        error: null,
      });

      const response = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            reach: "listed",
          },
        ),
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({
        code: "busy",
        error: "We couldn’t check the pictures. Try publishing again.",
      });
      expect(mocks.rpc).toHaveBeenCalledTimes(stage === "initial" ? 0 : 1);
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    },
  );

  it("publishes an atomic page + navigation set through request_site_publish then fulfilSitePublish", async () => {
    const navUpdatedAt = "2026-12-01T07:30:00.000Z";
    const todayPageId = randomUUID();
    const picture = randomUUID();

    const readMediaAlt = vi
      .fn()
      .mockResolvedValueOnce(new Map([[picture, "Old description"]]))
      .mockResolvedValueOnce(new Map([[picture, "Water pump"]]));

    mocks.links.mockReturnValue({ "/previous": "/today" });
    mocks.livePages.mockReturnValue([{ doc_id: todayPageId, path: "/today" }]);

    const readyRead = {
      ok: true as const,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "Home",
          slug: "home",
          layout: [
            {
              blockType: "gallery",
              images: [{ media: picture }, { media: picture }],
            },
          ],
        },
      },
      navigationDoc: {
        id: NAV_DOC,
        tenant: TENANT,
        site: SITE,
        label: "Primary",
        updatedAt: navUpdatedAt,
        items: [
          { label: "Home", page: PAGE_DOC, openInNewTab: false },
          {
            kind: "group",
            label: "Work",
            links: [
              {
                label: "Today",
                href: "https://hope.example/previous?news#work",
              },
              { label: "Other", href: "https://org-a.example/today" },
            ],
          },
        ],
      },
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/"]]),
      readMediaAlt,
    };

    mocks.readPublishDocuments.mockResolvedValue(readyRead);
    mocks.rpc.mockResolvedValueOnce({
      data: { intent_id: INTENT, resolved_reach: "listed" },
      error: null,
    });
    mocks.fulfilSitePublish.mockResolvedValueOnce({
      tenantId: TENANT,
      intentId: INTENT,
      siteId: SITE,
      pageReleaseId: PAGE_REL,
      navigationReleaseId: NAV_REL,
      pageHeadRevision: 1,
      navigationHeadRevision: 1,
      reach: "listed",
      path: "/",
      code: "published",
      alreadyFulfilled: false,
    });

    const res = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
          page: { docId: PAGE_DOC, versionId: PAGE_VER },
          navigation: { docId: NAV_DOC, updatedAt: navUpdatedAt },
          reach: "listed",
        },
      ),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(readMediaAlt.mock.calls).toEqual([[[picture]], [[picture]]]);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "request_site_publish",
      expect.objectContaining({
        p_tenant_id: TENANT,
        p_site_id: SITE,
        p_page_doc_id: PAGE_DOC,
        p_page_version_id: PAGE_VER,
        p_page_version_updated_at: PAGE_SAVED_AT,
        p_page_slug: "home",
        p_navigation_doc_id: NAV_DOC,
        p_navigation_updated_at: navUpdatedAt,
        p_reach: "listed",
      }),
    );
    expect(mocks.fulfilSitePublish.mock.calls[0]?.[0].pageBody).toMatchObject({
      blocks: [
        {
          blockType: "gallery",
          images: [
            { mediaId: picture, mediaAlt: "Water pump" },
            { mediaId: picture, mediaAlt: "Water pump" },
          ],
        },
      ],
    });

    expect(mocks.fulfilSitePublish).toHaveBeenCalledWith(
      expect.objectContaining({
        intentId: INTENT,
        pageDocId: PAGE_DOC,
        pageVersionId: PAGE_VER,
        pageVersionUpdatedAt: PAGE_SAVED_AT,
        navigationDocId: NAV_DOC,
        pageMediaAssetIds: [picture],
        navigationBody: {
          schemaVersion: 2,
          purpose: "primary",
          label: "Primary",
          items: [
            { label: "Home", pageId: PAGE_DOC, href: "/", openInNewTab: false },
            {
              label: "Work",
              items: [
                {
                  label: "Today",
                  pageId: todayPageId,
                  href: "https://hope.example/today?news#work",
                  openInNewTab: false,
                },
                {
                  label: "Other",
                  href: "https://org-a.example/today",
                  openInNewTab: false,
                },
              ],
            },
          ],
        },
        navigationUpdatedAt: navUpdatedAt,
      }),
    );
    await expect(res.json()).resolves.toMatchObject({
      code: "published",
      alreadyFulfilled: false,
      intentId: INTENT,
      pageReleaseId: PAGE_REL,
      navigationReleaseId: NAV_REL,
      path: "/",
      reach: "listed",
    });
  });

  it("keeps history and search private and accepts only a reviewed exact path", async () => {
    const base = "https://admin.test/web-studio/api/web-studio";
    const query = `siteId=${SITE}&docId=${PAGE_DOC}`;
    const key = randomUUID();

    mocks.rpc.mockResolvedValueOnce({
      data: { rows: [], hidden: 1, more: false },
      error: null,
    });

    const history = await webStudioAddressesEndpoint.handler(
      await makeReq(`${base}/old-addresses?${query}`, "GET"),
    );

    expect(history.status).toBe(200);
    expect(history.headers.get("cache-control")).toBe("private, no-store");
    await expect(history.json()).resolves.toEqual({
      rows: [],
      hidden: 1,
      more: false,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: { pages: [], more: false },
      error: null,
    });

    const search = await webStudioAddressTargetsEndpoint.handler(
      await makeReq(`${base}/address-targets?${query}&search=wel`, "GET"),
    );

    expect(search.status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith("web_studio_address_targets", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_page_doc_id: PAGE_DOC,
      p_search: "wel",
      p_offset: 0,
    });

    const submit = async (path: string) =>
      await webStudioRepairEndpoint.handler(
        await makeReq(`${base}/repair-address`, "POST", {
          siteId: SITE,
          path,
          targetReleaseId: PAGE_REL,
          revision: null,
          requestKey: key,
        }),
      );

    for (const path of [
      "/",
      "/index/old",
      "//host",
      "/old?ref",
      "/old#link",
      "/workers/page",
      "/admin",
      "/give/team",
      "/a/",
      "/A",
      "/a%20b",
      "/a.b",
    ]) {
      expect((await submit(path)).status).toBe(400);
    }

    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    mocks.rpc.mockResolvedValueOnce({
      data: { revision: key, current: false },
      error: null,
    });
    const repaired = await submit("/old/page");
    expect(repaired.status).toBe(200);
    await expect(repaired.json()).resolves.toEqual({
      revision: key,
      current: false,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith("repair_site_address", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_path: "/old/page",
      p_target_release_id: PAGE_REL,
      p_revision: null,
      p_request_key: key,
    });
  });

  it.each([
    [
      "40001",
      "destination_changed",
      "The destination changed or is unavailable. Choose a listed page again.",
    ],
    [
      "23505",
      "address_reserved",
      "“/camp” leads to “Summer guide”. Open that page and choose Change under Old web addresses.",
    ],
    [
      "23505",
      "address_reserved",
      "This address is reserved. Choose another web address.",
    ],
  ])(
    "keeps the repair action for %s %s without suggesting withdrawal (%s)",
    async (code, hint, message) => {
      mocks.rpc.mockResolvedValueOnce({
        data: null,
        error: { code, hint, message },
      });

      const response = await webStudioRepairEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/repair-address",
          "POST",
          {
            siteId: SITE,
            path: "/camp",
            targetReleaseId: PAGE_REL,
            revision: null,
            requestKey: randomUUID(),
          },
        ),
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({ error: message });
    },
  );

  it("rejects a replacement on a publication receipt", async () => {
    const response = await webStudioPublishResultEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish-result",
        "POST",
        {
          siteId: SITE,
          requestKey: PAGE_REL,
          replacementReleaseId: randomUUID(),
        },
      ),
    );

    expect(response.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [
      "destination_changed",
      "The destination changed or is unavailable. Choose another listed page or withdraw without a replacement.",
    ],
    [
      "live_release_changed",
      "The published version changed. Review it before continuing.",
    ],
  ])(
    "preserves the withdrawal conflict %s for the editor",
    async (hint, message) => {
      mocks.rpc.mockResolvedValueOnce({
        data: null,
        error: { code: "40001", hint, message: "This page changed." },
      });

      const response = await webStudioWithdrawEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/withdraw",
          "POST",
          {
            siteId: SITE,
            docKind: "page",
            docId: PAGE_DOC,
            reason: "Retired",
            expectedReleaseId: PAGE_REL,
            replacementReleaseId: randomUUID(),
          },
        ),
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: hint,
        error: message,
      });
    },
  );

  it("withdraws to the exact replacement and checks that same choice after a lost reply", async () => {
    const replacementReleaseId = randomUUID();
    mocks.rpc.mockResolvedValueOnce({
      data: {
        head_id: randomUUID(),
        withdrawn_release_id: PAGE_REL,
        head_revision: 2,
        status: "withdrawn",
      },
      error: null,
    });

    const response = await webStudioWithdrawEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/withdraw",
        "POST",
        {
          siteId: SITE,
          docKind: "page",
          docId: PAGE_DOC,
          reason: "Retired",
          expectedReleaseId: PAGE_REL,
          replacementReleaseId,
        },
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("withdraw_site_page_to", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_doc_id: PAGE_DOC,
      p_reason: "Retired",
      p_expected_release_id: PAGE_REL,
      p_target_release_id: replacementReleaseId,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: {
        status: "withdrawn",
        withdrawnReleaseId: PAGE_REL,
        replaced: false,
      },
      error: null,
    });

    const check = await webStudioPublishResultEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish-result",
        "POST",
        {
          siteId: SITE,
          requestKey: PAGE_REL,
          withdrawal: true,
          replacementReleaseId,
        },
      ),
    );

    expect(check.status).toBe(200);
    expect(mocks.rpc).toHaveBeenLastCalledWith(
      "read_site_publish_result",
      expect.objectContaining({ p_request_fingerprint: replacementReleaseId }),
    );
  });

  it.each(["first", "second"])(
    "publishes neither the page nor its menu when the %s read finds too many sections",
    async (stage) => {
      const navUpdatedAt = "2026-12-01T07:30:00.000Z";

      const documents = (sections: number) => ({
        ok: true as const,
        pageVersion: {
          id: PAGE_VER,
          updatedAt: PAGE_SAVED_AT,
          parent: PAGE_DOC,
          version: {
            id: PAGE_DOC,
            tenant: TENANT,
            site: SITE,
            family: "standard",
            title: "Home",
            slug: "home",
            layout: Array.from({ length: sections }, (_, index) => ({
              blockType: "testimonial",
              quote: `Thank you ${index + 1}`,
              attribution: "Ruth",
            })),
          },
        },
        navigationDoc: {
          id: NAV_DOC,
          tenant: TENANT,
          site: SITE,
          label: "Primary",
          updatedAt: navUpdatedAt,
          items: [{ label: "Home", page: PAGE_DOC, openInNewTab: false }],
        },
        sitePageSubjects: new Map(),
        sitePagePaths: new Map([[PAGE_DOC, "/"]]),
        readMediaAlt: async () => new Map<string, string>(),
      });

      if (stage === "second") {
        mocks.readPublishDocuments.mockResolvedValueOnce(documents(1));
        mocks.rpc.mockResolvedValueOnce({
          data: { intent_id: INTENT, resolved_reach: "listed" },
          error: null,
        });
      }

      mocks.readPublishDocuments.mockResolvedValueOnce(
        documents(budgetLimit("page.sections") + 1),
      );

      const answer = await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            page: { docId: PAGE_DOC, versionId: PAGE_VER },
            navigation: { docId: NAV_DOC, updatedAt: navUpdatedAt },
            reach: "listed",
          },
        ),
      );

      expect(answer.status).toBe(400);
      await expect(answer.json()).resolves.toEqual({
        error:
          "This page is too long to publish. Split it into two pages. It has 51 sections, and a page can have up to 50.",
      });
      expect(
        mocks.rpc.mock.calls.filter(
          ([name]) => name === "request_site_publish",
        ),
      ).toHaveLength(stage === "first" ? 0 : 1);
      expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
    },
  );

  it("says to wait when the organization already has the most open confirmations", async () => {
    const message =
      "Your organization is publishing a lot of changes right now. Wait a few minutes and publish again.";

    mocks.readPublishDocuments.mockResolvedValueOnce({
      ok: true,
      pageVersion: {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "About",
          slug: "about",
          layout: [],
        },
      },
      navigationDoc: null,
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
      readMediaAlt: async () => new Map<string, string>(),
    });
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55006", message, hint: "too_many_open_confirmations" },
    });

    const answer = await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        { siteId: SITE, page: { docId: PAGE_DOC, versionId: PAGE_VER } },
      ),
    );

    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toEqual({
      code: "busy",
      error: message,
    });
    expect(mocks.fulfilSitePublish).not.toHaveBeenCalled();
  });

  it("withdraw rejects invisible reason and calls withdraw_site_release on caller session", async () => {
    const bad = await webStudioWithdrawEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/withdraw",
        "POST",
        {
          siteId: SITE,
          docKind: "page",
          docId: PAGE_DOC,
          reason: "   \u200B  ",
        },
      ),
    );

    expect(bad.status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.rpc.mockResolvedValueOnce({
      data: {
        head_id: randomUUID(),
        withdrawn_release_id: PAGE_REL,
        head_revision: 2,
        status: "withdrawn",
      },
      error: null,
    });

    const ok = await webStudioWithdrawEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/withdraw",
        "POST",
        {
          siteId: SITE,
          docKind: "page",
          docId: PAGE_DOC,
          reason: "Event ended",
          expectedReleaseId: PAGE_REL,
        },
      ),
    );

    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.rpc).toHaveBeenCalledWith("withdraw_site_release", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_doc_kind: "page",
      p_doc_id: PAGE_DOC,
      p_locale: "en",
      p_reason: "Event ended",
      p_expected_release_id: PAGE_REL,
    });
  });

  it.each(["page", "navigation"])(
    "takes a %s offline with a reason of up to 500 characters while the limit for reasons is broken",
    async (docKind) => {
      const { createPublishEndpoints: create } = await loadWithLimits(
        [["publish.reasonCharacters", 0]],
        () => import("../../../apps/admin/src/cms/publish-endpoints"),
      );

      const { webStudioWithdrawEndpoint: withdraw } = create({
        audit: mocks.audit,
        open: mocks.open,
        read: mocks.readPublishDocuments,
        fulfil: mocks.fulfilSitePublish,
        find: mocks.actorFind,
      });

      const send = async (reason: string) =>
        await withdraw.handler(
          await makeReq(
            "https://admin.test/web-studio/api/web-studio/withdraw",
            "POST",
            {
              siteId: SITE,
              docKind,
              docId: PAGE_DOC,
              reason,
              expectedReleaseId: PAGE_REL,
            },
          ),
        );

      await expect(send("r".repeat(501))).resolves.toHaveProperty(
        "status",
        400,
      );
      expect(mocks.rpc).not.toHaveBeenCalled();

      mocks.rpc.mockResolvedValueOnce({
        data: {
          head_id: randomUUID(),
          withdrawn_release_id: PAGE_REL,
          head_revision: 2,
          status: "withdrawn",
        },
        error: null,
      });

      await expect(send("r".repeat(500))).resolves.toHaveProperty(
        "status",
        200,
      );
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
        "withdraw_site_release",
        expect.objectContaining({
          p_doc_kind: docKind,
          p_reason: "r".repeat(500),
        }),
      );
    },
  );

  it("3b item 11: withdraw requires the live release the person confirmed, passes only that value to the command, and answers a newer release with 409", async () => {
    const send = async (body: {
      siteId: string;
      docKind: string;
      docId: string;
      reason: string;
      expectedReleaseId?: string | null;
    }) =>
      await webStudioWithdrawEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/withdraw",
          "POST",
          body,
        ),
      );

    const base = {
      siteId: SITE,
      docKind: "page",
      docId: PAGE_DOC,
      reason: "Event ended",
    };

    for (const expectedReleaseId of [undefined, null, "", "not-a-release"]) {
      const res = await send(
        expectedReleaseId === undefined ? base : { ...base, expectedReleaseId },
      );

      expect(res.status, String(expectedReleaseId)).toBe(400);
    }

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.from).not.toHaveBeenCalled();

    const message =
      "This document was published again since you looked. Review the newer version before withdrawing it.";

    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "40001", message, hint: "release_changed" },
    });
    const stale = await send({ ...base, expectedReleaseId: PAGE_REL });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toEqual({ error: message });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      "withdraw_site_release",
      expect.objectContaining({ p_expected_release_id: PAGE_REL }),
    );
    mocks.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "No live release to withdraw" },
    });
    const gone = await send({ ...base, expectedReleaseId: PAGE_REL });
    expect(gone.status).toBe(404);
    await expect(gone.json()).resolves.toEqual({
      error: "No live release to withdraw",
    });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it.each([
    [
      {
        served: true,
        fund_unavailable: true,
        giving_list_empty: false,
        subject_giving_off: false,
      },
      {
        visibility: "giving_off",
        hasUnavailableFund: true,
        hasEmptyGivingList: false,
        isSubjectGivingOff: false,
      },
    ],
    [
      {
        served: true,
        fund_unavailable: false,
        giving_list_empty: true,
        subject_giving_off: false,
      },
      {
        visibility: "giving_off",
        hasUnavailableFund: false,
        hasEmptyGivingList: true,
        isSubjectGivingOff: false,
      },
    ],
    [
      {
        served: true,
        fund_unavailable: false,
        giving_list_empty: false,
        subject_giving_off: true,
      },
      {
        visibility: "giving_off",
        hasUnavailableFund: false,
        hasEmptyGivingList: false,
        isSubjectGivingOff: true,
      },
    ],
    [
      {
        served: false,
        fund_unavailable: false,
        giving_list_empty: false,
        subject_giving_off: false,
      },
      {
        visibility: "not_shown",
        hasUnavailableFund: false,
        hasEmptyGivingList: false,
        isSubjectGivingOff: false,
      },
    ],
    [
      null,
      {
        visibility: "unchecked",
        hasUnavailableFund: null,
        hasEmptyGivingList: null,
        isSubjectGivingOff: null,
      },
    ],
  ])("reports what visitors get of a live page: %j", async (row, told) => {
    const standing = row
      ? { data: [{ release_id: PAGE_REL, ...row }], error: null }
      : { data: null, error: { message: "down" } };

    const headId = randomUUID();
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "web_studio_site_live_host"
        ? { data: [{ host: "site-a.example.org" }], error: null }
        : standing,
    );
    mocks.from.mockImplementation(async (table) => {
      if (table === "site_release_heads") {
        return {
          data: {
            id: headId,
            status: "live",
            path: "/about",
            release_id: PAGE_REL,
            head_revision: 3,
            updated_at: "2026-12-01T07:40:00.000Z",
            release: {
              id: PAGE_REL,
              reach: "link_only",
              doc_version_id: PAGE_VER.toUpperCase(),
              doc_updated_at: PAGE_SAVED_AT,
              published_at: "2026-12-01T07:40:00.000Z",
            },
          },
          error: null,
        };
      }

      if (table === "publication_reach_defaults") {
        return {
          data: { default_reach: "link_only" },
          error: null,
        };
      }

      return { data: null, error: null };
    });
    mocks.actorFind.mockResolvedValueOnce([
      {
        id: NAV_DOC,
        label: "Main Menu",
        updatedAt: "2026-12-01T07:00:00.000Z",
      },
      {
        id: NAV_REL,
        purpose: "footer",
        label: "Our resources",
        updatedAt: "2026-12-02T07:00:00.000Z",
      },
    ]);

    const findVersions = vi.fn().mockResolvedValue({
      docs: [
        {
          id: PAGE_VER,
          updatedAt: "2026-12-01T07:35:00.000Z",
          version: { updatedAt: "2026-12-01T07:30:00.000Z" },
        },
      ],
    });

    const req = await makeReq(
      `https://admin.test/web-studio/api/web-studio/heads?docKind=page&docId=${PAGE_DOC}&siteId=${SITE}`,
      "GET",
      undefined,
      makeUser("finance"),
    );

    req.payload.findVersions = findVersions;

    const res = await webStudioHeadsEndpoint.handler(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");

    const expectedFilters: unknown = expect.arrayContaining([
      { parent: { equals: PAGE_DOC } },
      { latest: { equals: true } },
      { "version.tenant": { equals: TENANT } },
      { "version.site": { equals: SITE } },
    ]);

    expect(findVersions).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          and: expectedFilters,
        },
      }),
    );
    expect(transport).toHaveBeenCalledTimes(4);

    const headQuery = transport.mock.calls
      .map(([input]) => postgrestRequestUrl(input))
      .find((url) => url.pathname === "/rest/v1/site_release_heads");

    expect(Object.fromEntries(headQuery?.searchParams ?? [])).toEqual({
      select:
        "id,status,path,release_id,head_revision,withdrawal_cause,updated_at,release:site_releases!site_release_heads_release_fkey(id,reach,doc_version_id,doc_updated_at,published_at)",
      tenant_id: `eq.${TENANT}`,
      site_id: `eq.${SITE}`,
      doc_kind: "eq.page",
      doc_id: `eq.${PAGE_DOC}`,
      locale: "eq.en",
    });
    expect(mocks.rpc).toHaveBeenCalledWith("web_studio_site_live_host", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
    });
    expect(mocks.rpc).toHaveBeenCalledWith("web_studio_release_standing", {
      p_tenant_id: TENANT,
      p_release_ids: [PAGE_REL],
    });
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      "web_studio_release_fund_unavailable",
      expect.anything(),
    );
    await expect(res.json()).resolves.toEqual({
      canPublish: false,
      orgDefaultReach: "link_only",
      latestVersionId: PAGE_VER,
      latestVersionUpdatedAt: "2026-12-01T07:30:00.000Z",
      siteHost: "site-a.example.org",
      head: {
        id: headId,
        status: "live",
        path: "/about",
        releaseId: PAGE_REL,
        headRevision: 3,
        ...told,
        reach: "link_only",
        sourceVersionId: PAGE_VER,
        sourceUpdatedAt: PAGE_SAVED_AT,
        withdrawalCause: null,
        publishedAt: "2026-12-01T07:40:00.000Z",
        updatedAt: "2026-12-01T07:40:00.000Z",
      },
      siteNavigations: [
        {
          id: NAV_DOC,
          label: "Main menu",
          updatedAt: "2026-12-01T07:00:00.000Z",
        },
        {
          id: NAV_REL,
          label: "Footer menu — Our resources",
          updatedAt: "2026-12-02T07:00:00.000Z",
        },
      ],
    });
  });

  it.each([
    {
      id: NAV_REL,
      reach: "listed",
      doc_version_id: null,
      doc_updated_at: "2026-12-01T07:20:00.000Z",
      published_at: "2026-12-01T07:40:00.000Z",
    },
    null,
  ])("checks live menu funds with release metadata %j", async (release) => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    mocks.from.mockImplementation(async (table) => ({
      data:
        table === "site_release_heads"
          ? {
              id: randomUUID(),
              status: "live",
              path: null,
              release_id: NAV_REL,
              release,
              head_revision: 1,
              updated_at: "2026-12-01T07:40:00.000Z",
            }
          : null,
      error: null,
    }));

    const response = await webStudioHeadsEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/heads?docKind=navigation&docId=${NAV_DOC}&siteId=${SITE}`,
        "GET",
        undefined,
        makeUser("finance"),
      ),
    );

    const { head } = z
      .object({ head: z.looseObject({}) })
      .parse(await response.json());

    expect(transport).toHaveBeenCalledTimes(3);
    expect(head).toMatchObject({
      status: "live",
      releaseId: NAV_REL,
      hasUnavailableFund: true,
      reach: release?.reach ?? null,
      sourceVersionId: null,
      sourceUpdatedAt: release?.doc_updated_at ?? null,
      publishedAt: release?.published_at ?? null,
    });
    expect(head).not.toHaveProperty("visibility");
    expect(mocks.rpc.mock.calls).toEqual([
      [
        "web_studio_release_fund_unavailable",
        { p_tenant_id: TENANT, p_release_id: NAV_REL },
      ],
    ]);
  });

  it("heads endpoint answers no live name for a Site with none, and 503 when the name cannot be read", async () => {
    mocks.from.mockResolvedValue({ data: null, error: null });

    const heads = async () =>
      await webStudioHeadsEndpoint.handler(
        await makeReq(
          `https://admin.test/web-studio/api/web-studio/heads?docKind=page&docId=${PAGE_DOC}&siteId=${SITE}`,
          "GET",
          undefined,
          makeUser("finance"),
        ),
      );

    mocks.rpc.mockResolvedValueOnce({ data: [], error: null });
    const none = await heads();
    expect(none.status).toBe(200);

    expect(transport).toHaveBeenCalledTimes(3);
    await expect(none.json()).resolves.toMatchObject({
      siteHost: null,
      head: null,
    });
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "down" } });
    expect((await heads()).status).toBe(503);
  });

  it("returns 503 when PostgREST refuses the embedded release", async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.from.mockImplementation(async (table, columns) =>
      table === "site_release_heads" &&
      columns.includes("release:site_releases!")
        ? { data: null, error: { code: "42501", message: "permission denied" } }
        : { data: null, error: null },
    );
    mocks.actorFind.mockResolvedValueOnce([]);

    const res = await webStudioHeadsEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/heads?docKind=page&docId=${PAGE_DOC}&siteId=${SITE}`,
        "GET",
        undefined,
        makeUser("finance"),
      ),
    );

    expect(res.status).toBe(503);
  });

  it("B14: heads endpoint returns 503 without marking Web Studio no_session refusal when no Core session is open", async () => {
    mocks.open.mockResolvedValueOnce(null);

    const req = await makeReq(
      `https://admin.test/web-studio/api/web-studio/heads?docKind=page&docId=${PAGE_DOC}&siteId=${SITE}`,
      "GET",
    );

    const res = await webStudioHeadsEndpoint.handler(req);
    expect(res.status).toBe(503);
    expect(readWebStudioRefusal(req)).toBeNull();
  });

  it("R1: sends navigation worker/fund references to request_site_publish and names the offending item identically for unknown and foreign workers", async () => {
    const unknownWorker = randomUUID();
    const foreignWorker = randomUUID();
    const navFund = randomUUID();
    const navUpdatedAt = "2026-12-01T07:30:00.000Z";

    const runRefusal = async (workerId: string) => {
      mocks.readPublishDocuments.mockResolvedValueOnce({
        ok: true as const,
        pageVersion: null,
        navigationDoc: {
          id: NAV_DOC,
          tenant: TENANT,
          site: SITE,
          label: "Primary",
          updatedAt: navUpdatedAt,
          items: [
            {
              label: "Support the Lees",
              href: `https://hope.example/checkout?workerId=+${workerId}`,
              openInNewTab: false,
            },
            {
              label: "Clean water",
              href: `https://hope.example/checkout?fund_id=${navFund}`,
              openInNewTab: false,
            },
          ],
        },
        sitePagePaths: new Map<string, string>(),
        sitePageSubjects: new Map(),
        readMediaAlt: async () => new Map<string, string>(),
      });
      mocks.rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          message:
            "Referenced missionary is not available in this organization",
          details: `worker_id=${workerId}`,
        },
      });

      return await webStudioPublishEndpoint.handler(
        await makeReq(
          "https://admin.test/web-studio/api/web-studio/publish",
          "POST",
          {
            siteId: SITE,
            navigation: { docId: NAV_DOC, updatedAt: navUpdatedAt },
            reach: "listed",
          },
        ),
      );
    };

    const resUnknown = await runRefusal(unknownWorker);
    const resForeign = await runRefusal(foreignWorker);

    expect(mocks.rpc).toHaveBeenCalledWith(
      "request_site_publish",
      expect.objectContaining({
        p_navigation_referenced_worker_ids: [unknownWorker],
        p_navigation_referenced_fund_ids: [navFund],
      }),
    );
    expect(resUnknown.status).toBe(403);
    expect(resForeign.status).toBe(403);
    const refusalBody = z.looseObject({ error: z.string() });
    const bodyUnknown = refusalBody.parse(await resUnknown.json());
    const bodyForeign = refusalBody.parse(await resForeign.json());
    expect(bodyUnknown).toEqual(bodyForeign);
    expect(bodyUnknown.error).toContain('Navigation item "Support the Lees"');
  });

  it("R5a/R5b: heads endpoint exposes sourceUpdatedAt for navigation and withdrawalCause for automatic withdrawal", async () => {
    const headId = randomUUID();
    mocks.from.mockImplementation(async (table) => {
      if (table === "site_release_heads") {
        return {
          data: {
            id: headId,
            status: "withdrawn",
            path: null,
            release_id: null,
            release: null,
            head_revision: 2,
            withdrawal_cause: "worker_restriction",
            updated_at: "2026-12-01T09:00:00.000Z",
          },
          error: null,
        };
      }

      if (table === "publication_reach_defaults") {
        return { data: { default_reach: "listed" }, error: null };
      }

      return { data: null, error: null };
    });

    const res = await webStudioHeadsEndpoint.handler(
      await makeReq(
        `https://admin.test/web-studio/api/web-studio/heads?docKind=navigation&docId=${NAV_DOC}&siteId=${SITE}`,
        "GET",
        undefined,
        makeUser("finance"),
      ),
    );

    expect(res.status).toBe(200);

    const body = z
      .object({
        head: z.object({
          withdrawalCause: z.string().nullish(),
          sourceUpdatedAt: z.string().nullish(),
        }),
      })
      .parse(await res.json());

    expect(body.head.withdrawalCause).toBe("worker_restriction");
    expect(body.head.sourceUpdatedAt).toBeNull();
    expect(transport).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("AL-3339 ISM-03: a publish that would lose content answers 400 with the reason", () => {
  async function publish(
    page: JsonBodyObject | null,
    navigation: { items: { label: string; href: string }[] } | null,
  ): Promise<Response> {
    mocks.readPublishDocuments.mockResolvedValue({
      ok: true,
      pageVersion: page && {
        id: PAGE_VER,
        updatedAt: PAGE_SAVED_AT,
        parent: PAGE_DOC,
        version: {
          id: PAGE_DOC,
          tenant: TENANT,
          site: SITE,
          family: "standard",
          title: "About",
          slug: "about",
          ...page,
        },
      },
      navigationDoc: navigation && {
        id: NAV_DOC,
        tenant: TENANT,
        site: SITE,
        label: "Main",
        updatedAt: PAGE_SAVED_AT,
        ...navigation,
      },
      sitePageSubjects: new Map(),
      sitePagePaths: new Map([[PAGE_DOC, "/about"]]),
      readMediaAlt: async () => new Map<string, string>(),
    });

    return await webStudioPublishEndpoint.handler(
      await makeReq(
        "https://admin.test/web-studio/api/web-studio/publish",
        "POST",
        {
          siteId: SITE,
          ...(page && { page: { docId: PAGE_DOC, versionId: PAGE_VER } }),
          ...(navigation && {
            navigation: { docId: NAV_DOC, updatedAt: PAGE_SAVED_AT },
          }),
          reach: "listed",
        },
      ),
    );
  }

  const brokenVideo = prose(pageVideo("Introduction", "vimeo", -1));

  const repairVideo =
    "Add the video again with a YouTube or Vimeo link, a title and a choice about captions.";

  it.each([
    [
      "a saved media section with a missing image even when Body text is available",
      {
        layout: [{ blockType: "media-feature", media: null, title: "Hello" }],
        legacyContentFallback: true,
        content: prose(pageVideo("Earlier introduction")),
      },
      null,
      "Section 1 > Media Feature > Media — Choose an image or remove this section.",
    ],
    [
      "an invalid link on the sixth card",
      {
        layout: [
          { blockType: "hero", headline: "Our work" },
          {
            blockType: "cards",
            items: [
              ...Array.from({ length: 5 }, () => ({
                title: "Team",
                text: "News",
              })),
              {
                title: "School",
                text: "Read about the school",
                buttonLabel: "Read",
                buttonHref: "//example.org",
              },
            ],
          },
        ],
      },
      null,
      "Section 2 > Card 6 > Link address — Write a link visitors can open, such as /about or https://example.org.",
    ],
    [
      "a video in the second Rich Text section",
      {
        layout: [
          { blockType: "rich-text", body: prose(pageVideo("Welcome")) },
          { blockType: "rich-text", body: brokenVideo },
        ],
      },
      null,
      `Section 2 > Rich Text > Body — ${repairVideo}`,
    ],
    [
      "a video in the page body even while sections are active",
      {
        layout: [{ blockType: "hero", headline: "Our work" }],
        content: brokenVideo,
      },
      null,
      `Body text — ${repairVideo}`,
    ],
    [
      "a page with a form and the accompanying menu before opening an intent",
      { layout: [{ blockType: "form", form: PAGE_DOC }] },
      { items: [{ label: "About", href: "/about" }] },
      "This page has a form that can't receive messages yet. Remove the form to publish the page, or keep the page as a draft.",
    ],
    [
      "an unknown section before requesting a release",
      { layout: [{ blockType: "carousel" }] },
      null,
      'Web Studio cannot show the "carousel" section. Replace it with a supported section or remove it before publishing.',
    ],
    [
      "a call to action nobody can open",
      {
        layout: [
          {
            blockType: "call-to-action",
            headline: "Help us build",
            buttonLabel: "Give",
            buttonHref: "example.org/give",
          },
        ],
      },
      null,
      'Call-to-action block "Give" has a button link visitors cannot open: example.org/give. Write a page address such as /about-us, or a full https:// address.',
    ],
    [
      "a menu of 13 links",
      null,
      {
        items: Array.from({ length: 13 }, (_, index) => ({
          label: `Page ${index}`,
          href: `https://partner.example/${index}`,
        })),
      },
      "A menu shows at most 12 links. Remove some.",
    ],
  ])("refuses %s", async (_case, page, navigation, error) => {
    const response = await publish(page, navigation);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

describe("FR-80: before a publish, the heads answer names the pages this page links to that nobody can open", () => {
  const button = (href: string) => ({
    blockType: "call-to-action",
    headline: "Next",
    buttonLabel: "Open",
    buttonHref: href,
  });

  const draft = (layout: object[], slug = "about") => ({
    family: "standard",
    title: "About",
    slug,
    layout,
  });

  async function heads({
    version = draft([button("/give")]),
    versions = async () => ({
      docs: [{ id: PAGE_VER, updatedAt: PAGE_SAVED_AT, version }],
    }),
    docKind = "page",
    staffRole = "development",
    keepAnswers = false,
  }: {
    version?: object;
    versions?: () => Promise<{ docs: object[] }>;
    docKind?: "page" | "navigation";
    staffRole?: string;
    keepAnswers?: boolean;
  } = {}) {
    if (!keepAnswers) {
      mocks.rpc.mockResolvedValue({ data: [], error: null });
      mocks.from.mockResolvedValue({ data: null, error: null });
    }

    const req = await makeReq(
      `https://admin.test/web-studio/api/web-studio/heads?docKind=${docKind}&docId=${PAGE_DOC}&siteId=${SITE}`,
      "GET",
      undefined,
      makeUser(staffRole),
    );

    Object.assign(req.payload, { findVersions: versions });

    const response = await webStudioHeadsEndpoint.handler(req);
    expect(response.status).toBe(200);

    return z.looseObject({}).parse(await response.json());
  }

  it("points to the first form on the saved page before publication and says nothing about its links", async () => {
    const answer = await heads({
      version: draft([button("/about"), { blockType: "form" }]),
    });

    expect(answer).toMatchObject({ formSection: 1 });
    expect(answer).not.toHaveProperty("missingPagePaths");
  });

  it.each([
    ["standard", "/north/local", "local", false, false],
    ["standard", "/about", "about", false, false],
    ["standard", "/about", "today", true, true, true],
    ["standard", "/worker-page", "today", true, false, false],
    ["standard", "/unknown", "today", true, undefined, null],
    [null, "/about", "today", true, true],
    ["article", "/about", "today", true, true],
    ["standard", "/", "today", true, false],
    ["standard", "/about", "home", true, false],
    ["missionary", "/about", "today", true, false],
    ["project", "/about", "today", true, false],
  ] as const)(
    "reports a changed address and whether old links can follow for %s from %s to %s",
    async (
      family,
      path,
      slug,
      addressChanging,
      oldLinksCanFollow,
      ordinary = true,
    ) => {
      mocks.rpc.mockImplementation(async (name) => ({
        data: name === "web_studio_address_source" ? ordinary : [],
        error:
          name === "web_studio_address_source" && ordinary === null
            ? { code: "08006" }
            : null,
      }));

      mocks.from.mockImplementation(async (table) => ({
        data:
          table === "site_release_heads"
            ? {
                id: randomUUID(),
                status: "live",
                path,
                release_id: PAGE_REL,
                head_revision: 3,
                updated_at: PAGE_SAVED_AT,
                release: {
                  id: PAGE_REL,
                  reach: "listed",
                  doc_version_id: PAGE_VER,
                  doc_updated_at: PAGE_SAVED_AT,
                  published_at: PAGE_SAVED_AT,
                },
              }
            : null,
        error: null,
      }));

      const answer = await heads({
        version: {
          ...draft([], slug),
          family,
          parentPage: path === "/north/local" ? OTHER_PAGE : null,
        },
        keepAnswers: true,
      });

      expect(answer.addressChanging).toBe(addressChanging);
      expect(answer.oldLinksCanFollow).toBe(oldLinksCanFollow);
      expect(answer.canReplace).toBe(
        path === "/" ? false : (ordinary ?? undefined),
      );
    },
  );

  it("keeps a top-level address when the list of live link targets cannot be read", async () => {
    mocks.livePages.mockReturnValue(null);
    await expect(heads()).resolves.toMatchObject({
      plannedPath: "/about",
      missingPagePaths: null,
    });
  });

  it("keeps a nested planned address when checking website links fails", async () => {
    mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path: "/north" }]);
    mocks.hosts.mockReturnValue(null);
    await expect(
      heads({
        version: {
          ...draft([button("/give")], "team"),
          parentPage: OTHER_PAGE,
        },
      }),
    ).resolves.toMatchObject({
      plannedPath: "/north/team",
      missingPagePaths: null,
    });
  });

  it.each([
    [
      "/give",
      "giving",
      "This web address is reserved. Publish “Giving” first.",
    ],
    [
      "/give",
      "give",
      "This web address is reserved. Choose another address for this page.",
    ],
    [
      "/a/b/c/d/e/f/g/h/i/give",
      "give",
      "This web address has too many parts. Publish “Giving” first.",
    ],
    [
      `/${"a".repeat(80)}/${"b".repeat(80)}/${"c".repeat(34)}`,
      "giving",
      "This web address is too long. Publish “Giving” first.",
    ],
  ])(
    "explains a refused address below %s with saved parent slug %s",
    async (path, slug, message) => {
      mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path }]);
      mocks.actorFind.mockImplementation(async (_req, { collection }) =>
        collection === "pages"
          ? [{ id: OTHER_PAGE, title: "Giving", slug, parentPage: null }]
          : [],
      );

      const answer = await heads({
        version: { ...draft([], "team"), parentPage: OTHER_PAGE },
      });

      expect(answer).toMatchObject({ addressBlockingMessage: message });
      expect(answer).not.toHaveProperty("parentBlockingMessage");
      expect(answer).not.toHaveProperty("plannedPath");
    },
  );

  it.each([
    [
      "a page that isn’t live",
      "/give",
      "give",
      "team",
      "This web address is reserved. Publish “Giving” first.",
    ],
    [
      "a page that isn’t live, and renamed",
      "/give",
      "giving",
      "people",
      "This web address is reserved. Publish “Giving” first.",
    ],
    [
      "the withdrawn page it was published below",
      "/north/give",
      "give",
      "a".repeat(81),
      "This web address is too long. Choose another address for this page.",
      true,
    ],
  ])(
    "explains a refused address when the parent was placed below %s",
    async (_place, path, parentSlug, slug, message, unchanged = false) => {
      mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path }]);
      mocks.unchangedParent.mockReturnValue(unchanged);
      mocks.actorFind.mockImplementation(async (_req, { collection }) =>
        collection === "pages"
          ? [
              {
                id: OTHER_PAGE,
                title: "Giving",
                slug: parentSlug,
                parentPage: randomUUID(),
              },
            ]
          : [],
      );

      await expect(
        heads({ version: { ...draft([], slug), parentPage: OTHER_PAGE } }),
      ).resolves.toMatchObject({ addressBlockingMessage: message });
    },
  );

  it("advises another parent when a shorter address can’t remove a part", async () => {
    const above = randomUUID();
    mocks.livePages.mockReturnValue([
      { doc_id: above, path: "/a/b/c/d/e/f/g/h/i" },
      { doc_id: OTHER_PAGE, path: "/a/b/c/d/e/f/g/h/i/give" },
    ]);
    mocks.actorFind.mockImplementation(async (_req, { collection }) =>
      collection === "pages"
        ? [{ id: OTHER_PAGE, title: "Giving", slug: "give", parentPage: above }]
        : [],
    );

    await expect(
      heads({ version: { ...draft([], "team"), parentPage: OTHER_PAGE } }),
    ).resolves.toMatchObject({
      addressBlockingMessage:
        "This web address has too many parts. Choose another parent page.",
    });
  });

  it("keeps the reason for a refused address when the parent can’t be read", async () => {
    mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path: "/give" }]);
    mocks.actorFind.mockImplementation(async (_req, { collection }) => {
      if (collection === "pages") {
        throw new Error("connection lost");
      }

      return [];
    });

    await expect(
      heads({ version: { ...draft([], "team"), parentPage: OTHER_PAGE } }),
    ).resolves.toMatchObject({
      addressBlockingMessage:
        "This web address is reserved. Choose another address for this page.",
    });
  });

  it("distinguishes an unpublished parent from a failed address check", async () => {
    const version = { ...draft([], "team"), parentPage: OTHER_PAGE };
    mocks.actorFind.mockResolvedValue([{ id: OTHER_PAGE, title: "North" }]);
    await expect(heads({ version })).resolves.toMatchObject({
      parentBlockingMessage: "Publish “North” first.",
    });
    mocks.livePages.mockReturnValue(null);
    const unknown = await heads({ version });
    expect(unknown).not.toHaveProperty("parentBlockingMessage");
    expect(unknown).not.toHaveProperty("addressBlockingMessage");
    expect(unknown).not.toHaveProperty("plannedPath");
  });

  it("lists each address once, sorted, and no longer once a page is live there", async () => {
    const version = draft([
      button("/give"),
      button("/about-us"),
      button("https://hope.example/give"),
      button("https://partner.example/missing"),
    ]);

    await expect(heads({ version })).resolves.toMatchObject({
      missingPagePaths: ["/about-us", "/give"],
    });

    mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path: "/give" }]);
    await expect(heads({ version })).resolves.toMatchObject({
      missingPagePaths: ["/about-us"],
    });

    mocks.livePages.mockReturnValue([
      { doc_id: OTHER_PAGE, path: "/give" },
      { doc_id: randomUUID(), path: "/about-us" },
    ]);
    await expect(heads({ version })).resolves.toMatchObject({
      missingPagePaths: [],
    });
  });

  it.each([
    ["camp", "/camp", ["/no-page"]],
    ["home", "/", ["/cmap", "/no-page"]],
  ])(
    "recognizes the earlier and repaired addresses of a page returning as %s and still flags missing links",
    async (slug, plannedPath, missingPagePaths) => {
      mocks.returning.mockReturnValue({
        "/north/camp": "page",
        "/cmap": "repair",
      });

      const version = draft(
        ["/north/camp?day=one#map", "/cmap", "/no-page"].map(button),
        slug,
      );

      await expect(heads({ version })).resolves.toMatchObject({
        plannedPath,
        missingPagePaths,
      });
    },
  );

  it("counts a replaced or repaired address as open, unless it would have to redirect to Home", async () => {
    mocks.links.mockReturnValue({
      "/camp": "/guide",
      "/cmap": "/guide",
      "/hmoe": "/",
      "/start": "/",
    });
    mocks.redirects.mockReturnValue({
      "/camp": "replacement",
      "/cmap": "repair",
      "/hmoe": "repair",
      "/start": "replacement",
    });

    await expect(
      heads({
        version: draft(
          ["/camp", "/cmap", "/hmoe", "/no-page", "/start"].map(button),
        ),
      }),
    ).resolves.toMatchObject({
      missingPagePaths: ["/hmoe", "/no-page", "/start"],
    });
  });

  it.each([
    ["/camp", "home", ["/cmap"]],
    ["/", "camp", []],
    ["/", "home", ["/cmap"]],
  ])(
    "checks a live page's own repaired address where the page will stand, from %s to %s",
    async (current, slug, missingPagePaths) => {
      mocks.livePages.mockReturnValue([{ doc_id: PAGE_DOC, path: current }]);
      mocks.links.mockReturnValue({ "/cmap": current });
      mocks.redirects.mockReturnValue({ "/cmap": "repair" });

      await expect(
        heads({ version: draft([button("/cmap")], slug) }),
      ).resolves.toMatchObject({ missingPagePaths });
    },
  );

  it("names the missing page linked from a nested card", async () => {
    await expect(
      heads({
        version: draft([
          {
            blockType: "cards",
            items: [
              {
                title: "Camp",
                text: "Meet us",
                buttonLabel: "Read more",
                buttonHref: "/camp",
              },
            ],
          },
        ]),
      }),
    ).resolves.toMatchObject({ missingPagePaths: ["/camp"] });
  });

  it("AL-2671: follows a full link only to a name this Site answers at, never to Core's own site, the organization's other Site or a name that answers nobody", async () => {
    mocks.hosts.mockReturnValue([
      "hope.example",
      "www.hope.example",
      "second.example",
      "waiting.example",
      "www.asymmetric.al",
    ]);
    mocks.siteOf.mockImplementation((host) => {
      if (host === "second.example") {
        return randomUUID();
      }

      return host === "waiting.example" ? null : SITE;
    });

    await expect(
      heads({
        version: draft([
          button("https://www.hope.example/team"),
          button("https://second.example/second-only"),
          button("https://waiting.example/waiting"),
          button("https://www.asymmetric.al/pricing"),
        ]),
      }),
    ).resolves.toMatchObject({ missingPagePaths: ["/team"] });
    expect(mocks.siteOf.mock.calls.flat().sort()).toEqual([
      "second.example",
      "waiting.example",
      "www.hope.example",
    ]);
  });

  describe("AL-2671 FR-168: a name nobody could check spoils only the links to it", () => {
    beforeEach(() => {
      mocks.hosts.mockReturnValue(["hope.example", "www.hope.example"]);
      mocks.siteOf.mockImplementation((host) =>
        host === "www.hope.example" ? "down" : SITE,
      );
      mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path: "/team" }]);
      mocks.givingFund.mockReturnValue([{ fund_id: null }]);
    });

    it("still names the pages other links miss, and marks the rest as not checked", async () => {
      await expect(
        heads({
          version: draft([
            button("/give"),
            button("https://hope.example/about-us"),
            button("https://www.hope.example/prayer"),
          ]),
        }),
      ).resolves.toMatchObject({
        missingPagePaths: ["/about-us", "/give", null],
        linksToEmptyGivingList: false,
      });
    });

    it("does not say whether visitors find a page at a sign-in address on that name", async () => {
      await expect(
        heads({
          version: draft([button("https://www.hope.example//%6fperator")]),
        }),
      ).resolves.toMatchObject({ missingPagePaths: null });
    });

    it("has nothing left to check when the address is open on this Site, or when the link opens no page", async () => {
      await expect(
        heads({
          version: draft([
            button("/give"),
            button("https://www.hope.example/team"),
            button("https://www.hope.example/checkout"),
          ]),
        }),
      ).resolves.toMatchObject({ missingPagePaths: ["/give"] });
    });

    it("still says that the giving list is empty for a link on this Site, and cannot say it for a link to that name alone", async () => {
      const elsewhere = "https://www.hope.example/#support-our-ministry";

      await expect(
        heads({
          version: draft([button("/#support-our-ministry"), button(elsewhere)]),
        }),
      ).resolves.toMatchObject({ linksToEmptyGivingList: true });

      await expect(
        heads({ version: draft([button(elsewhere)]) }),
      ).resolves.toMatchObject({ linksToEmptyGivingList: null });

      mocks.givingFund.mockReturnValue([{ fund_id: OTHER_PAGE }]);
      await expect(
        heads({ version: draft([button(elsewhere)]) }),
      ).resolves.toMatchObject({ linksToEmptyGivingList: false });
    });
  });

  it("AL-2671 FR-167: names a link to an address this Site keeps for signing in, because visitors find no page there", async () => {
    await expect(
      heads({
        version: draft([
          button("/operator/reports"),
          button("https://hope.example/choose-organization"),
          button("/Login"),
          button("/help/about"),
          button("https://partner.example/login"),
        ]),
      }),
    ).resolves.toMatchObject({
      missingPagePaths: ["/Login", "/choose-organization", "/operator/reports"],
    });
  });

  it.each([
    ["/%6fperator", "/operator"],
    ["/choose%2Dorganization", "/choose-organization"],
    ["https://hope.example//operator", "/operator"],
    [
      "https://hope.example//choose-organization/start",
      "/choose-organization/start",
    ],
    ["/%4Cogin", "/Login"],
    ["/operator%20", "/operator%20"],
    ["/operator/Reports_2026/", "/operator/Reports_2026"],
  ])(
    "AL-2671 FR-167: names %s by the sign-in address a browser opens",
    async (href, address) => {
      await expect(
        heads({ version: draft([button(href)]) }),
      ).resolves.toMatchObject({ missingPagePaths: [address] });
    },
  );

  it("AL-2671 FR-167: names a sign-in address also while a page published there earlier is still live, because visitors do not get it", async () => {
    mocks.livePages.mockReturnValue([
      { doc_id: OTHER_PAGE, path: "/operator" },
    ]);

    await expect(
      heads({ version: draft([button("/operator"), button("/%4Fperator")]) }),
    ).resolves.toMatchObject({ missingPagePaths: ["/Operator", "/operator"] });
  });

  it("AL-2671 FR-167: takes no page for a sign-in address because its name begins like one", async () => {
    mocks.livePages.mockReturnValue([
      { doc_id: OTHER_PAGE, path: "/operators" },
      { doc_id: randomUUID(), path: "/login-help" },
    ]);

    await expect(
      heads({
        version: draft([button("/%6fperators"), button("/login-help")]),
      }),
    ).resolves.toMatchObject({ missingPagePaths: [] });
  });

  it.each([
    ["/help", "/help"],
    ["/help/contact", "/help/contact"],
    ["/give/monthly", "/give/monthly"],
    ["/Privacy", "/Privacy"],
    ["/checkout/now", "/checkout/now"],
    ["/about_us", "/about_us"],
    ["/team%2Fstaff", "/team/staff"],
    ["/workers/anna", "/workers/anna"],
    ["https://hope.example/help", "/help"],
  ])(
    "AL-2671 FR-181: names %s, where this Site has neither a page nor a screen of its own",
    async (href, address) => {
      await expect(
        heads({ version: draft([button(href)]) }),
      ).resolves.toMatchObject({ missingPagePaths: [address] });
    },
  );

  it.each([
    "/checkout?fund_id=1",
    "/checkout/",
    "/cookies",
    "/help/about",
    "/privacy#rights",
    "/terms",
    "/api/media/file",
    "/og-image.png",
    "mailto:office@hope.example",
    "https://partner.example/help",
  ])(
    "AL-2671 FR-181: says nothing about %s, a screen, a file or another website",
    async (href) => {
      await expect(
        heads({ version: draft([button(href)]) }),
      ).resolves.toMatchObject({ missingPagePaths: [] });
    },
  );

  describe("AL-2671 FR-181: a linked page that is live but that visitors do not get", () => {
    const answer = async (href: string) =>
      await heads({ version: draft([button(href)]), keepAnswers: true });

    it.each([
      [false, ["/"]],
      [true, []],
      ["down", []],
    ] as const)(
      "is named only when Core says so (served: %s)",
      async (served, hidden) => {
        live(served);

        for (const href of ["/", "https://hope.example/home"]) {
          await expect(answer(href)).resolves.toMatchObject({
            missingPagePaths: [],
            hiddenPagePaths: hidden,
          });
        }
      },
    );

    it("is not named when it is the page being published", async () => {
      live(false, PAGE_DOC, "/about");
      await expect(answer("/about")).resolves.toMatchObject({
        missingPagePaths: [],
        hiddenPagePaths: [],
      });
    });

    it("asks about no page that this one does not link to", async () => {
      live(false);
      await expect(answer("/checkout")).resolves.toMatchObject({
        hiddenPagePaths: [],
      });
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        "web_studio_release_standing",
        expect.anything(),
      );
    });
  });

  describe("AL-2671 FR-181: a menu gets the same check of its links", () => {
    const menu = (items: Record<string, string>[]) => {
      mocks.actorFind.mockImplementation(async (_req, { collection }) =>
        collection === "navigation"
          ? [{ id: PAGE_DOC, label: "Main menu", items }]
          : [],
      );
    };

    it("names the addresses nobody can open, and an empty giving list", async () => {
      menu([
        { label: "About", href: "https://hope.example/about-us" },
        { label: "Help", href: "https://hope.example/help" },
        { label: "Partner", href: "https://partner.example/x" },
        {
          label: "Give",
          href: "https://hope.example/#support-our-ministry",
        },
      ]);
      mocks.livePages.mockReturnValue([{ doc_id: OTHER_PAGE, path: "/" }]);
      mocks.givingFund.mockReturnValue([{ fund_id: null }]);

      await expect(heads({ docKind: "navigation" })).resolves.toMatchObject({
        missingPagePaths: ["/about-us", "/help"],
        linksToEmptyGivingList: true,
      });
      expect(mocks.actorFind).toHaveBeenCalledWith(expect.anything(), {
        collection: "navigation",
        where: {
          and: [{ id: { equals: PAGE_DOC } }, { site: { equals: SITE } }],
        },
      });
    });

    it("warns about a page that was replaced, because a menu leaves it out until it returns", async () => {
      mocks.links.mockReturnValue({
        "/camp": "/guide",
        "/cmap": "/guide",
        "/hmoe": "/",
      });
      mocks.redirects.mockReturnValue({
        "/camp": "replacement",
        "/cmap": "repair",
        "/hmoe": "repair",
      });
      mocks.livePages.mockReturnValue([
        { doc_id: OTHER_PAGE, path: "/guide" },
        { doc_id: randomUUID(), path: "/" },
      ]);
      menu([
        { label: "Camp", href: "https://hope.example/camp" },
        { label: "Dates", href: "https://hope.example/camp?day=one#map" },
        { label: "Other", href: "https://hope.example/missing" },
        { label: "Map", href: "https://hope.example/cmap" },
        { label: "Start", href: "https://hope.example/hmoe" },
      ]);

      await expect(heads({ docKind: "navigation" })).resolves.toMatchObject({
        missingPagePaths: ["/missing"],
        replacedMenuPaths: ["/camp"],
      });
    });

    it("says it could not check when the menu cannot be read", async () => {
      menu([{ label: "" }]);
      await expect(heads({ docKind: "navigation" })).resolves.toMatchObject({
        missingPagePaths: null,
      });
    });
  });

  it("AL-2671: asks no Site question for a page without a full link to the organization's names", async () => {
    await heads({
      version: draft([button("/give"), button("https://partner.example/x")]),
    });
    expect(mocks.siteOf).not.toHaveBeenCalled();
  });

  it("AL-2671: lists a link as it is written, because an address with a capital letter or a language in front opens no page", async () => {
    mocks.livePages.mockReturnValue([
      { doc_id: OTHER_PAGE, path: "/team" },
      { doc_id: randomUUID(), path: "/" },
    ]);

    await expect(
      heads({
        version: draft([
          button("/Team"),
          button("/team/"),
          button("/en/team"),
          button("/home"),
          button("/About"),
        ]),
      }),
    ).resolves.toMatchObject({
      missingPagePaths: ["/About", "/Team", "/en/team"],
    });
  });

  describe("AL-2671: before a publish, staff are told that “Support our ministry”, which this page links to, is empty", () => {
    const GIVE = "/#support-our-ministry";

    it.each([
      ["the list is empty", [{ fund_id: null }], true],
      ["a gift can be made there", [{ fund_id: OTHER_PAGE }], false],
      ["nobody could check", null, null],
      ["the caller is not told", [], null],
    ])("%s", async (_name, answer, expected) => {
      mocks.givingFund.mockReturnValue(answer);

      for (const href of [GIVE, `https://hope.example${GIVE}`]) {
        await expect(
          heads({ version: draft([button(href)]) }),
        ).resolves.toMatchObject({ linksToEmptyGivingList: expected });
      }

      expect(mocks.givingFund).toHaveBeenCalledTimes(2);
    });

    it.each(GIVING_LIST_LINK_CASES.filter(({ publishable }) => publishable))(
      "FR-168: $href on $page: $opens",
      async ({ href, opens, page }) => {
        mocks.givingFund.mockReturnValue([{ fund_id: null }]);
        await expect(
          heads({
            version: draft(
              [button(givingListHref(href, "hope.example"))],
              page === "/" ? "home" : page.slice(1),
            ),
          }),
        ).resolves.toMatchObject({ linksToEmptyGivingList: opens });
      },
    );

    it("does not ask when the page has no such link, or only one to another Site's list", async () => {
      mocks.givingFund.mockReturnValue([{ fund_id: null }]);
      mocks.siteOf.mockReturnValue(randomUUID());

      await expect(
        heads({
          version: draft([
            button("/"),
            button(`https://hope.example${GIVE}`),
            button(`https://partner.example${GIVE}`),
          ]),
        }),
      ).resolves.toMatchObject({ linksToEmptyGivingList: false });
      expect(mocks.givingFund).not.toHaveBeenCalled();
    });

    it("finds the link on the hero's own button", async () => {
      mocks.givingFund.mockReturnValue([{ fund_id: null }]);

      const version = draft([
        {
          blockType: "hero",
          headline: "Hope for every village",
          primaryCtaLabel: "Give",
          primaryCtaHref: GIVE,
        },
      ]);

      await expect(heads({ version })).resolves.toMatchObject({
        linksToEmptyGivingList: true,
      });
    });

    it("finds the link in the text of a page", async () => {
      mocks.givingFund.mockReturnValue([{ fund_id: null }]);

      const version = draft([
        {
          blockType: "rich-text",
          body: {
            root: {
              type: "root",
              children: [
                {
                  type: "link",
                  fields: { linkType: "custom", url: GIVE },
                  children: [{ type: "text", text: "Give" }],
                },
              ],
            },
          },
        },
      ]);

      await expect(heads({ version })).resolves.toMatchObject({
        linksToEmptyGivingList: true,
      });
    });
  });

  it("does not list the page's own address, published yet or not, written out or picked", async () => {
    const version = draft([
      button("/about"),
      {
        blockType: "rich-text",
        body: {
          root: {
            type: "root",
            children: [
              {
                type: "link",
                fields: {
                  linkType: "internal",
                  doc: { relationTo: "pages", value: PAGE_DOC },
                },
                children: [{ type: "text", text: "This page" }],
              },
            ],
          },
        },
      },
    ]);

    await expect(heads({ version })).resolves.toMatchObject({
      missingPagePaths: [],
    });
  });

  it.each([
    { leaves: "/old", link: "/old", missing: [] },
    { leaves: "/old", link: "/first", missing: [] },
    { leaves: "/", link: "/", missing: ["/"] },
  ])(
    "AL-1356: a page that leaves $leaves takes its links to $link along, except links to Home",
    async ({ leaves, link, missing }) => {
      mocks.livePages.mockReturnValue([{ doc_id: PAGE_DOC, path: leaves }]);
      mocks.links.mockReturnValue({ "/first": "/old" });

      await expect(
        heads({ version: draft([button(`${link}?day=one#map`)], "new") }),
      ).resolves.toMatchObject({
        plannedPath: "/new",
        missingPagePaths: missing,
      });
    },
  );

  it.each([
    [
      "the live pages cannot be read",
      (): void => {
        mocks.livePages.mockReturnValue(null);
      },
      {},
    ],
    [
      "the organization's names cannot be read",
      (): void => {
        mocks.hosts.mockReturnValue(null);
      },
      {},
    ],
    [
      "nobody can say which Site a full link opens",
      (): void => {
        mocks.siteOf.mockReturnValue("down");
      },
      { version: draft([button("https://hope.example/give")]) },
    ],
    [
      "the saved page cannot be read",
      (): void => undefined,
      {
        versions: async () => {
          throw new Error("down");
        },
      },
    ],
    [
      "the saved page cannot be published as it is",
      (): void => undefined,
      { version: { ...draft([button("/give")]), title: "" } },
    ],
  ] as const)(
    "says it could not check, never that nothing is missing, when %s",
    async (_reason, arrange, options) => {
      arrange();
      await expect(heads(options)).resolves.toMatchObject({
        missingPagePaths: null,
      });
    },
  );

  it("checks only for someone who can publish", async () => {
    for (const docKind of ["page", "navigation"] as const) {
      await expect(
        heads({ docKind, staffRole: "finance" }),
      ).resolves.not.toHaveProperty("missingPagePaths");
    }

    expect(mocks.livePages).not.toHaveBeenCalled();
  });
});

describe("ISM-03: the Pages list reads each page's publication state from Core, not Payload _status", () => {
  const LIVE = randomUUID();
  const OLDER = randomUUID();
  const LINKED = randomUUID();
  const PULLED = randomUUID();
  const NEVER = randomUUID();
  const HIDDEN = randomUUID();
  const R_LIVE = randomUUID();
  const R_OLDER = randomUUID();
  const R_LINKED = randomUUID();
  const V_LIVE = randomUUID();
  const V_OLDER_SOURCE = randomUUID();
  const V_OLDER_LATEST = randomUUID();
  const V_LINKED = randomUUID();

  const url = (ids: string, locale = "") =>
    `https://admin.test/web-studio/api/web-studio/page-publication?ids=${ids}${locale}`;

  const publishedAt = "2026-12-16T10:00:00.500+00:00";
  const savedAt = "2026-12-16T10:00:00.000Z";

  const stands = (
    release: string,
    row: Partial<
      Record<"served" | "fund_unavailable" | "giving_list_empty", boolean>
    > = {},
  ) => ({
    release_id: release,
    served: true,
    fund_unavailable: false,
    giving_list_empty: false,
    subject_giving_off: false,
    ...row,
  });

  function seedHeads(docUpdatedAt: string | null = null) {
    const filters: Record<string, string> = {};

    mocks.rpc.mockResolvedValue({
      data: [stands(R_LIVE), stands(R_OLDER), stands(R_LINKED)],
      error: null,
    });

    mocks.from.mockImplementation(async (table, cols) => {
      filters[table] = cols;

      if (table === "site_release_heads") {
        return {
          data: [
            {
              doc_id: LIVE,
              status: "live",
              release_id: R_LIVE,
              withdrawal_cause: null,
            },
            {
              doc_id: OLDER,
              status: "live",
              release_id: R_OLDER,
              withdrawal_cause: null,
            },
            {
              doc_id: LINKED,
              status: "live",
              release_id: R_LINKED,
              withdrawal_cause: null,
            },
            {
              doc_id: PULLED,
              status: "withdrawn",
              release_id: null,
              withdrawal_cause: "manual",
            },
            {
              doc_id: HIDDEN,
              status: "live",
              release_id: R_LIVE,
              withdrawal_cause: null,
            },
          ],
          error: null,
        };
      }

      if (table === "site_releases") {
        return {
          data: [
            { id: R_LIVE, reach: "listed", doc_version_id: V_LIVE },
            { id: R_OLDER, reach: "listed", doc_version_id: V_OLDER_SOURCE },
            { id: R_LINKED, reach: "link_only", doc_version_id: V_LINKED },
          ].map((release) => ({
            ...release,
            doc_updated_at: docUpdatedAt,
            published_at: publishedAt,
          })),
          error: null,
        };
      }

      return { data: null, error: null };
    });

    return filters;
  }

  const latestVersions = () =>
    vi.fn().mockResolvedValue({
      docs: [
        { id: V_LIVE, parent: LIVE },
        { id: V_OLDER_LATEST, parent: { id: OLDER } },
        { id: V_LINKED, parent: LINKED },
        { id: randomUUID(), parent: PULLED },
        { id: randomUUID(), parent: NEVER },
      ].map((version) => ({ ...version, updatedAt: savedAt })),
    });

  it("shows newer autosaves even when Payload reuses both published version IDs", async () => {
    seedHeads();
    const req = await makeReq(url([LIVE, LINKED].join(",")), "GET");

    const versions = [
      { id: V_LIVE, parent: LIVE },
      { id: V_LINKED, parent: LINKED },
    ];

    const findVersions = vi
      .fn()
      .mockResolvedValueOnce({
        docs: versions.map((version) => ({ ...version, updatedAt: savedAt })),
      })
      .mockResolvedValueOnce({
        docs: versions.map((version) => ({
          ...version,
          updatedAt: "2026-12-16T10:00:02.000Z",
        })),
      });

    req.payload.findVersions = findVersions;

    const published = await webStudioPagePublicationEndpoint.handler(req);
    await expect(published.json()).resolves.toEqual({
      states: { [LIVE]: "public", [LINKED]: "shared_by_link" },
      visibility: { [LIVE]: "shown", [LINKED]: "shown" },
    });

    const edited = await webStudioPagePublicationEndpoint.handler(req);
    await expect(edited.json()).resolves.toEqual({
      states: {
        [LIVE]: "older_version_public",
        [LINKED]: "older_version_shared_by_link",
      },
      visibility: { [LIVE]: "shown", [LINKED]: "shown" },
    });
    expect(findVersions).toHaveBeenCalledWith(
      expect.objectContaining({
        select: { parent: true, updatedAt: true, version: { updatedAt: true } },
      }),
    );
  });

  it("AL-2671: a page published from its first save is not an older version, though Payload stamps that version a moment after the page", async () => {
    seedHeads(savedAt);
    const req = await makeReq(url(LIVE), "GET");

    const findVersions = vi.fn().mockResolvedValue({
      docs: [
        {
          id: V_LIVE,
          parent: LIVE,
          updatedAt: "2026-12-16T10:00:00.139Z",
          version: { updatedAt: savedAt },
        },
      ],
    });

    req.payload.findVersions = findVersions;

    const response = await webStudioPagePublicationEndpoint.handler(req);
    await expect(response.json()).resolves.toEqual({
      states: { [LIVE]: "public" },
      visibility: { [LIVE]: "shown" },
    });
  });

  it("omits missing and malformed Payload versions instead of assuming a live page is current", async () => {
    seedHeads();
    const req = await makeReq(url([LIVE, OLDER, LINKED].join(",")), "GET");
    req.payload.findVersions = latestVersions().mockResolvedValueOnce({
      docs: [
        { id: V_LIVE, parent: LIVE },
        { id: V_LINKED, parent: LINKED, updatedAt: "invalid" },
      ],
    });
    const response = await webStudioPagePublicationEndpoint.handler(req);
    await expect(response.json()).resolves.toEqual({
      states: {},
      visibility: {},
    });
  });

  it("answers the editor's state for every page the editor may read, and none for a page it may not", async () => {
    const filters = seedHeads();
    const findVersions = latestVersions();
    const ids = [LIVE, OLDER, LINKED, PULLED, NEVER, HIDDEN];
    const req = await makeReq(url(ids.join(",").toUpperCase()), "GET");
    req.payload.findVersions = findVersions;

    const res = await webStudioPagePublicationEndpoint.handler(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    await expect(res.json()).resolves.toEqual({
      states: {
        [LIVE]: "public",
        [OLDER]: "older_version_public",
        [LINKED]: "shared_by_link",
        [PULLED]: "withdrawn",
        [NEVER]: "editors_only",
      },
      visibility: { [LIVE]: "shown", [OLDER]: "shown", [LINKED]: "shown" },
    });
    expect(filters.site_release_heads).toBe(
      "doc_id,status,path,release_id,withdrawal_cause",
    );
    expect(findVersions).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: "pages",
        overrideAccess: false,
        req,
        where: {
          and: [
            { parent: { in: ids } },
            { latest: { equals: true } },
            { "version.tenant": { equals: TENANT } },
          ],
        },
      }),
    );
  });

  it("adds what visitors get of each live page, and says it is unchecked when that alone fails", async () => {
    seedHeads();
    mocks.rpc.mockResolvedValueOnce({
      data: [
        stands(R_LIVE, { served: false }),
        stands(R_OLDER, { fund_unavailable: true }),
      ],
      error: null,
    });

    const ask = async () => {
      const req = await makeReq(url([LIVE, OLDER, LINKED].join(",")), "GET");
      req.payload.findVersions = latestVersions();
      const response = await webStudioPagePublicationEndpoint.handler(req);
      expect(response.status).toBe(200);

      return z.looseObject({}).parse(await response.json());
    };

    const states = {
      [LIVE]: "public",
      [OLDER]: "older_version_public",
      [LINKED]: "shared_by_link",
    };

    await expect(ask()).resolves.toMatchObject({
      states,
      visibility: {
        [LIVE]: "not_shown",
        [OLDER]: "giving_off",
        [LINKED]: "unchecked",
      },
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(
      "web_studio_release_standing",
      { p_tenant_id: TENANT, p_release_ids: [R_LIVE, R_OLDER, R_LINKED] },
    );

    mocks.rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await expect(ask()).resolves.toMatchObject({
      states,
      visibility: {
        [LIVE]: "unchecked",
        [OLDER]: "unchecked",
        [LINKED]: "unchecked",
      },
    });
  });

  it("refuses a missing, malformed or oversized ID list before reading anything", async () => {
    for (const ids of [
      "",
      "not-a-uuid",
      Array.from({ length: 101 }, () => randomUUID()).join(","),
    ]) {
      const res = await webStudioPagePublicationEndpoint.handler(
        await makeReq(url(ids), "GET"),
      );

      expect(res.status).toBe(400);
    }

    expect(mocks.open).not.toHaveBeenCalled();
  });

  it("answers 503, never a guessed state, without a Core session or when either read fails", async () => {
    mocks.open.mockResolvedValueOnce(null);
    const noSession = await makeReq(url(LIVE), "GET");
    expect(
      (await webStudioPagePublicationEndpoint.handler(noSession)).status,
    ).toBe(503);
    expect(readWebStudioRefusal(noSession)).toBeNull();

    seedHeads();
    const versionsDown = await makeReq(url(LIVE), "GET");
    vi.spyOn(versionsDown.payload, "findVersions").mockRejectedValue(
      new Error("down"),
    );
    expect(
      (await webStudioPagePublicationEndpoint.handler(versionsDown)).status,
    ).toBe(503);

    mocks.from.mockResolvedValue({ data: null, error: { message: "refused" } });
    const headsDown = await makeReq(url(LIVE), "GET");
    headsDown.payload.findVersions = latestVersions();
    expect(
      (await webStudioPagePublicationEndpoint.handler(headsDown)).status,
    ).toBe(503);
  });
});
