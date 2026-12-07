import { createHash, randomUUID } from "node:crypto";

import { GET as mediaGet } from "@asym/api/media/route";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildMediaMasterKey,
  buildMediaVariantKey,
  MEDIA_VARIANT_NAMES,
  MEDIA_VARIANT_WIDTHS,
} from "../../../../../packages/api/src/storage/media-constants";

import type { AuthenticatedContext } from "@asym/auth/context";

const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  streamDownloads: [] as string[],
  sessionGetUser: vi.fn(),
  sessionRpc: vi.fn(),
  getAuthContext: vi.fn(),
  requestScopeOf: vi.fn(),
  requireCapability: vi.fn(),
  createRequestSessionClient: vi.fn(),
  anonymousRpc: vi.fn(),
}));

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

vi.mock("@asym/database/supabase/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/database/supabase/server")>()),
  createAnonymousClient: () => ({ rpc: state.anonymousRpc }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => {
  const original = await importOriginal<typeof import("@asym/auth/context")>();
  return {
    ...original,
    getAuthContext: state.getAuthContext,
    requestScopeOf: state.requestScopeOf,
    requireCapability: state.requireCapability,
  };
});

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("../../../../../packages/api/src/shared/request-session-client")
      >();
    return {
      ...original,
      createRequestSessionClient: state.createRequestSessionClient,
    };
  },
);

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({
    error: null,
    client: {
      from: () => {
        const builder = {
          select: () => builder,
          eq: () => builder,
          maybeSingle: () =>
            Promise.resolve({
              data: state.row ? structuredClone(state.row) : null,
              error: null,
            }),
        };
        return builder;
      },
      storage: {
        from: () => ({
          download: (key: string) => ({
            asStream: async () => {
              state.streamDownloads.push(key);
              return { data: null, error: { message: "must not download" } };
            },
          }),
        }),
      },
    },
  }),
}));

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
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId,
      userId,
      tenantId,
      revision: "rev-1",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: false,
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
    state.createRequestSessionClient.mockResolvedValue({
      auth: { getUser: state.sessionGetUser },
      rpc: state.sessionRpc,
    });
    state.sessionGetUser.mockResolvedValue({
      data: { user: { id: authA.userId } },
      error: null,
    });
    state.sessionRpc.mockResolvedValue({
      data: [{ tenant_id: tenantA, assignment_id: assignmentA }],
      error: null,
    });
    state.getAuthContext.mockResolvedValue(authA);
    state.requireCapability.mockReturnValue(undefined);
  });

  it("returns 404 with private no-cache and zero bytes (never 500) for default/master and every variant when containment races before readMediaVariant", async () => {
    for (const suffix of [
      "",
      ...MEDIA_VARIANT_NAMES.map((variant) => `?variant=${variant}`),
    ]) {
      const response = await mediaGet(
        new NextRequest(`http://localhost:3000/api/media/${assetId}${suffix}`),
        { params: Promise.resolve({ assetId }) },
      );
      expect(response.status, suffix || "default").toBe(404);
      expect(await response.arrayBuffer()).toHaveProperty("byteLength", 0);
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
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
    state.anonymousRpc.mockReturnValue({
      abortSignal: () =>
        Promise.resolve({ data: [{ tenant_id: tenantA }], error: null }),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers 404 no-store with zero bytes and no download for an admitted asset whose custody is contained, and never reads a session", async () => {
    state.row = makeContainedRow(tenantA, assetId);
    for (const suffix of [
      "",
      ...MEDIA_VARIANT_NAMES.map((variant) => `?variant=${variant}`),
    ]) {
      const response = await orgGet(suffix);
      expect(response.status, suffix || "default").toBe(404);
      expect(await response.arrayBuffer()).toHaveProperty("byteLength", 0);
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
});
