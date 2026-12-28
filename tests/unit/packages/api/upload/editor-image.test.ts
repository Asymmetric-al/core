import type { SessionRpc } from "../admin/staff-clients";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { requestScopeOf } from "@asym/auth/context";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hasMethod } from "../file-route-fixture";
import { createRequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import type { ImageUploadDependencies } from "../../../../../packages/api/src/upload/image";
import { uploadEditorImage } from "../../../../../packages/api/src/upload/editor-image";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";

const h = {
  issue: vi.fn<ImageUploadDependencies["issue"]>(),
  finalize: vi.fn<ImageUploadDependencies["finalize"]>(),
  auth: vi.fn<ImageUploadDependencies["readAuth"]>(),
};

const adminPOST = (request: Request) =>
  uploadEditorImage(request, {
    readAuth: h.auth,
    openSession: createRequestSessionClient,
    issue: h.issue,
    finalize: h.finalize,
  });

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const ASSET = "33333333-3333-4333-8333-333333333333";

function ctx(
  role: "staff" | "missionary" | "donor",
  isAuthenticated = true,
): AuthModule.AuthContext {
  const memberships =
    role === "staff"
      ? [
          {
            tenantId: TENANT,
            role: "staff" as const,
            staffRole: "member_care" as const,
            isActive: true,
            isTenantAdmin: false,
          },
        ]
      : membershipsForRole(role, TENANT);

  return {
    userId: USER,
    tenantId: TENANT,
    profileId: USER,
    email: "u@example.test",
    role,
    memberships,
    isAuthenticated,
  };
}

function staffRoleCtx(
  staffRole: "finance" | "development" | "hr" | "mobilizer" | "member_care",
  options: { isTenantAdmin?: boolean; assignmentId?: string } = {},
): AuthModule.AuthContext {
  const assignmentId =
    options.assignmentId ?? "55555555-5555-4555-8555-555555555555";

  return {
    userId: USER,
    tenantId: TENANT,
    profileId: USER,
    email: "u@example.test",
    role: options.isTenantAdmin ? "admin" : "staff",
    memberships: [
      {
        tenantId: TENANT,
        role: "staff",
        staffRole,
        isActive: true,
        isTenantAdmin: options.isTenantAdmin === true,
      },
    ],
    assignment: {
      assignmentId,
      userId: USER,
      revision: "1",
      tenantId: TENANT,
      membershipRole: "staff",
      staffRole,
      isTenantAdmin: options.isTenantAdmin === true,
    },
    assignmentDenial: null,
    isAuthenticated: true,
  };
}

function ambiguousCtx(): AuthModule.AuthContext {
  return {
    userId: USER,
    tenantId: null,
    profileId: USER,
    email: "u@example.test",
    role: null,
    memberships: [],
    assignment: null,
    assignmentDenial: "ambiguous",
    scopeRefused: true,
    isAuthenticated: false,
  };
}

function req(
  fields: Record<string, string | File> = {},
  token: string | null = "tok",
) {
  const form = new FormData();
  form.set("purpose", "care-thread");
  form.set(
    "file",
    new File([new Uint8Array(PNG)], "x.svg", { type: "image/png" }),
  );

  for (const [k, v] of Object.entries(fields)) {
    form.set(k, v);
  }

  return new Request("http://localhost/api/upload/editor-image", {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: form,
  });
}

function observeStorage() {
  const client = createServerClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    {
      cookies: { getAll: () => [] },
    },
  );

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  const { storage } = client;
  const bucket = storage.from("cms-media");
  const storagePrototype = Reflect.getPrototypeOf(storage);
  const bucketPrototype = Reflect.getPrototypeOf(bucket);

  if (
    !hasMethod(storagePrototype, storage, "from") ||
    !hasMethod(bucketPrototype, bucket, "uploadToSignedUrl")
  ) {
    throw new Error("Storage methods unavailable");
  }

  return {
    from: vi.spyOn(storagePrototype, "from"),
    upload: vi.spyOn(bucketPrototype, "uploadToSignedUrl"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
  };
}

let observed: ReturnType<typeof observeStorage>;
const transport = vi.fn<typeof fetch>();
let start: Response | undefined;
let staging: string | undefined;
let assignment: string | null;
let uploadFails: boolean;

beforeEach(() => {
  vi.resetAllMocks();
  observed = observeStorage();
  h.auth.mockResolvedValue(ctx("staff"));
  start = undefined;
  staging = undefined;
  assignment = null;
  uploadFails = false;
  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    if (
      url.origin !== "http://127.0.0.1:54321" ||
      request.headers.get("authorization") !== "Bearer tok" ||
      request.headers.get("apikey") !== "test-anon-key" ||
      request.headers.get("x-asym-tenant") !==
        (assignment === null ? null : TENANT) ||
      request.headers.get("x-asym-assignment") !== assignment
    ) {
      throw new Error("Unexpected upload client scope");
    }

    if (
      start &&
      request.method === "POST" &&
      url.pathname === "/rest/v1/rpc/start_care_media_upload" &&
      !url.search
    ) {
      const response = start;
      start = undefined;

      return response;
    }

    if (
      staging &&
      request.method === "PUT" &&
      url.pathname === `/storage/v1/object/upload/sign/cms-media/${staging}` &&
      url.search === "?token=fixture" &&
      request.headers.get("x-upsert") === "false"
    ) {
      staging = undefined;

      if (uploadFails) {
        const bucket = observed.from.mock.results[0];

        if (bucket?.type !== "return") {
          throw new Error("Missing storage bucket");
        }

        bucket.value.throwOnError();

        return Response.json({ message: "bucket secret" }, { status: 400 });
      }

      return Response.json({ Key: url.pathname });
    }

    throw new Error(
      `Unexpected upload request ${request.method} ${url.pathname}`,
    );
  });
  vi.stubGlobal("fetch", transport);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  const issued =
    observed.rpc.mock.calls.length + observed.upload.mock.calls.length;

  const buckets = observed.from.mock.calls.length;
  const uploads = observed.upload.mock.calls.length;
  vi.restoreAllMocks();

  if (issued !== transport.mock.calls.length || buckets !== uploads) {
    throw new Error("Unexpected upload client access");
  }

  const failed = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }
});

describe("#2407a upload/editor-image handler (B), care purposes only since WP7 2a", () => {
  it.each([
    [
      "no session, neither a bearer nor the session cookie (D-18, AL-2671 N6 PR 1: the cookie session counts too)",
      () => req({}, null),
      401,
    ],
    [
      "no public config",
      () => {
        vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");

        return req();
      },
      503,
    ],
    [
      "unresolved session",
      () => {
        h.auth.mockResolvedValue(ctx("staff", false));

        return req();
      },
      401,
    ],
    ["unknown purpose", () => req({ purpose: "covers" }), 400],
    [
      "the retired feed purpose, from a missionary",
      () => {
        h.auth.mockResolvedValue(ctx("missionary"));

        return req({ purpose: "feed" });
      },
      400,
    ],
    [
      "the retired feed purpose, from staff",
      () => req({ purpose: "feed" }),
      400,
    ],
    [
      "donor care-thread",
      () => {
        h.auth.mockResolvedValue(ctx("donor"));

        return req();
      },
      403,
    ],
    [
      "missionary care-note",
      () => {
        h.auth.mockResolvedValue(ctx("missionary"));

        return req({ purpose: "care-note" });
      },
      403,
    ],
    ["missing file", () => req({ file: "not a file" }), 400],
    [
      "svg",
      () =>
        req({ file: new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }) }),
      415,
    ],
  ] as const)("%s -> %i with no storage call", async (_label, make, status) => {
    const res = await adminPOST(make());
    expect(res.status).toBe(status);
    const message: unknown = expect.any(String);
    await expect(res.json()).resolves.toEqual({ error: message });
    expect(observed.from).not.toHaveBeenCalled();
  });

  it.each(["care-thread", "care-note"])(
    "returns a private custody address for %s",
    async (purpose) => {
      const asset = "33333333-3333-4333-8333-333333333333";
      start = Response.json(asset);
      staging = "private-staging";
      h.issue.mockResolvedValue({
        stagingPath: "private-staging",
        token: "fixture",
      });
      h.finalize.mockResolvedValue({ id: asset });

      const res = await adminPOST(
        req({ purpose, path: "ignored", bucket: "profiles" }),
      );

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toMatchObject({
        url: `/api/media/${asset}`,
      });
      const scope = requestScopeHeaders(requestScopeOf(ctx("staff")));

      const requests = transport.mock.calls.map(
        ([input, init]) => new Request(input, init),
      );

      const client = observed.rpc.mock.contexts[0];

      const clientInfo: unknown = expect.stringMatching(
        /^supabase-ssr\/[^ ]+ createServerClient$/,
      );

      expect(client).toHaveProperty("supabaseUrl", "http://127.0.0.1:54321");
      expect(client).toHaveProperty("supabaseKey", "test-anon-key");
      expect(client).toHaveProperty("headers", {
        ...scope,
        Authorization: "Bearer tok",
        "X-Client-Info": clientInfo,
      });
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url).toBe(
        "http://127.0.0.1:54321/rest/v1/rpc/start_care_media_upload",
      );
      expect(requests[0]?.headers.get("apikey")).toBe("test-anon-key");
      expect(requests[0]?.headers.get("authorization")).toBe("Bearer tok");
      expect(
        [...new Headers(requests[0]?.headers)].filter(([name]) =>
          name.startsWith("x-asym-"),
        ),
      ).toEqual(Object.entries(scope));
      expect(observed.rpc).toHaveBeenCalledWith("start_care_media_upload", {
        p_tenant_id: TENANT,
        p_purpose: purpose,
        p_byte_size: PNG.length,
        p_mime_type: "image/png",
      });
      expect(observed.from.mock.calls).toEqual([["cms-media"]]);
      expect(observed.upload).toHaveBeenCalledWith(
        "private-staging",
        "fixture",
        expect.any(File),
        expect.objectContaining({ contentType: "image/png" }),
      );
      expect(h.finalize).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ assetId: asset, lane: "care" }),
      );
    },
  );

  it("maps a 42501 start_care_media_upload refusal to 403 with no storage call", async () => {
    start = Response.json({ code: "42501" }, { status: 403 });
    const res = await adminPOST(req());
    expect(res.status).toBe(403);
    const message: unknown = expect.any(String);
    await expect(res.json()).resolves.toEqual({ error: message });
    expect(h.issue).not.toHaveBeenCalled();
    expect(observed.from).not.toHaveBeenCalled();
  });

  it("maps a storage failure to a generic 502 and logs its name and status, not its text (AL-2422)", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    start = Response.json(USER);
    staging = "staging";
    uploadFails = true;
    h.issue.mockResolvedValue({ stagingPath: "staging", token: "fixture" });
    const res = await adminPOST(req());
    expect(res.status).toBe(502);
    expect(observed.upload.mock.settledResults).toMatchObject([
      { type: "rejected", value: { message: "bucket secret" } },
    ]);
    expect(JSON.stringify(await res.json())).not.toContain("bucket secret");
    expect(logged.mock.calls).toEqual([
      [
        "[upload] image_staging_failed",
        {
          lane: "care",
          errorName: "StorageApiError",
          errorMessage: "Unrecognized storage message",
          status: 400,
        },
      ],
    ]);
  });

  it("refuses an anonymous request with 401 before reading the multipart body", async () => {
    let bodyRead = false;

    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          bodyRead = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );

    const init = {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=x" },
      body: stream,
      duplex: "half",
    } satisfies RequestInit & { duplex: "half" };

    const request = new Request(
      "http://localhost/api/upload/editor-image",
      init,
    );

    const res = await adminPOST(request);

    expect(res.status).toBe(401);
    expect(bodyRead).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(h.auth).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(observed.from).not.toHaveBeenCalled();
  });

  it("refuses an ambiguous assignment with 401 before reading the multipart body", async () => {
    h.auth.mockResolvedValue(ambiguousCtx());
    let bodyRead = false;

    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          bodyRead = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );

    const init = {
      method: "POST",
      headers: {
        authorization: "Bearer tok",
        "content-type": "multipart/form-data; boundary=x",
      },
      body: stream,
      duplex: "half",
    } satisfies RequestInit & { duplex: "half" };

    const request = new Request(
      "http://localhost/api/upload/editor-image",
      init,
    );

    const res = await adminPOST(request);

    expect(res.status).toBe(401);
    expect(res.headers.get("x-asym-scope-refused")).toBe("ambiguous");
    expect(bodyRead).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(h.issue).not.toHaveBeenCalled();
    expect(observed.from).not.toHaveBeenCalled();
  });

  it.each([
    ["finance", staffRoleCtx("finance")],
    ["development", staffRoleCtx("development")],
    ["hr", staffRoleCtx("hr")],
    ["mobilizer", staffRoleCtx("mobilizer")],
    [
      "tenant admin without member_care",
      staffRoleCtx("development", { isTenantAdmin: true }),
    ],
  ] as const)(
    "refuses %s staff with 403 after reading the form and before validating the file, calling start_care_media_upload, or touching storage (W4b-R16)",
    async (_label, nonCareCtx) => {
      h.auth.mockResolvedValue(nonCareCtx);

      const res = await adminPOST(
        req({
          purpose: "care-note",
          file: new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" }),
        }),
      );

      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toEqual({ error: "Forbidden" });
      expect(observed.rpc).not.toHaveBeenCalled();
      expect(h.issue).not.toHaveBeenCalled();
      expect(observed.from).not.toHaveBeenCalled();
    },
  );

  it("refuses a dual-role person under their non-care assignment and admits the same person under their member_care assignment", async () => {
    h.issue.mockResolvedValue({
      stagingPath: "private-staging",
      token: "fixture",
    });
    h.finalize.mockResolvedValue({ id: ASSET });

    h.auth.mockResolvedValueOnce(
      staffRoleCtx("finance", {
        assignmentId: "66666666-6666-4666-8666-666666666661",
      }),
    );
    const denied = await adminPOST(req({ purpose: "care-thread" }));
    expect(denied.status).toBe(403);
    expect(observed.rpc).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(observed.from).not.toHaveBeenCalled();

    start = Response.json(ASSET);
    staging = "private-staging";
    assignment = "66666666-6666-4666-8666-666666666662";
    h.auth.mockResolvedValueOnce(
      staffRoleCtx("member_care", {
        assignmentId: "66666666-6666-4666-8666-666666666662",
      }),
    );
    const admitted = await adminPOST(req({ purpose: "care-thread" }));
    expect(admitted.status).toBe(201);
    expect(observed.rpc).toHaveBeenCalledOnce();
    expect(h.issue).toHaveBeenCalledOnce();
    expect(observed.upload).toHaveBeenCalledOnce();
  });
});
