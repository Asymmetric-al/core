import { SupabaseClient } from "../../../../../packages/database/node_modules/@supabase/supabase-js/dist/index.cjs";
import "../../../helpers/isolated-next-config";
import { stubSupabasePublicEnv } from "../../../helpers/supabase-public-env";
import { hasContextCapability } from "@asym/auth/context";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { createRequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import { randomUUID } from "node:crypto";

import { createDeleteMediaPost } from "@asym/api/cms/media/delete";
import { createFinalizeMediaPost } from "@asym/api/cms/media/finalize";
import { createStartMediaPost } from "@asym/api/cms/media/start";
import { runWithOwnMediaUploads } from "@asym/api/media/own-upload";
import { getMedia, runWithMediaReads } from "@asym/api/media/route";
import { ApiHttpError } from "@asym/api/shared/http-errors";
import { SessionUnavailableError } from "@asym/auth/provider-answer";
import {
  AuthApiError,
  AuthUnknownError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
} from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { applyProxyForwardedHeaders } from "../../../helpers/proxy-forwarded-request";
import {
  afterEach,
  aroundEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";

type MediaOperations = typeof import("@asym/api/storage/media-store");

type Rpc = (
  name: string,
  args: unknown,
) => Promise<{ data: unknown; error: unknown }>;

type UserAnswer = {
  data: { user: { id: string } | null };
  error: Error | null;
};

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn<typeof import("@asym/auth/context").getAuthContext>(),
  createRequestSessionClient: vi.fn<typeof createRequestSessionClient>(),
  issueSignedUpload: vi.fn<MediaOperations["issueSignedUpload"]>(),
  finalizeMediaUpload: vi.fn<MediaOperations["finalizeMediaUpload"]>(),
  readMediaVariant: vi.fn<MediaOperations["readMediaVariant"]>(),
  readPublicMediaVariant: vi.fn<MediaOperations["readPublicMediaVariant"]>(),
  readRestrictedMediaVariant:
    vi.fn<MediaOperations["readRestrictedMediaVariant"]>(),
  createAnonymousClient: vi.fn(),
  anonymousRpc: vi.fn(),
  anonymousAbort: vi.fn(),
  sessionGetUser: vi.fn<(jwt?: string) => Promise<UserAnswer>>(),
  sessionRpc: vi.fn<Rpc>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Exercise anonymous client initialization failure and RPC construction failure before any public media request can be sent.
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/supabase-js")>();

  return {
    ...actual,
    createClient: mocks.createAnonymousClient.mockImplementation(
      actual.createClient,
    ),
  };
});

const startMediaPost = createStartMediaPost(
  mocks.getAuthContext,
  mocks.issueSignedUpload,
);

const finalizeMediaPost = createFinalizeMediaPost(
  mocks.getAuthContext,
  mocks.finalizeMediaUpload,
);

const deleteMediaPost = createDeleteMediaPost(mocks.getAuthContext);

function mediaGet(
  request: NextRequest,
  context: Parameters<typeof getMedia>[1],
) {
  return getMedia(request, context, {
    readAuth: mocks.getAuthContext,
    openSession: mocks.createRequestSessionClient,
    readVariant: mocks.readMediaVariant,
  });
}

const supabaseUrl = "http://127.0.0.1:54321";
const supabaseKey = "test-anon-key";
let caller: AuthenticatedContext | undefined;

const commands = new Set([
  "start_cms_media_upload",
  "cms_media_uploads",
  "delete_media_asset",
  "start_own_media_upload",
  "admit_own_media_finalize",
  "admit_worker_restricted_photo",
  "resolve_staff_media_access",
  "resolve_signed_in_media_access",
  "resolve_signed_in_media_tenant",
]);

async function respondToRpc(request: Request, rpc: Rpc) {
  const url = new URL(request.url);
  const command = url.pathname.split("/").at(-1);

  if (
    !command ||
    !commands.has(command) ||
    url.pathname !== `/rest/v1/rpc/${command}` ||
    url.search ||
    request.method !== "POST"
  ) {
    throw new Error(`Unexpected media operation: ${url.pathname}`);
  }

  const args: unknown = await request.json();
  const { data, error } = await rpc(command, args);

  return error === null
    ? Response.json(data)
    : Response.json(error, { status: 400 });
}

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const { pathname, searchParams } = url;

  if (
    url.origin !== supabaseUrl ||
    request.headers.get("apikey") !== supabaseKey
  ) {
    throw new Error("Unexpected media origin or API key");
  }

  const authorization = request.headers.get("authorization");

  if (
    authorization !== "Bearer test-jwt-token" &&
    authorization !== "Bearer staff-jwt" &&
    authorization !== "Bearer non-staff-jwt"
  ) {
    throw new Error("Unexpected media caller");
  }

  if (request.method === "GET" && pathname === "/auth/v1/user" && !url.search) {
    if (!caller) {
      throw new Error("Missing media caller");
    }

    return Response.json({ id: caller.userId, email: caller.email });
  }

  if (caller?.assignment) {
    const assignment = caller.assignment;

    if (
      request.method === "GET" &&
      pathname === "/rest/v1/profiles" &&
      searchParams.get("user_id") === `eq.${caller.userId}` &&
      searchParams.get("select") === "id"
    ) {
      return Response.json({ id: caller.profileId });
    }

    if (
      request.method === "POST" &&
      pathname === "/rest/v1/rpc/current_user_assignments" &&
      !url.search
    ) {
      return Response.json([
        {
          id: assignment.assignmentId,
          tenant_id: caller.tenantId,
          user_id: caller.userId,
          role: assignment.membershipRole,
          staff_role: assignment.staffRole,
          is_tenant_admin: false,
          updated_at: assignment.revision,
        },
      ]);
    }
  }

  const missionaryCommand =
    pathname === "/rest/v1/rpc/admit_own_media_finalize" ||
    pathname === "/rest/v1/rpc/start_own_media_upload";

  if (
    missionaryCommand &&
    (request.headers.get("x-asym-tenant") !== caller?.tenantId ||
      request.headers.get("x-asym-assignment") !==
        caller.assignment?.assignmentId)
  ) {
    throw new Error("Unexpected missionary media scope");
  }

  return await respondToRpc(request, mocks.sessionRpc);
});

const directRequests = vi.fn(async (request: Request, rpc: Rpc) => {
  if (new URL(request.url).origin !== "https://example.supabase.co") {
    throw new Error("Unexpected session destination");
  }

  return await respondToRpc(request, rpc);
});

function session(rpc: Rpc) {
  const client = createFakeSupabaseClient((input, init) =>
    directRequests(new Request(input, init), rpc),
  );

  vi.spyOn(client.auth, "getUser").mockImplementation(async (token) => {
    const { data, error } = await mocks.sessionGetUser(token);

    if (
      error instanceof AuthApiError ||
      error instanceof AuthUnknownError ||
      error instanceof AuthRetryableFetchError
    ) {
      return { data: { user: null }, error };
    }

    if (error) {
      throw error;
    }

    if (data.user === null) {
      return { data: { user: null }, error: new AuthSessionMissingError() };
    }

    return {
      data: {
        user: {
          id: data.user.id,
          app_metadata: {},
          user_metadata: {},
          aud: "authenticated",
          created_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    };
  });

  return client;
}

aroundEach(async (run) => {
  await runWithMediaReads(
    {
      readMediaVariant: mocks.readMediaVariant,
      readPublicMediaVariant: mocks.readPublicMediaVariant,
      readRestrictedMediaVariant: mocks.readRestrictedMediaVariant,
    },
    run,
  );
});

beforeEach(() => {
  caller = undefined;
  vi.stubGlobal("fetch", transport);
  mocks.createRequestSessionClient
    .mockReset()
    .mockImplementation(async () => session(mocks.sessionRpc));

  return stubSupabasePublicEnv(supabaseUrl, supabaseKey);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  for (const requests of [transport, directRequests]) {
    if (
      requests.mock.settledResults.some((answer) => answer.type !== "fulfilled")
    ) {
      throw new Error("Unexpected or rejected media request");
    }
  }
});

function readyAsset(id: string, tenantId: string) {
  return {
    id,
    tenantId,
    status: "ready" as const,
    declaredByteSize: 4096,
    declaredMimeType: "image/jpeg",
    mimeType: "image/jpeg" as const,
    contentHash: null,
    masterKey: null,
    variants: {},
    byteSize: 4096,
    width: null,
    height: null,
    createdBy: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    deletedAt: null,
    purgeAfter: null,
  };
}

function makeMemberAuth(
  tenantId: string,
  assignmentId: string,
  membershipRole: "donor" | "missionary",
): AuthenticatedContext {
  const userId = randomUUID();

  return {
    userId,
    email: `${membershipRole}@example.test`,
    tenantId,
    role: membershipRole,
    assignmentDenial: null,
    profileId: randomUUID(),
    isAuthenticated: true,
    memberships: [
      {
        tenantId,
        role: membershipRole,
        staffRole: null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId,
      userId,
      tenantId,
      revision: "rev-1",
      membershipRole,
      staffRole: null,
      isTenantAdmin: false,
    },
  };
}

function makeStaffAuth(
  tenantId: string,
  assignmentId: string,
  staffRole: "development" | null = "development",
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
        staffRole,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId,
      userId,
      tenantId,
      revision: "rev-1",
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: false,
    },
  };
}

describe("signed-in media GET route (/api/media/[assetId])", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 with zero bytes for an anonymous request without calling the definer", async () => {
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await mediaGet(
      new NextRequest(`http://localhost:3000/api/media/${assetId}`),
      { params: Promise.resolve({ assetId }) },
    );

    expect(response.status).toBe(401);
    await expect(response.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it("returns 404 with zero bytes when resolve_staff_media_access returns empty (unknown, unready, foreign or no capability)", async () => {
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: randomUUID() } },
      error: null,
    });
    mocks.sessionRpc.mockResolvedValue({ data: [], error: null });

    const response = await mediaGet(
      new NextRequest(`http://localhost:3000/api/media/${assetId}`),
      { params: Promise.resolve({ assetId }) },
    );

    expect(response.status).toBe(404);
    await expect(response.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "resolve_staff_media_access",
      { p_asset_id: assetId },
    );
    expect(mocks.getAuthContext).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it("admits with no scope headers and no Web Studio cookie, passing resolved tenant and assignment to getAuthContext and streaming bounded variant headers, and hands readMediaVariant the route's own session client rather than building another (AL-2910 fix round H4)", async () => {
    const authA = makeStaffAuth(tenantA, assignmentA);
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: authA.userId } },
      error: null,
    });
    mocks.sessionRpc.mockResolvedValue({
      data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
      error: null,
    });
    mocks.getAuthContext.mockResolvedValue(authA);
    const bytes = Buffer.from([1, 2, 3, 4]);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes.subarray(0, 2)));
        controller.enqueue(new Uint8Array(bytes.subarray(2)));
        controller.close();
      },
    });

    mocks.readMediaVariant.mockResolvedValue({
      notModified: false,
      stream,
      byteSize: bytes.byteLength,
      etag: '"abc123-w960"',
      mimeType: "image/webp",
      variant: "w960",
    });

    const req = new NextRequest(
      `http://localhost:3000/api/media/${assetId}?variant=w960`,
      {
        headers: {
          authorization: "Bearer test-jwt-token",
        },
      },
    );

    const response = await mediaGet(req, {
      params: Promise.resolve({ assetId }),
    });

    expect(mocks.sessionGetUser).toHaveBeenCalledWith("test-jwt-token");
    expect(mocks.getAuthContext).toHaveBeenCalledWith(req, {
      roleClass: "staff",
      expectedTenantId: tenantA,
      proposedAssignmentId: assignmentA,
    });
    expect(mocks.createRequestSessionClient).toHaveBeenCalledExactlyOnceWith(
      req,
      null,
    );

    const mockResult = mocks.createRequestSessionClient.mock.results[0];
    assert.isDefined(mockResult);

    if (mockResult.type !== "return") {
      throw new Error("Expected a request session client");
    }

    const routeClient = await mockResult.value;
    expect(mocks.readMediaVariant.mock.calls[0]?.[1].sessionClient).toBe(
      routeClient,
    );

    expect(mocks.readMediaVariant).toHaveBeenCalledWith(authA, {
      assetId,
      variant: "w960",
      ifNoneMatch: null,
      sessionClient: routeClient,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("cache-control")).not.toMatch(
      /public|immutable/i,
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("etag")).toBe('"abc123-w960"');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it("answers 304 Not Modified on matching If-None-Match after fresh admission and refuses unknown/original variants with 404", async () => {
    const authA = makeStaffAuth(tenantA, assignmentA);
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: authA.userId } },
      error: null,
    });
    mocks.sessionRpc.mockResolvedValue({
      data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
      error: null,
    });
    mocks.getAuthContext.mockResolvedValue(authA);
    mocks.readMediaVariant.mockResolvedValue({
      notModified: true,
      etag: '"abc123-w1600"',
      mimeType: "image/jpeg",
      variant: "w1600",
    });

    const cachedRes = await mediaGet(
      new NextRequest(`http://localhost:3000/api/media/${assetId}`, {
        headers: { "if-none-match": '"abc123-w1600"' },
      }),
      { params: Promise.resolve({ assetId }) },
    );

    expect(cachedRes.status).toBe(304);
    expect(cachedRes.headers.get("etag")).toBe('"abc123-w1600"');
    expect(cachedRes.headers.get("cache-control")).toBe("private, no-cache");
    expect(cachedRes.headers.get("x-content-type-options")).toBe("nosniff");

    const badVariantRes = await mediaGet(
      new NextRequest(
        `http://localhost:3000/api/media/${assetId}?variant=original`,
      ),
      { params: Promise.resolve({ assetId }) },
    );

    expect(badVariantRes.status).toBe(404);
    await expect(badVariantRes.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );
  });

  it("refuses with 404 when resolved context lacks web_studio.edit", async () => {
    const authNoCap = makeStaffAuth(tenantA, assignmentA, null);

    expect(hasContextCapability(authNoCap, "web_studio.edit")).toBe(false);
    expect(hasContextCapability(authNoCap, "contributions.view_detail")).toBe(
      true,
    );

    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: authNoCap.userId } },
      error: null,
    });
    mocks.sessionRpc.mockResolvedValue({
      data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
      error: null,
    });
    mocks.getAuthContext.mockResolvedValue(authNoCap);

    const response = await mediaGet(
      new NextRequest(`http://localhost:3000/api/media/${assetId}`),
      { params: Promise.resolve({ assetId }) },
    );

    expect(response.status).toBe(404);
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });
});

describe("JSON media command routes (/api/cms/media/{start,finalize,delete})", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();

  beforeEach(() => {
    vi.clearAllMocks();
    const authA = makeStaffAuth(tenantA, assignmentA);
    mocks.getAuthContext.mockResolvedValue(authA);
  });

  const intent = {
    operationId: randomUUID(),
    sha256: "a".repeat(64),
    byteSize: 4096,
    mimeType: "image/jpeg",
    details: { alt: "Photo", credit: null, folder: null },
  };

  const requestStart = (body: unknown = intent) =>
    new NextRequest("http://localhost:3001/api/cms/media/start", {
      method: "POST",
      headers: {
        authorization: "Bearer test-jwt-token",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  it.each([
    [
      { byteSize: 4096, mimeType: "image/jpeg" },
      409,
      "This page is out of date. Reload it, then choose the image again.",
    ],
    [{ ...intent, byteSize: 0 }, 400, "Check the image and its details."],
    [{ ...intent, operationId: null }, 400, "Check the image and its details."],
  ] as const)(
    "explains a rejected upload from an open tab (%j)",
    async (body, status, message) => {
      const response = await startMediaPost(requestStart(body));
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error: message });
      expect(mocks.sessionRpc).not.toHaveBeenCalled();
    },
  );

  it("treats blank optional details like an omitted credit or folder", async () => {
    mocks.sessionRpc.mockResolvedValueOnce({
      data: { outcome: "limit" },
      error: null,
    });
    await startMediaPost(
      requestStart({
        ...intent,
        details: { ...intent.details, credit: "", folder: "  " },
      }),
    );
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "start_cms_media_upload",
      expect.objectContaining({ p_details: intent.details }),
    );
  });

  it("binds one upload to the caller, file and details and checks the grant again after signing", async () => {
    mocks.sessionRpc
      .mockResolvedValueOnce({
        data: { ...intent, assetId, outcome: "created" },
        error: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            ...intent,
            assetId,
            status: "uploading",
            startedAt: new Date().toISOString(),
            resumeUntil: new Date(Date.now() + 60_000).toISOString(),
            registered: false,
            reason: null,
          },
        ],
        error: null,
      });

    mocks.issueSignedUpload.mockResolvedValue({
      assetId,
      stagingPath: `tmp/${tenantA}/${assetId}`,
      token: "signed-tok",
      signedUrl: "http://127.0.0.1:54321/storage/v1/upload/sign/cms-media/tmp",
    });

    const response = await startMediaPost(requestStart());
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      assetId,
      status: "uploading",
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith("start_cms_media_upload", {
      p_tenant_id: tenantA,
      p_operation_id: intent.operationId,
      p_byte_size: 4096,
      p_mime_type: intent.mimeType,
      p_sha256: intent.sha256,
      p_details: intent.details,
    });
    expect(mocks.issueSignedUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: tenantA }),
      { assetId },
    );
    expect(mocks.sessionRpc).toHaveBeenLastCalledWith("cms_media_uploads", {
      p_tenant_id: tenantA,
      p_operation_id: intent.operationId,
      p_asset_id: assetId,
    });
  });

  it("returns both versions of a changed intent without signing again or disclosing a digest", async () => {
    const original = { ...intent.details, alt: "Previous" };

    mocks.sessionRpc.mockResolvedValueOnce({
      data: { ...intent, assetId, details: original, outcome: "conflict" },
      error: null,
    });

    const response = await startMediaPost(requestStart());
    expect(response.status).toBe(409);
    const answer: unknown = await response.json();

    expect(answer).toMatchObject({
      original: { details: original },
      requested: { details: intent.details },
    });
    expect(JSON.stringify(answer)).not.toContain(intent.sha256);
    expect(mocks.issueSignedUpload).not.toHaveBeenCalled();
  });

  it("start route refuses non-JSON bodies (415) and rejects client-supplied tenantId (400)", async () => {
    const nonJson = await startMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/start", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "multipart/form-data; boundary=x",
        },
        body: "--x--",
      }),
    );

    expect(nonJson.status).toBe(415);

    const forgedTenant = await startMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/start", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          byteSize: 4096,
          mimeType: "image/jpeg",
          tenantId: randomUUID(),
        }),
      }),
    );

    expect(forgedTenant.status).toBe(400);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
  });

  it("finalize route calls finalizeMediaUpload with admitted auth and rejects non-JSON (415)", async () => {
    mocks.finalizeMediaUpload.mockResolvedValue({
      id: assetId,
      tenantId: tenantA,
      status: "ready",
      declaredByteSize: 4096,
      declaredMimeType: "image/jpeg",
      mimeType: "image/jpeg",
      contentHash: "a".repeat(64),
      masterKey: `${tenantA}/${"a".repeat(64)}`,
      variants: {},
      byteSize: 3800,
      width: 600,
      height: 400,
      createdBy: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      purgeAfter: null,
    });

    const request = new NextRequest(
      "http://localhost:3001/api/cms/media/finalize",
      {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId }),
      },
    );

    const response = await finalizeMediaPost(request);

    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.finalizeMediaUpload.mock.calls[0]?.[1].signal).toBe(
      request.signal,
    );
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toHaveProperty("asset.id", assetId);
    expect(body).toEqual({
      asset: {
        id: assetId,
        status: "ready",
        since: null,
        reason: null,
        next: "library",
      },
    });

    expect(mocks.finalizeMediaUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: tenantA }),
      { assetId, lane: "cms", signal: request.signal },
    );

    mocks.finalizeMediaUpload.mockRejectedValueOnce(
      new ApiHttpError(404, "Media asset not found"),
    );

    const notFound = await finalizeMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/finalize", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId }),
      }),
    );

    expect(notFound.status).toBe(404);

    mocks.finalizeMediaUpload.mockClear();

    const nonJson = await finalizeMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/finalize", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "text/plain",
        },
        body: JSON.stringify({ assetId }),
      }),
    );

    expect(nonJson.status).toBe(415);
    expect(mocks.finalizeMediaUpload).not.toHaveBeenCalled();
  });

  it("delete route calls delete_media_asset on sessionClient with auth.tenantId and maps P0002 to 404", async () => {
    const deletedAt = "2026-11-23T10:00:00.000Z";
    const purgeAfter = "2026-12-28T10:00:00.000Z";
    mocks.sessionRpc.mockResolvedValueOnce({
      data: {
        asset_id: assetId,
        tenant_id: tenantA,
        status: "deleted",
        deleted_at: deletedAt,
        purge_after: purgeAfter,
        already_deleted: false,
      },
      error: null,
    });

    const response = await deleteMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/delete", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      assetId,
      status: "deleted",
      deletedAt,
      purgeAfter,
      alreadyDeleted: false,
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith("delete_media_asset", {
      p_tenant_id: tenantA,
      p_asset_id: assetId,
    });

    mocks.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "media_delete: media asset not found" },
    });

    const missing = await deleteMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/delete", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId }),
      }),
    );

    expect(missing.status).toBe(404);

    mocks.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55P03", message: "media_asset_purge_in_progress" },
    });

    const cleaning = await deleteMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/delete", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId }),
      }),
    );

    expect(cleaning.status).toBe(409);
    await expect(cleaning.json()).resolves.toHaveProperty(
      "error",
      expect.stringMatching(/cleaned up|try again/i),
    );
  });

  it("refuses requests carrying no Supabase session with 401 across start, finalize and delete", async () => {
    for (const [handler, body] of [
      [startMediaPost, { byteSize: 1024, mimeType: "image/jpeg" }],
      [finalizeMediaPost, { assetId }],
      [deleteMediaPost, { assetId }],
    ] as const) {
      const res = await handler(
        new NextRequest("http://localhost:3001/api/cms/media/op", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

      expect(res.status).toBe(401);
    }
  });

  it("refuses unauthenticated requests with 401 across start, finalize and delete", async () => {
    mocks.getAuthContext.mockResolvedValue({
      userId: null,
      email: null,
      tenantId: null,
      role: null,
      profileId: null,
      isAuthenticated: false,
      memberships: [],
    });

    for (const [handler, body] of [
      [startMediaPost, { byteSize: 1024, mimeType: "image/jpeg" }],
      [finalizeMediaPost, { assetId }],
      [deleteMediaPost, { assetId }],
    ] as const) {
      const res = await handler(
        new NextRequest("http://localhost:3001/api/cms/media/op", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );

      expect(res.status).toBe(401);
    }
  });
});

describe("surface proxy + /api/media/[assetId] route mount end-to-end", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards only the request headers selected by the proxy", () => {
    const request = new NextRequest("http://localhost/api/media/preview", {
      headers: { "x-kept": "original", "x-removed": "dropped" },
    });

    const response = NextResponse.next({
      request: { headers: new Headers({ "x-kept": "updated" }) },
    });

    const forwarded = applyProxyForwardedHeaders(request, response);
    expect(forwarded.headers.get("x-kept")).toBe("updated");
    expect(forwarded.headers.has("x-removed")).toBe(false);
  });

  it("runs missionary, donor and admin proxies before their mounted /api/media/[assetId] handlers, denying missionary/donor sessions with 404 and admitting staff with 200", async () => {
    const [
      { proxy: missionaryProxy },
      { GET: missionaryMediaMount },
      { proxy: donorProxy },
      { GET: donorMediaMount },
      { proxy: adminProxy },
      { GET: adminMediaMount },
    ] = await Promise.all([
      import("../../../../../apps/missionary/proxy"),
      import("../../../../../apps/missionary/app/api/media/[assetId]/route"),
      import("../../../../../apps/donor/proxy"),
      import("../../../../../apps/donor/app/api/media/[assetId]/route"),
      import("../../../../../apps/admin/proxy"),
      import("../../../../../apps/admin/app/api/media/[assetId]/route"),
    ]);

    const surfaces = [
      {
        name: "missionary",
        origin: "http://localhost:3002",
        proxy: missionaryProxy,
        mount: missionaryMediaMount,
        expectedRoleHeader: "missionary",
      },
      {
        name: "donor",
        origin: "http://localhost:3000",
        proxy: donorProxy,
        mount: donorMediaMount,
        expectedRoleHeader: "donor",
      },
      {
        name: "admin",
        origin: "http://localhost:3001",
        proxy: adminProxy,
        mount: adminMediaMount,
        expectedRoleHeader: "staff",
      },
    ] as const;

    for (const surface of surfaces) {
      caller = undefined;

      const anonIncoming = new NextRequest(
        `${surface.origin}/api/media/${assetId}`,
      );

      const anonProxyRes = await surface.proxy(anonIncoming);
      expect(anonProxyRes.headers.get("x-middleware-next"), surface.name).toBe(
        "1",
      );
      expect(
        anonProxyRes.headers.get("x-middleware-request-x-asym-role-class"),
        surface.name,
      ).toBe(surface.expectedRoleHeader);

      const anonMountRes = await surface.mount(
        applyProxyForwardedHeaders(anonIncoming, anonProxyRes),
        { params: Promise.resolve({ assetId }) },
      );

      expect(anonMountRes.status, `${surface.name}:anon`).toBe(401);
      await expect(anonMountRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      caller = makeMemberAuth(tenantA, assignmentA, "donor");
      mocks.sessionRpc
        .mockResolvedValueOnce({ data: [], error: null })
        .mockResolvedValueOnce({ data: [], error: null });

      const nonStaffIncoming = new NextRequest(
        `${surface.origin}/api/media/${assetId}`,
        { headers: { authorization: "Bearer non-staff-jwt" } },
      );

      const nonStaffProxyRes = await surface.proxy(nonStaffIncoming);

      const nonStaffMountRes = await surface.mount(
        applyProxyForwardedHeaders(nonStaffIncoming, nonStaffProxyRes),
        { params: Promise.resolve({ assetId }) },
      );

      expect(nonStaffMountRes.status, `${surface.name}:non-staff`).toBe(404);
      await expect(nonStaffMountRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const staffAuth = makeStaffAuth(tenantA, assignmentA);
      const payload = Buffer.from([7, 8, 9, 10]);
      caller = staffAuth;
      mocks.sessionRpc.mockResolvedValueOnce({
        data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
        error: null,
      });

      mocks.readMediaVariant.mockResolvedValueOnce({
        notModified: false,
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(payload));
            controller.close();
          },
        }),
        byteSize: payload.byteLength,
        etag: '"staff-ok-w960"',
        mimeType: "image/jpeg",
        variant: "w960",
      });

      const staffIncoming = new NextRequest(
        `${surface.origin}/api/media/${assetId}`,
        { headers: { authorization: "Bearer staff-jwt" } },
      );

      const staffProxyRes = await surface.proxy(staffIncoming);

      const forwardedStaffReq = applyProxyForwardedHeaders(
        staffIncoming,
        staffProxyRes,
      );

      expect(
        forwardedStaffReq.headers.get("x-asym-role-class"),
        surface.name,
      ).toBe(surface.expectedRoleHeader);

      const staffMountRes = await surface.mount(forwardedStaffReq, {
        params: Promise.resolve({ assetId }),
      });

      expect(staffMountRes.status, `${surface.name}:staff`).toBe(200);
      expect(Buffer.from(await staffMountRes.arrayBuffer())).toEqual(payload);
    }
  });
});

describe("#2773 and ruling 2b-uuid (WP6 rest, pull request 2): the media routes' own statuses and any hex id", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();
  const fixtureId = "A1B2C3D4-0000-1111-2222-333344445555";

  beforeEach(() => {
    vi.clearAllMocks();
    const authA = makeStaffAuth(tenantA, assignmentA);
    mocks.getAuthContext.mockResolvedValue(authA);
  });

  const get = (id = assetId) =>
    mediaGet(new NextRequest(`http://localhost:3000/api/media/${id}`), {
      params: Promise.resolve({ assetId: id }),
    });

  it("answers 503, not 401, when the auth service cannot be reached to read the session", async () => {
    mocks.createRequestSessionClient.mockRejectedValueOnce(
      new Error("auth service unreachable"),
    );
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    const unreachable = await get();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    expect(unreachable.status).toBe(503);
    await expect(unreachable.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );

    mocks.sessionGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthRetryableFetchError("fetch failed", 0),
    });
    const retryable = await get();
    expect(retryable.status).toBe(503);
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it.each(["staff", "signed-in"])(
    "answers a session 503 instead of throwing when the %s context read fails",
    async (kind) => {
      mocks.sessionGetUser.mockResolvedValueOnce({
        data: { user: { id: randomUUID() } },
        error: null,
      });

      if (kind === "signed-in") {
        mocks.sessionRpc.mockResolvedValueOnce({ data: [], error: null });
      }

      mocks.sessionRpc.mockResolvedValueOnce({
        data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
        error: null,
      });
      mocks.getAuthContext.mockRejectedValueOnce(new SessionUnavailableError());
      const response = await get();
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "SESSION_UNAVAILABLE",
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(mocks.sessionRpc).toHaveBeenCalledTimes(kind === "staff" ? 1 : 2);
      expect(mocks.readMediaVariant).not.toHaveBeenCalled();
    },
  );

  it("answers a no-store session 503 instead of throwing if the first provider read rejects", async () => {
    mocks.sessionGetUser.mockRejectedValueOnce(new TypeError("fetch failed"));
    const response = await get();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_UNAVAILABLE",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a provider timeout (408)",
      new AuthApiError("timed out", 408, "request_timeout"),
      503,
    ],
    [
      "a provider rate limit (429)",
      new AuthApiError("rate limited", 429, "over_request_rate_limit"),
      503,
    ],
    [
      "a provider failure (500)",
      new AuthApiError("unavailable", 500, undefined),
      503,
    ],
    [
      "an unreadable provider body",
      new AuthUnknownError("invalid response", new SyntaxError("invalid JSON")),
      503,
    ],
    [
      "a JSON 400 without a refusal code",
      new AuthApiError("bad request", 400, undefined),
      401,
    ],
  ] as const)(
    "classifies %s on the first media read",
    async (_label, error, expected) => {
      mocks.sessionGetUser.mockResolvedValueOnce({
        data: { user: null },
        error,
      });
      const response = await get();
      expect(response.status).toBe(expected);

      if (expected === 503) {
        const cacheControl = response.headers.get("cache-control");
        assert.isNotNull(cacheControl);
        assert.include(cacheControl.split(/\s*,\s*/), "no-store");
        assert.include(await response.json(), { code: "SESSION_UNAVAILABLE" });
      }

      expect(mocks.getAuthContext).not.toHaveBeenCalled();
      expect(mocks.sessionRpc).not.toHaveBeenCalled();
      expect(mocks.readMediaVariant).not.toHaveBeenCalled();
    },
  );

  it("still answers 401 to a request with no session or an invalid one", async () => {
    mocks.sessionGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: new AuthApiError("invalid JWT", 401, undefined),
    });
    expect((await get()).status).toBe(401);
    mocks.sessionGetUser.mockResolvedValueOnce({
      data: { user: null },
      error: null,
    });
    expect((await get()).status).toBe(401);
  });

  it("answers 503, not 404, when the access read itself fails", async () => {
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: randomUUID() } },
      error: null,
    });
    mocks.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "XX000", message: "connection reset" },
    });
    const response = await get();
    expect(response.status).toBe(503);
    await expect(response.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it("finalize and delete accept a hex id that is not RFC 4122, in either case, as the same lower-case asset", async () => {
    const lower = fixtureId.toLowerCase();
    mocks.finalizeMediaUpload.mockResolvedValue(readyAsset(lower, tenantA));

    const request = new NextRequest(
      "http://localhost:3001/api/cms/media/finalize",
      {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId: fixtureId }),
      },
    );

    const finalized = await finalizeMediaPost(request);

    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.finalizeMediaUpload.mock.calls[0]?.[1].signal).toBe(
      request.signal,
    );
    expect(finalized.status).toBe(200);
    expect(mocks.finalizeMediaUpload).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: tenantA }),
      { assetId: lower, lane: "cms", signal: request.signal },
    );

    mocks.sessionRpc.mockResolvedValueOnce({
      data: {
        asset_id: lower,
        deleted_at: "2026-11-27T10:00:00.000Z",
        purge_after: "2027-01-01T10:00:00.000Z",
        already_deleted: false,
      },
      error: null,
    });

    const deleted = await deleteMediaPost(
      new NextRequest("http://localhost:3001/api/cms/media/delete", {
        method: "POST",
        headers: {
          authorization: "Bearer test-jwt-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ assetId: fixtureId }),
      }),
    );

    expect(deleted.status).toBe(200);
    expect(mocks.sessionRpc).toHaveBeenCalledWith("delete_media_asset", {
      p_tenant_id: tenantA,
      p_asset_id: lower,
    });

    for (const bad of ["a1b2c3d4", "g1b2c3d4-0000-1111-2222-333344445555"]) {
      const refused = await deleteMediaPost(
        new NextRequest("http://localhost:3001/api/cms/media/delete", {
          method: "POST",
          headers: {
            authorization: "Bearer test-jwt-token",
            "content-type": "application/json",
          },
          body: JSON.stringify({ assetId: bad }),
        }),
      );

      expect(refused.status, bad).toBe(400);
    }
  });
});

describe("WP7 2a: /api/media/[assetId] serves a ministry image to whoever may read the update that uses it", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();
  const scopedRpc = vi.fn<Rpc>();
  const bytes = Buffer.from([5, 6, 7]);

  beforeEach(() => {
    vi.clearAllMocks();
    scopedRpc.mockReset();
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: randomUUID() } },
      error: null,
    });
    mocks.createRequestSessionClient.mockImplementation(
      async (_request, scope) =>
        session(scope === null ? mocks.sessionRpc : scopedRpc),
    );
    mocks.sessionRpc.mockImplementation(async (name: string) =>
      name === "resolve_staff_media_access"
        ? { data: [], error: null }
        : { data: [{ tenant_id: tenantA }], error: null },
    );
    mocks.readMediaVariant.mockImplementation(async () => ({
      notModified: false,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      }),
      byteSize: bytes.byteLength,
      etag: '"ministry-w960"',
      mimeType: "image/jpeg",
      variant: "w960",
    }));
  });

  const get = () =>
    mediaGet(new NextRequest(`http://localhost:3000/api/media/${assetId}`), {
      params: Promise.resolve({ assetId }),
    });

  it("resolves a review assignment for a cookie-only staff image request", async () => {
    mocks.sessionRpc.mockImplementation(async (name: string) => ({
      data:
        name === "resolve_staff_media_access"
          ? []
          : [{ tenant_id: tenantA, reviewer_assignment_id: assignmentA }],
      error: null,
    }));
    mocks.getAuthContext.mockImplementation(async (_request, options) =>
      options?.proposedAssignmentId === assignmentA
        ? makeStaffAuth(tenantA, assignmentA)
        : {
            isAuthenticated: false,
            assignmentDenial: "ambiguous",
            userId: null,
            profileId: null,
            role: null,
            memberships: [],
            tenantId: null,
            email: null,
          },
    );
    scopedRpc.mockResolvedValue({ data: true, error: null });

    const response = await mediaGet(
      new NextRequest(`http://localhost/admin/api/media/${assetId}`, {
        headers: { cookie: "session=fixture", "x-asym-role-class": "staff" },
      }),
      { params: Promise.resolve({ assetId }) },
    );

    expect(response.status).toBe(200);
  });

  it("asks the asset's organization, resolves the caller there by the request's own role class, asks the scoped resolver on the caller's own token, and streams uncached", async () => {
    const donor = makeMemberAuth(tenantA, assignmentA, "donor");
    mocks.getAuthContext.mockResolvedValue(donor);
    scopedRpc.mockResolvedValue({ data: true, error: null });
    const response = await get();
    expect(response.status).toBe(200);
    expect(mocks.sessionRpc).toHaveBeenCalledWith(
      "resolve_signed_in_media_tenant",
      { p_asset_id: assetId },
    );
    expect(mocks.getAuthContext).toHaveBeenCalledWith(expect.anything(), {
      expectedTenantId: tenantA,
    });
    expect(mocks.createRequestSessionClient).toHaveBeenCalledWith(
      expect.anything(),
      { tenantId: tenantA, assignmentId: assignmentA },
    );
    expect(scopedRpc).toHaveBeenCalledWith("resolve_signed_in_media_access", {
      p_asset_id: assetId,
    });
    const scoped = mocks.createRequestSessionClient.mock.results[1];
    assert.isDefined(scoped);

    if (scoped.type !== "return") {
      throw new Error("Expected the scoped request session client");
    }

    const scopedClient = await scoped.value;
    expect(mocks.readMediaVariant.mock.calls[0]?.[1].sessionClient).toBe(
      scopedClient,
    );
    expect(mocks.readMediaVariant).toHaveBeenCalledWith(donor, {
      assetId,
      variant: null,
      ifNoneMatch: null,
      sessionClient: scopedClient,
    });
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it("never asks for staff work on an organization's own donor address, and asks for it as before while no zone is set", async () => {
    mocks.getAuthContext.mockResolvedValue(
      makeMemberAuth(tenantA, assignmentA, "donor"),
    );
    scopedRpc.mockResolvedValue({ data: true, error: null });

    const view = async (host: string) =>
      await mediaGet(
        new NextRequest(`http://${host}/api/media/${assetId}`, {
          headers: {
            host,
            cookie: "session=fixture",
            "x-asym-role-class": "donor",
            "x-asym-account-tenant": tenantA,
          },
        }),
        { params: Promise.resolve({ assetId }) },
      );

    vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:3000");
    expect((await view("hope.account.localhost:3000")).status).toBe(200);
    expect(mocks.sessionRpc.mock.calls.map(([name]) => name)).toEqual([
      "resolve_signed_in_media_tenant",
    ]);

    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    mocks.sessionRpc.mockClear();
    await view("localhost:3000");
    expect(mocks.sessionRpc.mock.calls[0]?.[0]).toBe(
      "resolve_staff_media_access",
    );
    vi.unstubAllEnvs();
  });

  it("answers the missing-asset answer (404, no bytes, uncached) when the scoped resolver refuses, when the asset has no organization the caller can see, and when the resolved assignment is not in it", async () => {
    mocks.getAuthContext.mockResolvedValue(
      makeMemberAuth(tenantA, assignmentA, "donor"),
    );
    scopedRpc.mockResolvedValue({ data: false, error: null });
    const refused = await get();
    expect(refused.status).toBe(404);
    expect(refused.headers.get("cache-control")).toBe("private, no-cache");
    await expect(refused.arrayBuffer()).resolves.toHaveProperty(
      "byteLength",
      0,
    );

    mocks.sessionRpc.mockImplementation(async () => ({
      data: [],
      error: null,
    }));
    mocks.getAuthContext.mockClear();
    expect((await get()).status).toBe(404);
    expect(mocks.getAuthContext).not.toHaveBeenCalled();

    mocks.sessionRpc.mockImplementation(async (name: string) =>
      name === "resolve_staff_media_access"
        ? { data: [], error: null }
        : { data: [{ tenant_id: tenantA }], error: null },
    );
    mocks.getAuthContext.mockResolvedValue(
      makeMemberAuth(randomUUID(), assignmentA, "donor"),
    );
    scopedRpc.mockClear();
    mocks.readMediaVariant.mockClear();
    expect((await get()).status).toBe(404);
    expect(scopedRpc).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it("answers 503, uncached, when the organization read or the scoped read fails", async () => {
    mocks.getAuthContext.mockResolvedValue(
      makeMemberAuth(tenantA, assignmentA, "missionary"),
    );
    scopedRpc.mockResolvedValue({ data: null, error: { code: "57014" } });
    const scopedFailure = await get();
    expect(scopedFailure.status).toBe(503);
    expect(scopedFailure.headers.get("cache-control")).toBe(
      "private, no-cache",
    );
    mocks.sessionRpc.mockImplementation(async (name: string) =>
      name === "resolve_staff_media_access"
        ? { data: [], error: null }
        : { data: null, error: { code: "57014" } },
    );
    expect((await get()).status).toBe(503);
  });
});

describe("WP7 2a: the missionary's own upload routes (/api/updates/media/{start,finalize})", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();
  const missionary = makeMemberAuth(tenantA, assignmentA, "missionary");

  aroundEach(async (run) => {
    await runWithOwnMediaUploads(
      {
        issueSignedUpload: mocks.issueSignedUpload,
        finalizeMediaUpload: mocks.finalizeMediaUpload,
      },
      run,
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    caller = missionary;
  });

  const routes = async () => {
    const [start, finalize] = await Promise.all([
      import("../../../../../apps/missionary/app/api/updates/media/start/route"),
      import("../../../../../apps/missionary/app/api/updates/media/finalize/route"),
    ]);

    return { start: start.POST, finalize: finalize.POST };
  };

  const uploadRequest = (which: "start" | "finalize", body: unknown) =>
    new NextRequest(`http://localhost:3002/api/updates/media/${which}`, {
      method: "POST",
      headers: {
        authorization: "Bearer test-jwt-token",
        "x-asym-role-class": caller?.assignment?.membershipRole ?? "missionary",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });

  const post = async (
    which: "start" | "finalize",
    body: unknown,
  ): Promise<Response> =>
    await (await routes())[which](uploadRequest(which, body));

  const start = (body?: unknown) =>
    post(
      "start",
      body === undefined ? { byteSize: 4096, mimeType: "image/png" } : body,
    );

  const finalize = (body?: unknown) =>
    post("finalize", body === undefined ? { assetId } : body);

  it("start asks start_own_media_upload with the request's organization and nothing else, then signs the upload", async () => {
    mocks.sessionRpc.mockResolvedValue({
      data: { asset_id: assetId, status: "uploading" },
      error: null,
    });
    mocks.issueSignedUpload.mockResolvedValue({
      assetId,
      stagingPath: `tmp/${tenantA}/${assetId}`,
      token: "signed-tok",
      signedUrl: "http://127.0.0.1:54321/storage/v1/upload/sign/cms-media/tmp",
    });
    const response = await start();
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      assetId,
      signedUrl: "http://127.0.0.1:54321/storage/v1/upload/sign/cms-media/tmp",
    });
    expect(mocks.sessionRpc).toHaveBeenCalledWith("start_own_media_upload", {
      p_tenant_id: tenantA,
      p_byte_size: 4096,
      p_mime_type: "image/png",
    });
    expect(mocks.issueSignedUpload).toHaveBeenCalledWith(missionary, {
      assetId,
    });
  });

  it("start takes no owner, assignment, Party or profile: a body naming one is refused (400) before any command", async () => {
    for (const extra of [
      "tenantId",
      "assignmentId",
      "partyId",
      "profileId",
      "ministryAssignmentId",
    ]) {
      const response = await start({
        byteSize: 4096,
        mimeType: "image/png",
        [extra]: randomUUID(),
      });

      expect(response.status, extra).toBe(400);
    }

    expect(mocks.sessionRpc).not.toHaveBeenCalled();
  });

  it("start passes the command's refusals on and signs nothing: 42501 is 403, not set up is 409 with its code, 22023 is 400", async () => {
    for (const [refusal, status, code] of [
      [{ code: "42501", message: "no" }, 403, undefined],
      [
        { code: "42501", hint: "worker_record_not_set_up", message: "no" },
        409,
        "WORKER_RECORD_NOT_SET_UP",
      ],
      [
        {
          code: "22023",
          message:
            "media_upload: mime type must be image/jpeg, image/png, or image/webp",
        },
        400,
        undefined,
      ],
    ] as const) {
      mocks.sessionRpc.mockResolvedValueOnce({ data: null, error: refusal });
      const response = await start();
      expect(response.status).toBe(status);

      if (code) {
        assert.propertyVal(await response.json(), "code", code);
      }
    }

    expect(mocks.issueSignedUpload).not.toHaveBeenCalled();
  });

  it("finalize asks admit_own_media_finalize first; a refusal stops it before the storage module is called", async () => {
    mocks.sessionRpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "tenant_guard: the upload is not the caller's own",
      },
    });
    const response = await finalize();
    expect(response.status).toBe(403);
    expect(mocks.sessionRpc).toHaveBeenCalledWith("admit_own_media_finalize", {
      p_tenant_id: tenantA,
      p_asset_id: assetId,
    });
    expect(mocks.finalizeMediaUpload).not.toHaveBeenCalled();
  });

  it("finalize, once admitted, finalizes in the ministry lane and answers the asset's id", async () => {
    mocks.sessionRpc.mockResolvedValue({ data: null, error: null });
    mocks.finalizeMediaUpload.mockResolvedValue(readyAsset(assetId, tenantA));
    const issued = vi.spyOn(SupabaseClient.prototype, "rpc");
    const request = uploadRequest("finalize", { assetId });
    const response = await (await routes()).finalize(request);
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(mocks.finalizeMediaUpload.mock.calls[0]?.[1].signal).toBe(
      request.signal,
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ assetId });

    const admission = issued.mock.calls.findIndex(
      ([name]) => name === "admit_own_media_finalize",
    );

    const admittingClient = issued.mock.contexts[admission];
    assert.isDefined(admittingClient);

    const input = mocks.finalizeMediaUpload.mock.calls[0]?.[1];
    assert.isDefined(input);

    if (!("sessionClient" in input)) {
      throw new Error("Missing missionary session client");
    }

    expect(input.sessionClient).toBe(admittingClient);
    expect(mocks.finalizeMediaUpload).toHaveBeenCalledWith(missionary, {
      assetId,
      lane: "ministry",
      sessionClient: admittingClient,
      signal: request.signal,
    });
  });

  it("staff and donors are refused (403) before any command", async () => {
    for (const auth of [
      makeStaffAuth(tenantA, assignmentA),
      makeMemberAuth(tenantA, assignmentA, "donor"),
    ]) {
      caller = auth;
      expect((await start()).status).toBe(403);
      expect((await finalize()).status).toBe(403);
    }

    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.finalizeMediaUpload).not.toHaveBeenCalled();
  });
});

describe("AL-2680 WP7 4f part 1: /api/media/[assetId] on an organization's name serves a public image to anyone, with no session", () => {
  const tenant = randomUUID();
  const assetId = randomUUID();
  const host = "hope.example.org";

  const orgRequest = (
    id: string = assetId,
    query = "",
    headers: Record<string, string> = {},
  ) =>
    new NextRequest(`https://${host}/api/media/${id}${query}`, {
      headers: { host, ...headers },
    });

  const get = (request: NextRequest, id: string = assetId) =>
    mediaGet(request, { params: Promise.resolve({ assetId: id }) });

  const admits = (rows: unknown, error: unknown = null) => {
    mocks.anonymousAbort.mockResolvedValue({ data: rows, error });
  };

  const expectNoSession = () => {
    expect(mocks.createRequestSessionClient).not.toHaveBeenCalled();
    expect(mocks.sessionGetUser).not.toHaveBeenCalled();
    expect(mocks.sessionRpc).not.toHaveBeenCalled();
    expect(mocks.getAuthContext).not.toHaveBeenCalled();
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  };

  const expectRefusal = async (response: Response, cache: string) => {
    expect(response.headers.get("cache-control")).toBe(cache);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("vary")).toBe("Host");
    expect(response.headers.get("etag")).toBeNull();
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
    mocks.anonymousRpc.mockReturnValue({ abortSignal: mocks.anonymousAbort });
    mocks.createAnonymousClient.mockReturnValue({ rpc: mocks.anonymousRpc });
    admits([{ tenant_id: tenant }]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks admit_public_media with the name and asset, then streams the bytes as private, revalidated, sniff-proof and varying by Host", async () => {
    const bytes = Buffer.from([9, 8, 7]);
    mocks.readPublicMediaVariant.mockResolvedValue({
      notModified: false,
      stream: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      }),
      byteSize: bytes.byteLength,
      etag: '"hash-w960"',
      mimeType: "image/webp",
      variant: "w960",
    });

    const response = await get(
      orgRequest(assetId, "?variant=w960", {
        cookie: "asym-session=abc",
        authorization: "Bearer someone",
      }),
    );

    expect(mocks.anonymousRpc).toHaveBeenCalledWith("admit_public_media", {
      p_host: host,
      p_asset_id: assetId,
    });
    expect(mocks.anonymousAbort).toHaveBeenCalledWith(expect.any(AbortSignal));
    expect(mocks.readPublicMediaVariant).toHaveBeenCalledWith(tenant, {
      assetId,
      variant: "w960",
      ifNoneMatch: null,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("vary")).toBe("Host");
    expect(response.headers.get("etag")).toBe('"hash-w960"');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expectNoSession();
  });

  it("answers 304 on a matching If-None-Match only after admission", async () => {
    mocks.readPublicMediaVariant.mockResolvedValue({
      notModified: true,
      etag: '"hash-w320"',
      mimeType: "image/webp",
      variant: "w320",
    });

    const response = await get(
      orgRequest(assetId, "?variant=w320", { "if-none-match": '"hash-w320"' }),
    );

    expect(mocks.anonymousRpc).toHaveBeenCalledOnce();
    expect(mocks.readPublicMediaVariant).toHaveBeenCalledWith(tenant, {
      assetId,
      variant: "w320",
      ifNoneMatch: '"hash-w320"',
    });
    expect(response.status).toBe(304);
    expect(response.headers.get("etag")).toBe('"hash-w320"');
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(response.headers.get("vary")).toBe("Host");
    expectNoSession();
  });

  it("answers a uniform 404 with no bytes when admission refuses, even with a matching If-None-Match", async () => {
    admits([]);

    const response = await get(
      orgRequest(assetId, "", { "if-none-match": '"hash-w960"' }),
    );

    expect(response.status).toBe(404);
    await expectRefusal(response, "no-store");
    expect(mocks.readPublicMediaVariant).not.toHaveBeenCalled();
    expectNoSession();
  });

  it("answers the same 404 when the store finds no servable variant, as for a contained image", async () => {
    mocks.readPublicMediaVariant.mockRejectedValue(
      new ApiHttpError(404, "Media not found"),
    );

    const response = await get(orgRequest());

    expect(response.status).toBe(404);
    await expectRefusal(response, "no-store");
    expectNoSession();
  });

  it.each([
    ["off", "false"],
    ["unset", undefined],
  ])(
    "answers 404 no-store with no read at all while public releases are %s",
    async (_label, value) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", value);

      const response = await get(orgRequest());

      expect(response.status).toBe(404);
      await expectRefusal(response, "no-store");
      expect(mocks.createAnonymousClient).not.toHaveBeenCalled();
      expect(mocks.readPublicMediaVariant).not.toHaveBeenCalled();
      expectNoSession();
    },
  );

  it.each([
    ["a malformed ID", "not-a-uuid", ""],
    ["an unknown variant", randomUUID(), "?variant=w4000"],
    ["the original", randomUUID(), "?variant=original"],
  ])("answers 404 for %s without asking admission", async (_label, id, q) => {
    const response = await get(orgRequest(id, q), id);

    expect(response.status).toBe(404);
    await expectRefusal(response, "no-store");
    expect(mocks.anonymousRpc).not.toHaveBeenCalled();
    expectNoSession();
  });

  it("answers 503 no-store when admission errors, has no client, or passes its deadline", async () => {
    admits(null, { message: "boom" });
    const errored = await get(orgRequest());
    expect(errored.status).toBe(503);
    await expectRefusal(errored, "no-store");

    const configuredUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

    const noClient = await get(orgRequest());
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", configuredUrl);
    expect(noClient.status).toBe(503);
    await expectRefusal(noClient, "no-store");

    vi.useFakeTimers();

    try {
      mocks.anonymousAbort.mockReturnValueOnce(new Promise(() => {}));
      const pending = get(orgRequest());
      await vi.advanceTimersByTimeAsync(30_000);
      const late = await pending;
      expect(late.status).toBe(503);
      await expectRefusal(late, "no-store");
    } finally {
      vi.useRealTimers();
    }

    expect(mocks.readPublicMediaVariant).not.toHaveBeenCalled();
    expectNoSession();
  });

  it.each(["client initialization", "RPC construction", "rejected admission"])(
    "answers the empty 503 no-store after %s fails",
    async (stage) => {
      const failure = new Error(stage);

      if (stage === "rejected admission") {
        mocks.anonymousAbort.mockRejectedValueOnce(failure);
      } else {
        (stage === "client initialization"
          ? mocks.createAnonymousClient
          : mocks.anonymousRpc
        ).mockImplementationOnce(() => {
          throw failure;
        });
      }

      const result = await get(orgRequest());
      expect(result.status).toBe(503);
      await expectRefusal(result, "no-store");
      expect(mocks.readPublicMediaVariant).not.toHaveBeenCalled();
      expectNoSession();
    },
  );

  it("asks admission with the lower-case ID when the address spells it in capitals", async () => {
    mocks.readPublicMediaVariant.mockResolvedValue({
      notModified: true,
      etag: '"hash-w960"',
      mimeType: "image/webp",
      variant: "w960",
    });
    const upper = assetId.toUpperCase();

    await get(orgRequest(upper), upper);

    expect(mocks.anonymousRpc).toHaveBeenCalledWith("admit_public_media", {
      p_host: host,
      p_asset_id: assetId,
    });
    expect(mocks.readPublicMediaVariant).toHaveBeenCalledWith(
      tenant,
      expect.objectContaining({ assetId }),
    );
  });

  it("keeps a Core name on the signed-in flow: no anonymous admission, and 401 without a session", async () => {
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const response = await get(
      new NextRequest(`http://localhost:3000/api/media/${assetId}`),
    );

    expect(response.status).toBe(401);
    expect(mocks.sessionGetUser).toHaveBeenCalledOnce();
    expect(mocks.createAnonymousClient).not.toHaveBeenCalled();
    expect(mocks.readPublicMediaVariant).not.toHaveBeenCalled();
  });
});

type HeaderCondition = { type: string; key?: string; value?: string };

const CACHE_HEADERS = new Set([
  "cache-control",
  "cdn-cache-control",
  "vercel-cdn-cache-control",
]);

const keptByASharedCache = (value: string) =>
  /\bpublic\b|immutable|\bs-maxage=(?!0\b)\d|\bmax-age=(?!0\b)\d/i.test(value);

const letsACacheKeepACopy = (rule: {
  headers: { key: string; value: string }[];
}) =>
  rule.headers.some(
    (header) =>
      CACHE_HEADERS.has(header.key.toLowerCase()) &&
      keptByASharedCache(header.value),
  );

describe("a donor header rule that lets a cache keep a copy", () => {
  it.each([
    ["Cache-Control", "Public, Max-Age=31536000, Immutable"],
    ["Vercel-CDN-Cache-Control", "s-maxage=31536000, immutable"],
    ["CDN-Cache-Control", "max-age=600"],
    ["cache-control", "public, max-age=31536000, immutable"],
  ])("is found in %s: %s", (key, value) => {
    expect(letsACacheKeepACopy({ headers: [{ key, value }] })).toBe(true);
  });

  it.each([
    ["Cache-Control", "no-store"],
    ["Cache-Control", "private, no-cache, max-age=0"],
    ["Vercel-CDN-Cache-Control", "s-maxage=0"],
    ["Content-Type", "image/webp; public"],
  ])("is not found in %s: %s", (key, value) => {
    expect(letsACacheKeepACopy({ headers: [{ key, value }] })).toBe(false);
  });
});

describe.each([
  ["off", ""],
  ["on", "1"],
])(
  "the donor app's header rules for a media variant address, switch %s",
  (_label, mode) => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    it("let no browser or shared cache keep /api/media/<asset>?variant=w960, while a year-long rule still matches an image file", async () => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL_TARGET_ENV", "");
      vi.stubEnv("FRONT_ADMIN_ORIGIN", "https://a.example.test");
      vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "https://m.example.test");

      const { getPathMatch } =
        await import("next/dist/shared/lib/router/utils/path-match");

      const config = (await import("../../../../../apps/donor/next.config"))
        .default;

      const kept = ((await config.headers?.()) ?? []).filter(
        letsACacheKeepACopy,
      );

      const queryHolds = (condition: HeaderCondition, address: URL) =>
        condition.key !== undefined &&
        address.searchParams.has(condition.key) &&
        (condition.value === undefined ||
          new RegExp(`^(?:${condition.value})$`).test(
            address.searchParams.get(condition.key) ?? "",
          ));

      const mayMatch = (
        rule: {
          source: string;
          has?: HeaderCondition[];
          missing?: HeaderCondition[];
        },
        address: URL,
      ) =>
        getPathMatch(rule.source)(address.pathname) !== false &&
        (rule.has ?? []).every(
          (condition) =>
            condition.type !== "query" || queryHolds(condition, address),
        ) &&
        (rule.missing ?? []).every(
          (condition) =>
            condition.type !== "query" || !queryHolds(condition, address),
        );

      const variant = new URL(
        `http://localhost/api/media/${randomUUID()}?variant=w960`,
      );

      expect(
        kept.filter((rule) => mayMatch(rule, variant)).map((r) => r.source),
      ).toEqual([]);
      expect(
        kept.some((rule) =>
          mayMatch(rule, new URL("http://localhost/og-image.png")),
        ),
      ).toBe(true);
    });
  },
);

describe("AL-2687 WP14: /api/media/[assetId] opens a worker's real photo once per recorded admission", () => {
  const tenantA = randomUUID();
  const assignmentA = randomUUID();
  const assetId = randomUUID();
  const scopedRpc = vi.fn<Rpc>();
  const bytes = Buffer.from([9, 8, 7]);
  let admitted: Awaited<ReturnType<Rpc>>;

  beforeEach(() => {
    vi.clearAllMocks();
    admitted = { data: true, error: null };
    mocks.sessionGetUser.mockResolvedValue({
      data: { user: { id: randomUUID() } },
      error: null,
    });
    mocks.createRequestSessionClient.mockImplementation(
      async (_request, scope) =>
        session(scope === null ? mocks.sessionRpc : scopedRpc),
    );
    mocks.sessionRpc.mockImplementation(async (name: string) => ({
      data:
        name === "resolve_staff_media_access"
          ? []
          : [{ tenant_id: tenantA, reviewer_assignment_id: assignmentA }],
      error: null,
    }));
    scopedRpc
      .mockReset()
      .mockImplementation(async (name: string) =>
        name === "admit_worker_restricted_photo"
          ? admitted
          : { data: false, error: null },
      );
    mocks.getAuthContext
      .mockReset()
      .mockResolvedValue(makeStaffAuth(tenantA, assignmentA));
    mocks.readRestrictedMediaVariant
      .mockReset()
      .mockImplementation(async () => ({
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(bytes));
            controller.close();
          },
        }),
        byteSize: bytes.byteLength,
        mimeType: "image/webp",
      }));
  });

  const get = (headers: Record<string, string> = {}) =>
    mediaGet(
      new NextRequest(`http://localhost/admin/api/media/${assetId}`, {
        headers: {
          cookie: "session=fixture",
          "x-asym-role-class": "staff",
          ...headers,
        },
      }),
      { params: Promise.resolve({ assetId }) },
    );

  const asked = () => scopedRpc.mock.calls.map(([name]) => name);

  it("serves the bytes after one admission, never stored, tagged or answered from a validator", async () => {
    const response = await get({
      "if-none-match": `"${"a".repeat(64)}-w1600", *`,
    });

    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.has("etag")).toBe(false);
    expect(response.headers.has("location")).toBe(false);
    expect(asked()).toEqual([
      "resolve_signed_in_media_access",
      "admit_worker_restricted_photo",
    ]);
    expect(scopedRpc).toHaveBeenLastCalledWith(
      "admit_worker_restricted_photo",
      { p_asset_id: assetId, p_variant: null },
    );
    expect(mocks.readRestrictedMediaVariant).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ tenantId: tenantA }),
      { assetId, variant: null },
    );
    expect(mocks.readMediaVariant).not.toHaveBeenCalled();
  });

  it.each([false, null, "true", 1])(
    "answers 404 without reading the image when the admission answers %s",
    async (data) => {
      admitted = { data, error: null };
      const response = await get({ "if-none-match": "*" });
      expect(response.status).toBe(404);
      await expect(response.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );
      expect(mocks.readRestrictedMediaVariant).not.toHaveBeenCalled();
      expect(mocks.readMediaVariant).not.toHaveBeenCalled();
    },
  );

  it("answers 503 when the admission cannot be asked", async () => {
    admitted = { data: null, error: { code: "57014", message: "timeout" } };
    expect((await get()).status).toBe(503);
    expect(mocks.readRestrictedMediaVariant).not.toHaveBeenCalled();
  });

  it("answers 404 for an image that has gone and 503 when storage fails", async () => {
    mocks.readRestrictedMediaVariant.mockRejectedValueOnce(
      new ApiHttpError(404, "Media asset not found"),
    );
    expect((await get()).status).toBe(404);
    mocks.readRestrictedMediaVariant.mockRejectedValueOnce(
      new ApiHttpError(502, "Failed to read media variant"),
    );
    expect((await get()).status).toBe(503);
  });

  it("does not ask for an admission for an image the caller may read anyway", async () => {
    scopedRpc.mockResolvedValue({ data: true, error: null });
    mocks.readMediaVariant.mockResolvedValue({
      notModified: true,
      etag: '"x"',
      mimeType: "image/webp",
      variant: "w960",
    });
    expect((await get()).status).toBe(304);
    expect(asked()).toEqual(["resolve_signed_in_media_access"]);
  });

  it("names the returned assignment for a staff image request, and never over the request's own or for another role class", async () => {
    const proposed = async (headers: Record<string, string>) => {
      mocks.getAuthContext.mockClear();
      await get(headers);

      return mocks.getAuthContext.mock.calls[0]?.[1];
    };

    await expect(proposed({})).resolves.toEqual({
      expectedTenantId: tenantA,
      proposedAssignmentId: assignmentA,
    });
    await expect(proposed({ "x-asym-role-class": "donor" })).resolves.toEqual({
      expectedTenantId: tenantA,
    });
    await expect(
      proposed({ "x-asym-assignment": randomUUID() }),
    ).resolves.toEqual({ expectedTenantId: tenantA });
  });

  it("answers HEAD 404 without an admission, so it writes no read record and tells nobody the photo exists", async () => {
    const response = await mediaGet(
      new NextRequest(`http://localhost/admin/api/media/${assetId}`, {
        method: "HEAD",
        headers: { cookie: "session=fixture", "x-asym-role-class": "staff" },
      }),
      { params: Promise.resolve({ assetId }) },
    );

    expect(response.status).toBe(404);
    expect(asked()).toEqual(["resolve_signed_in_media_access"]);
    expect(mocks.readRestrictedMediaVariant).not.toHaveBeenCalled();
  });

  it("asks for the admission of the size the request names", async () => {
    await mediaGet(
      new NextRequest(
        `http://localhost/admin/api/media/${assetId}?variant=w320`,
        {
          headers: { cookie: "session=fixture", "x-asym-role-class": "staff" },
        },
      ),
      { params: Promise.resolve({ assetId }) },
    );
    expect(scopedRpc).toHaveBeenLastCalledWith(
      "admit_worker_restricted_photo",
      { p_asset_id: assetId, p_variant: "w320" },
    );
  });

  it("answers 404 when the session resolves to another organization or to nobody", async () => {
    mocks.getAuthContext.mockResolvedValue(
      makeStaffAuth(randomUUID(), assignmentA),
    );
    expect((await get()).status).toBe(404);
    expect(asked()).toEqual([]);
  });
});
