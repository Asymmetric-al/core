import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";

import { createRequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import { readMediaVariant } from "@asym/api/storage/media-store";
import { getMedia } from "@asym/api/media/route";
import { NextRequest } from "next/server";
import sharp from "sharp";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  buildMediaMasterKey,
  buildMediaVariantKey,
  MEDIA_VARIANT_NAMES,
  MEDIA_VARIANT_WIDTHS,
} from "../../../../../packages/api/src/storage/media-constants";

import type { AuthenticatedContext, getAuthContext } from "@asym/auth/context";

interface MediaState {
  row: ReturnType<typeof makeContainedRow> | null;
  streamDownloads: string[];
  objects: Record<string, Uint8Array>;
}

const media: MediaState = { row: null, streamDownloads: [], objects: {} };

const state = {
  ...media,
  createRequestSessionClient: vi.fn(createRequestSessionClient),
  sessionGetUser: vi.fn<() => string>(),
  getAuthContext: vi.fn<typeof getAuthContext>(),
  anonymousRpc: vi.fn<
    () => {
      abortSignal: () => Promise<{
        data: { tenant_id: string }[];
        error: null;
      }>;
    }
  >(),
};

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-media");
});

const mediaGet = (
  request: NextRequest,
  context: Parameters<typeof getMedia>[1],
) =>
  getMedia(request, context, {
    readVariant: readMediaVariant,
    readAuth: state.getAuthContext,
    openSession: state.createRequestSessionClient,
  });

let staffAccess: { tenant_id: string; assignment_id: string } | undefined;

const transport = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-media");
  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname, searchParams } = url;
    const auth = call.headers.get("authorization");

    if (url.origin !== "http://127.0.0.1:54321") {
      throw new Error(`Unexpected media destination ${url}`);
    }

    if (auth === "Bearer staff-reader" && staffAccess) {
      if (
        call.method === "GET" &&
        pathname === "/auth/v1/user" &&
        !url.search
      ) {
        return Response.json({ id: state.sessionGetUser() });
      }

      if (
        call.method === "POST" &&
        !url.search &&
        (pathname === "/rest/v1/rpc/resolve_staff_media_access" ||
          pathname === "/rest/v1/rpc/resolve_signed_in_media_access")
      ) {
        assert.deepEqual(await call.json(), { p_asset_id: state.row?.id });

        return Response.json(
          pathname.endsWith("resolve_staff_media_access")
            ? [staffAccess]
            : false,
        );
      }
    }

    if (
      call.method === "POST" &&
      pathname === "/rest/v1/rpc/admit_public_media" &&
      auth === "Bearer test-anon-key" &&
      !url.search
    ) {
      const args = z
        .strictObject({
          p_asset_id: z.guid(),
          p_host: z.literal("hope.example.org"),
        })
        .parse(await call.json());

      if (args.p_asset_id !== state.row?.id) {
        throw new Error("Wrong asset");
      }

      const { data } = await state.anonymousRpc().abortSignal();

      return Response.json(data);
    }

    if (call.method === "GET" && auth === "Bearer fixture-media") {
      if (
        pathname === "/rest/v1/media_assets" &&
        searchParams.get("select") === "*" &&
        searchParams.get("id") === `eq.${state.row?.id}` &&
        searchParams.get("tenant_id") === `eq.${state.row?.tenant_id}`
      ) {
        return Response.json(state.row ? [structuredClone(state.row)] : []);
      }

      const prefix = "/storage/v1/object/cms-media/";

      if (pathname.startsWith(prefix) && !url.search) {
        const key = pathname.slice(prefix.length);
        state.streamDownloads.push(key);
        const bytes = state.objects[key];

        if (!bytes) {
          throw new Error("must not download");
        }

        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
        );
      }
    }

    throw new Error(`Unexpected media request ${call.method} ${url}`);
  });
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  staffAccess = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});

function makeStaffAuth(
  tenantId: string,
  assignmentId: string,
): AuthenticatedContext {
  const userId = randomUUID();

  return {
    userId,
    email: "staff@example.test",
    tenantId,
    role: "admin",
    profileId: randomUUID(),
    isAuthenticated: true,
    memberships: [
      {
        tenantId,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: {
      assignmentId,
      userId,
      tenantId,
      revision: "rev-1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
    },
  };
}

function makeContainedRow(tenantId: string, assetId: string) {
  const hash = createHash("sha256").update(`route-${assetId}`).digest("hex");

  const variants: Record<
    string,
    {
      key: string;
      width: number;
      height: number;
      byte_size: number;
      mime_type: string;
    }
  > = {};

  for (const name of MEDIA_VARIANT_NAMES) {
    variants[name] = {
      key: buildMediaVariantKey(tenantId, hash, name),
      width: MEDIA_VARIANT_WIDTHS[name],
      height: 240,
      byte_size: 4,
      mime_type: "image/jpeg",
    };
  }

  const now = new Date().toISOString();

  return {
    id: assetId,
    tenant_id: tenantId,
    status: "contained",
    declared_byte_size: 4,
    declared_mime_type: "image/jpeg",
    mime_type: "image/jpeg",
    content_hash: hash,
    master_key: buildMediaMasterKey(tenantId, hash),
    variants,
    byte_size: 4,
    width: 1600,
    height: 1200,
    created_by: randomUUID(),
    created_at: now,
    updated_at: now,
    deleted_at: null,
    purge_after: null,
  };
}

describe("AL-2680 R6: GET /api/media/[assetId] with real media-store on a contained row", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();

  beforeEach(() => {
    vi.clearAllMocks();
    state.streamDownloads = [];
    state.row = makeContainedRow(tenantA, assetId);
    const authA = makeStaffAuth(tenantA, assignmentA);
    staffAccess = { tenant_id: tenantA, assignment_id: assignmentA };
    state.sessionGetUser.mockReturnValue(authA.userId);
    state.getAuthContext.mockResolvedValue(authA);
  });

  it("returns 404 with private no-cache and zero bytes (never 500) for default/master and every variant when containment races before readMediaVariant", async () => {
    for (const suffix of [
      "",
      ...MEDIA_VARIANT_NAMES.map((variant) => `?variant=${variant}`),
    ]) {
      const response = await mediaGet(
        new NextRequest(`http://localhost:3000/api/media/${assetId}${suffix}`, {
          headers: { authorization: "Bearer staff-reader" },
        }),
        { params: Promise.resolve({ assetId }) },
      );

      expect(response.status, suffix || "default").toBe(404);
      await expect(response.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }

    expect(state.createRequestSessionClient).toHaveBeenCalledTimes(
      1 + MEDIA_VARIANT_NAMES.length,
    );
    expect(state.getAuthContext).toHaveBeenCalledTimes(
      1 + MEDIA_VARIANT_NAMES.length,
    );
    expect(
      transport.mock.calls
        .map(
          ([input]) =>
            new URL(input instanceof Request ? input.url : input).pathname,
        )
        .filter((path) => path === "/rest/v1/media_assets"),
    ).toHaveLength(1 + MEDIA_VARIANT_NAMES.length);
    expect(state.streamDownloads).toEqual([]);
  });
});

describe("AL-2680 WP7 4f part 1: GET /api/media/[assetId] on an organization's name, with the real media store", () => {
  const tenantA = randomUUID();
  const assetId = randomUUID();
  const host = "hope.example.org";

  const orgGet = (suffix = "", headers: Record<string, string> = {}) =>
    mediaGet(
      new NextRequest(`https://${host}/api/media/${assetId}${suffix}`, {
        headers: { host, ...headers },
      }),
      { params: Promise.resolve({ assetId }) },
    );

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
    state.streamDownloads = [];
    state.objects = {};
    state.anonymousRpc.mockReturnValue({
      abortSignal: () =>
        Promise.resolve({ data: [{ tenant_id: tenantA }], error: null }),
    });
  });

  it("answers 404 no-store with zero bytes and no download for an admitted asset whose custody is contained, and never reads a session", async () => {
    state.row = makeContainedRow(tenantA, assetId);

    for (const suffix of [
      "",
      ...MEDIA_VARIANT_NAMES.map((variant) => `?variant=${variant}`),
    ]) {
      const response = await orgGet(suffix);
      expect(response.status, suffix || "default").toBe(404);
      await expect(response.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("vary")).toBe("Host");
    }

    expect(state.streamDownloads).toEqual([]);
    expect(state.createRequestSessionClient).not.toHaveBeenCalled();
    expect(state.sessionGetUser).not.toHaveBeenCalled();
    expect(state.getAuthContext).not.toHaveBeenCalled();
  });

  it("answers 304 with the content-hash and variant ETag for a ready asset on a matching If-None-Match, without a download", async () => {
    const row = makeContainedRow(tenantA, assetId);
    state.row = { ...row, status: "ready" };
    const etag = `"${row.content_hash}-w960"`;

    const response = await orgGet("?variant=w960", { "if-none-match": etag });

    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe(etag);
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("vary")).toBe("Host");
    expect(state.streamDownloads).toEqual([]);
    expect(state.sessionGetUser).not.toHaveBeenCalled();
  });

  const narrowJpeg = sharp({
    create: { width: 700, height: 525, channels: 3, background: "#225577" },
  })
    .resize(320)
    .jpeg()
    .toBuffer();

  const narrowReadyRow = async () => {
    const bytes = await narrowJpeg;
    const row = makeContainedRow(tenantA, assetId);

    const { variants } = row;

    delete variants.w960;
    delete variants.w1600;
    const { w320 } = variants;
    assert.isDefined(w320);
    w320.width = 320;
    w320.byte_size = bytes.length;
    state.objects[w320.key] = bytes;

    return { ...row, status: "ready", width: 700, height: 525 };
  };

  it("serves an image narrower than 960 asked for w1600 or w960 with the widest variant the store made, under the same admission, validators and cache rules (B3)", async () => {
    const row = await narrowReadyRow();
    state.row = row;

    for (const suffix of ["?variant=w1600", "?variant=w960", "?variant=w320"]) {
      const response = await orgGet(suffix);
      expect(response.status, suffix).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        await narrowJpeg,
      );
      expect(response.headers.get("etag")).toBe(`"${row.content_hash}-w320"`);
      expect(response.headers.get("content-length")).toBe(
        String((await narrowJpeg).length),
      );
      expect(response.headers.get("content-type")).toBe("image/jpeg");
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(response.headers.get("vary")).toBe("Host");
    }

    const revalidated = await orgGet("?variant=w1600", {
      "if-none-match": `"${row.content_hash}-w320"`,
    });

    expect(revalidated.status).toBe(304);
    expect(state.anonymousRpc).toHaveBeenCalledTimes(4);
    expect(state.sessionGetUser).not.toHaveBeenCalled();
  });

  it("chooses w960 over w320 when both exist for a w1600 request", async () => {
    const row = makeContainedRow(tenantA, assetId);
    delete row.variants.w1600;

    const bytes = await sharp({
      create: { width: 960, height: 720, channels: 3, background: "#335577" },
    })
      .jpeg()
      .toBuffer();

    const { w960 } = row.variants;
    assert.isDefined(w960);
    w960.byte_size = bytes.length;
    state.objects[w960.key] = bytes;
    state.row = { ...row, status: "ready", width: 1100 };
    const response = await orgGet("?variant=w1600");
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe(`"${row.content_hash}-w960"`);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it("refuses the same narrow image asked for w1600 once staff contain it, and an unknown variant before anything is read (B3)", async () => {
    state.row = { ...(await narrowReadyRow()), status: "contained" };
    const contained = await orgGet("?variant=w1600");
    expect(contained.status).toBe(404);
    await expect(contained.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );
    expect(contained.headers.get("cache-control")).toBe("no-store");

    state.row = await narrowReadyRow();
    const unknown = await orgGet("?variant=w2400");
    expect(unknown.status).toBe(404);
    expect(state.anonymousRpc).toHaveBeenCalledOnce();
    expect(state.streamDownloads).toEqual([]);
  });

  it("refuses a previously served image on the next request after its only use is withdrawn and after containment, even with its old ETag; a served image is private, no-cache and a refusal no-store (B1)", async () => {
    const row = await narrowReadyRow();
    state.row = row;
    const etag = `"${row.content_hash}-w320"`;

    const revalidationHeaders: Record<string, string>[] = [
      {},
      { "if-none-match": etag },
    ];

    const served = await orgGet("?variant=w320");
    expect(served.status).toBe(200);
    expect(served.headers.get("cache-control")).toBe("private, no-cache");

    state.anonymousRpc.mockReturnValue({
      abortSignal: () => Promise.resolve({ data: [], error: null }),
    });

    for (const headers of revalidationHeaders) {
      const withdrawn = await orgGet("?variant=w320", headers);
      expect(withdrawn.status).toBe(404);
      expect(withdrawn.headers.get("cache-control")).toBe("no-store");
      expect(withdrawn.headers.get("etag")).toBeNull();
      await expect(withdrawn.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );
    }

    state.anonymousRpc.mockReturnValue({
      abortSignal: () =>
        Promise.resolve({ data: [{ tenant_id: tenantA }], error: null }),
    });
    state.row = { ...row, status: "contained" };

    for (const headers of revalidationHeaders) {
      const contained = await orgGet("?variant=w320", headers);
      expect(contained.status).toBe(404);
      expect(contained.headers.get("cache-control")).toBe("no-store");
      expect(contained.headers.get("etag")).toBeNull();
    }

    expect(state.streamDownloads).toHaveLength(1);
  });
});
