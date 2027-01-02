import { randomUUID } from "node:crypto";

import {
  GET as reachDefaultGet,
  PUT as reachDefaultPut,
} from "@asym/api/admin/publication-reach-default";
import { POST as containMediaPost } from "@asym/api/cms/media/contain";
import { POST as deleteMediaPost } from "@asym/api/cms/media/delete";
import { fulfilSitePublish } from "@asym/api/cms/publish/fulfil";

import { NextRequest } from "next/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  administrator,
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
});

afterAll(() => vi.unstubAllEnvs());

type Answer = { data: unknown; error: unknown };

const mocks = {
  adminRpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  sessionRpc: vi.fn<(name: string, args: unknown) => Promise<Answer>>(),
  sessionFrom: vi.fn<(table: string) => Promise<Answer>>(),
};

const tenantA = randomUUID();
const userA = randomUUID();
const assignmentA = randomUUID();
const assetA = randomUUID();
const siteA = randomUUID();
const intentA = randomUUID();
const pageDocA = randomUUID();
const pageVersionA = randomUUID();
const releaseA = randomUUID();

const publisher = {
  ...administrator,
  tenantId: tenantA,
  userId: userA,
  assignmentId: assignmentA,
  staffRole: "development",
  isTenantAdmin: false,
  email: "staff@example.test",
} as const;

let staff: typeof administrator = publisher;

async function answer(result: Promise<Answer>) {
  const { data, error } = await result;

  return Response.json(error ?? data, { status: error === null ? 200 : 400 });
}

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected publish host");
  }

  if (request.headers.get("authorization") === "Bearer offline-admin") {
    if (
      url.pathname !== "/rest/v1/rpc/fulfil_site_publish" ||
      request.method !== "POST"
    ) {
      throw new Error("Unexpected publication command");
    }

    return await answer(
      mocks.adminRpc("fulfil_site_publish", await request.json()),
    );
  }

  return await callerFetch(
    staff,
    async (target, call) => {
      if (
        call.method === "GET" &&
        target.pathname === "/rest/v1/publication_reach_defaults"
      ) {
        if (target.searchParams.get("tenant_id") !== `eq.${tenantA}`) {
          throw new Error("Unexpected publication tenant");
        }

        return await answer(mocks.sessionFrom("publication_reach_defaults"));
      }

      if (
        call.method !== "POST" ||
        ![
          "/rest/v1/rpc/contain_media_asset",
          "/rest/v1/rpc/delete_media_asset",
          "/rest/v1/rpc/set_publication_reach_default",
        ].includes(target.pathname)
      ) {
        throw new Error("Unexpected media call");
      }

      return await answer(
        mocks.sessionRpc(
          target.pathname.slice("/rest/v1/rpc/".length),
          await call.json(),
        ),
      );
    },
    "test-jwt-token",
  )(request);
});

function jsonReq(
  url: string,
  method: "GET" | "POST" | "PUT",
  body?: unknown,
): NextRequest {
  if (body === undefined) {
    return new NextRequest(url, {
      method,
      headers: { ...callerHeaders(staff, "test-jwt-token") },
    });
  }

  return new NextRequest(url, {
    method,
    headers: {
      ...callerHeaders(staff, "test-jwt-token"),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  staff = publisher;
  vi.stubGlobal("fetch", transport);

  return () => {
    vi.unstubAllGlobals();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  };
});

describe("AL-2680 publish API routes & fulfilment", () => {
  it("fulfilSitePublish calls only fulfil_site_publish via admin client and normalizes UUIDs", async () => {
    mocks.adminRpc.mockResolvedValueOnce({
      data: {
        tenant_id: tenantA,
        intent_id: intentA,
        site_id: siteA,
        page_release_id: releaseA,
        navigation_release_id: null,
        page_head_revision: 1,
        navigation_head_revision: null,
        reach: "listed",
        path: "/about",
        already_fulfilled: false,
      },
      error: null,
    });

    const result = await fulfilSitePublish({
      intentId: intentA.toUpperCase(),
      pageDocId: pageDocA.toUpperCase(),
      pageVersionId: pageVersionA.toUpperCase(),
      pageSlug: "about",
      pageBody: { title: "About", blocks: [] },
      pageMediaAssetIds: [assetA.toUpperCase()],
      pageReferencedWorkerIds: [],
      pageReferencedFundIds: [],
      navigationDocId: null,
      navigationUpdatedAt: null,
      navigationBody: null,
      contentDigest: "a".repeat(64),
    });

    expect(mocks.adminRpc).toHaveBeenCalledExactlyOnceWith(
      "fulfil_site_publish",
      {
        p_intent_id: intentA.toLowerCase(),
        p_page_doc_id: pageDocA.toLowerCase(),
        p_page_version_id: pageVersionA.toLowerCase(),
        p_page_slug: "about",
        p_page_body: { title: "About", blocks: [] },
        p_page_media_asset_ids: [assetA.toLowerCase()],
        p_page_referenced_worker_ids: [],
        p_page_referenced_fund_ids: [],
        p_navigation_doc_id: null,
        p_navigation_updated_at: null,
        p_navigation_body: null,
        p_content_digest: "a".repeat(64),
        p_navigation_referenced_worker_ids: [],
        p_navigation_referenced_fund_ids: [],
        p_page_referenced_page_paths: [],
        p_navigation_referenced_page_paths: [],
        p_page_version_updated_at: null,
      },
    );
    expect(result).toEqual({
      tenantId: tenantA,
      intentId: intentA,
      siteId: siteA,
      pageReleaseId: releaseA,
      navigationReleaseId: null,
      pageHeadRevision: 1,
      navigationHeadRevision: null,
      reach: "listed",
      path: "/about",
      code: "published",
      alreadyFulfilled: false,
    });
  });

  it("returns the first release on replay and never calls a malformed receipt a publication", async () => {
    const choice = {
      intentId: intentA,
      pageDocId: pageDocA,
      pageVersionId: pageVersionA,
      pageSlug: "about",
      pageBody: { title: "About", blocks: [] },
      pageMediaAssetIds: [],
      pageReferencedWorkerIds: [],
      pageReferencedFundIds: [],
      navigationDocId: null,
      navigationUpdatedAt: null,
      navigationBody: null,
      contentDigest: "a".repeat(64),
    };

    const receipt = {
      tenant_id: tenantA,
      site_id: siteA,
      intent_id: intentA,
      reach: "listed",
      page_release_id: releaseA,
      navigation_release_id: null,
      already_fulfilled: true,
    };

    mocks.adminRpc.mockResolvedValueOnce({ data: receipt, error: null });
    await expect(fulfilSitePublish(choice)).resolves.toMatchObject({
      code: "replay",
      alreadyFulfilled: true,
      pageReleaseId: releaseA,
      intentId: intentA,
    });

    for (const data of [
      null,
      { ...receipt, already_fulfilled: "false" },
      { ...receipt, page_release_id: null },
      { ...receipt, page_release_id: "invalid" },
      { ...receipt, tenant_id: "invalid" },
      { ...receipt, site_id: "invalid" },
      { ...receipt, intent_id: randomUUID() },
    ]) {
      mocks.adminRpc.mockResolvedValueOnce({ data, error: null });
      await expect(fulfilSitePublish(choice)).rejects.toMatchObject({
        code: "outcome_unknown",
      });
    }
  });

  it.each([
    ...["40P01", "57014", "P0001", "42883"].map((code) => ({
      code,
      hint: null,
      expected: {
        status: 503,
        code: "busy",
        message: "Nothing was published. Try again.",
      },
    })),
    {
      code: "08006",
      hint: null,
      expected: { status: 503, code: "outcome_unknown" },
    },
    {
      code: "55006",
      hint: null,
      expected: { status: 409, code: "busy" },
    },
    {
      code: "55P03",
      hint: null,
      expected: {
        status: 503,
        code: "busy",
        message:
          "Somebody else is publishing on this website or changing a worker's record. Nothing was published. Try again.",
      },
    },
    {
      code: "22023",
      hint: "intent_pair_mismatch",
      expected: { status: 400, code: "stale" },
    },
    {
      code: "40001",
      hint: "head_cas_conflict",
      expected: { status: 409, code: "live_release_changed" },
    },
    {
      code: "22023",
      hint: "intent_expired",
      expected: { status: 400, code: "intent_expired" },
    },
    {
      code: "42501",
      hint: null,
      expected: {
        status: 403,
        code: "revoked",
        message: "This website or your access changed.",
      },
    },
    {
      code: "P0002",
      hint: null,
      expected: { status: 404, code: "not_found" },
    },
    {
      code: "22023",
      hint: "invalid_page_path",
      expected: { status: 409, code: "live_release_changed" },
    },
  ])(
    "explains a publication that waited or moved ($code, $hint)",
    async ({ code, hint, expected }) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});

      const unexpected = ["P0001", "42883", "08006"].includes(code);

      mocks.adminRpc.mockResolvedValueOnce({
        data: null,
        error: { code, hint, message: "Interrupted" },
      });
      await expect(
        fulfilSitePublish({
          intentId: intentA,
          pageDocId: pageDocA,
          pageVersionId: pageVersionA,
          pageSlug: "about",
          pageBody: { title: "About", blocks: [] },
          pageMediaAssetIds: [],
          pageReferencedWorkerIds: [],
          pageReferencedFundIds: [],
          navigationDocId: null,
          navigationUpdatedAt: null,
          navigationBody: null,
          contentDigest: "a".repeat(64),
        }),
      ).rejects.toMatchObject(expected);

      const calls = logged.mock.calls.filter(
        ([message]) => message === "[cms.publish.fulfil] Request failed",
      );

      logged.mockRestore();
      expect(calls).toHaveLength(unexpected ? 1 : 0);
    },
  );

  it.each([undefined, randomUUID()])(
    "identifies the picture and any child that stopped a publication (%s)",
    async (child) => {
      mocks.adminRpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "42501",
          message: "consent",
          hint: "picture_not_allowed",
          details: child ? `${assetA}:${child}` : assetA,
        },
      });

      await expect(
        fulfilSitePublish({
          intentId: intentA,
          pageDocId: pageDocA,
          pageVersionId: pageVersionA,
          pageSlug: "about",
          pageBody: { title: "About", blocks: [] },
          pageMediaAssetIds: [assetA],
          pageReferencedWorkerIds: [],
          pageReferencedFundIds: [],
          navigationDocId: null,
          navigationUpdatedAt: null,
          navigationBody: null,
          contentDigest: "a".repeat(64),
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: "picture_not_allowed",
        assetId: assetA,
        pageId: child,
        reason: "consent",
      });
    },
  );

  it("fulfilSitePublish maps SQLSTATE codes to 403, 400, 404, 409 and unknown failures to 503", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const cases: [string | undefined, number][] = [
      ["42501", 403],
      ["22023", 400],
      ["22004", 400],
      ["P0002", 404],
      ["40001", 409],
      ["23505", 409],
      ["08006", 503],
      [undefined, 503],
    ];

    for (const [code, expectedStatus] of cases) {
      mocks.adminRpc.mockResolvedValueOnce({
        data: null,
        error: { code, message: "Private draft title", details: "Worker Name" },
      });
      await expect(
        fulfilSitePublish({
          intentId: intentA,
          pageDocId: pageDocA,
          pageVersionId: pageVersionA,
          pageSlug: "about",
          pageBody: { title: "About", blocks: [] },
          pageMediaAssetIds: [],
          pageReferencedWorkerIds: [],
          pageReferencedFundIds: [],
          navigationDocId: null,
          navigationUpdatedAt: null,
          navigationBody: null,
          contentDigest: "a".repeat(64),
        }),
      ).rejects.toMatchObject(
        expectedStatus === 503
          ? { status: expectedStatus, code: "outcome_unknown" }
          : { status: expectedStatus },
      );
    }

    expect(logged).toHaveBeenCalledWith(
      "[cms.publish.fulfil] Request failed",
      expect.objectContaining({ operation: "cms.publish.fulfil" }),
    );
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(
      /Private draft title|Worker Name/,
    );
    logged.mockRestore();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.resetModules();

    const { fulfilSitePublish: unconfigured } =
      await import("@asym/api/cms/publish/fulfil");

    await expect(
      unconfigured({
        intentId: intentA,
        pageDocId: pageDocA,
        pageVersionId: pageVersionA,
        pageSlug: "about",
        pageBody: { title: "About", blocks: [] },
        pageMediaAssetIds: [],
        pageReferencedWorkerIds: [],
        pageReferencedFundIds: [],
        navigationDocId: null,
        navigationUpdatedAt: null,
        navigationBody: null,
        contentDigest: "a".repeat(64),
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("media delete maps SQLSTATE 55006 (live use) to 409", async () => {
    mocks.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "55006",
        message: "media_delete: media asset is in live use",
      },
    });

    const res = await deleteMediaPost(
      jsonReq("http://localhost:3001/api/cms/media/delete", "POST", {
        assetId: assetA,
      }),
    );

    expect(res.status).toBe(409);
  });

  it("media contain requires web_studio.publish, rejects invisible reasons, and calls contain_media_asset", async () => {
    staff = { ...publisher, staffRole: "finance" };

    const forbidden = await containMediaPost(
      jsonReq("http://localhost:3001/api/cms/media/contain", "POST", {
        assetId: assetA,
        reason: "Safety removal",
      }),
    );

    expect(forbidden.status).toBe(403);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();

    staff = publisher;

    const blankReason = await containMediaPost(
      jsonReq("http://localhost:3001/api/cms/media/contain", "POST", {
        assetId: assetA,
        reason: "   \u200B\uFEFF   ",
      }),
    );

    expect(blankReason.status).toBe(400);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();

    const containedAt = "2026-12-01T08:00:00.000Z";
    mocks.sessionRpc.mockResolvedValueOnce({
      data: {
        asset_id: assetA,
        tenant_id: tenantA,
        status: "contained",
        contained_at: containedAt,
      },
      error: null,
    });

    const ok = await containMediaPost(
      jsonReq("http://localhost:3001/api/cms/media/contain", "POST", {
        assetId: assetA.toUpperCase(),
        reason: "Field photo safety containment",
      }),
    );

    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    await expect(ok.json()).resolves.toEqual({
      assetId: assetA,
      status: "contained",
      containedAt,
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith("contain_media_asset", {
      p_tenant_id: tenantA,
      p_asset_id: assetA.toLowerCase(),
      p_reason: "Field photo safety containment",
    });

    mocks.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "Media asset not found" },
    });

    const missing = await containMediaPost(
      jsonReq("http://localhost:3001/api/cms/media/contain", "POST", {
        assetId: assetA,
        reason: "Field photo safety containment",
      }),
    );

    expect(missing.status).toBe(404);
  });

  it("publication reach default GET reads session table with no-store and PUT requires safety.restrict_publication and reason", async () => {
    staff = { ...publisher, isTenantAdmin: true };
    mocks.sessionFrom.mockResolvedValueOnce({
      data: {
        default_reach: "link_only",
        reason: "Sensitive region organization",
        set_at: "2026-12-01T07:00:00.000Z",
      },
      error: null,
    });

    const getRes = await reachDefaultGet(
      jsonReq(
        "http://localhost:3001/api/admin/publication-reach-default",
        "GET",
      ),
    );

    expect(getRes.status).toBe(200);
    expect(getRes.headers.get("cache-control")).toBe("private, no-store");
    await expect(getRes.json()).resolves.toEqual({
      defaultReach: "link_only",
      reason: "Sensitive region organization",
      setAt: "2026-12-01T07:00:00.000Z",
    });
    expect(mocks.sessionFrom).toHaveBeenCalledWith(
      "publication_reach_defaults",
    );

    staff = publisher;

    const noCap = await reachDefaultPut(
      jsonReq(
        "http://localhost:3001/api/admin/publication-reach-default",
        "PUT",
        {
          defaultReach: "listed",
          reason: "Public organization default",
        },
      ),
    );

    expect(noCap.status).toBe(403);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();

    staff = { ...publisher, isTenantAdmin: true };

    const badReason = await reachDefaultPut(
      jsonReq(
        "http://localhost:3001/api/admin/publication-reach-default",
        "PUT",
        {
          defaultReach: "listed",
          reason: "\u200B  ",
        },
      ),
    );

    expect(badReason.status).toBe(400);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();

    const setAt = "2026-12-01T08:15:00.000Z";
    mocks.sessionRpc.mockResolvedValueOnce({
      data: {
        tenant_id: tenantA,
        default_reach: "listed",
        set_at: setAt,
      },
      error: null,
    });

    const putRes = await reachDefaultPut(
      jsonReq(
        "http://localhost:3001/api/admin/publication-reach-default",
        "PUT",
        {
          defaultReach: "listed",
          reason: "Public organization default",
        },
      ),
    );

    expect(putRes.status).toBe(200);
    expect(putRes.headers.get("cache-control")).toBe("private, no-store");
    await expect(putRes.json()).resolves.toEqual({
      defaultReach: "listed",
      setAt,
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "set_publication_reach_default",
      {
        p_tenant_id: tenantA,
        p_default_reach: "listed",
        p_reason: "Public organization default",
      },
    );
  });
});
