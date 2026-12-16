import { requestScopeOf } from "@asym/auth/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminPOST } from "../../../../../packages/api/src/upload/editor-image";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";

const h = vi.hoisted(() => ({
  issue: vi.fn(),
  finalize: vi.fn(),
  auth: vi.fn(),
  client: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
}));

vi.mock("../../../../../packages/api/src/storage/media-store", () => ({
  issueSignedUpload: h.issue,
  finalizeMediaUpload: h.finalize,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: h.client,
  }),
);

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

beforeEach(() => {
  vi.resetAllMocks();
  h.auth.mockResolvedValue(ctx("staff"));
  h.client.mockResolvedValue({ storage: { from: h.from } });
  h.from.mockReturnValue({
    upload: h.upload,
    getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }),
  });
  h.upload.mockResolvedValue({ data: {}, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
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
    expect(h.from).not.toHaveBeenCalled();
  });

  it.each(["care-thread", "care-note"])(
    "returns a private custody address for %s",
    async (purpose) => {
      const asset = "33333333-3333-4333-8333-333333333333";
      const rpc = vi.fn().mockResolvedValue({ data: asset, error: null });
      h.client.mockResolvedValue({ rpc, storage: { from: h.from } });
      h.from.mockReturnValue({ uploadToSignedUrl: h.upload });
      h.issue.mockResolvedValue({
        assetId: asset,
        stagingPath: "private-staging",
        token: "fixture",
      });
      h.finalize.mockResolvedValue({ id: asset, status: "ready" });

      const res = await adminPOST(
        req({ purpose, path: "ignored", bucket: "profiles" }),
      );

      expect(res.status).toBe(201);
      await expect(res.json()).resolves.toMatchObject({
        url: `/api/media/${asset}`,
      });
      expect(h.client).toHaveBeenCalledWith(
        expect.any(Request),
        requestScopeOf(ctx("staff")),
      );
      expect(rpc).toHaveBeenCalledWith("start_care_media_upload", {
        p_tenant_id: TENANT,
        p_purpose: purpose,
        p_byte_size: PNG.length,
        p_mime_type: "image/png",
      });
      expect(h.from.mock.calls).toEqual([["cms-media"]]);
      expect(h.upload).toHaveBeenCalledWith(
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
    h.client.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: "42501" } }),
      storage: { from: h.from },
    });
    const res = await adminPOST(req());
    expect(res.status).toBe(403);
    const message: unknown = expect.any(String);
    await expect(res.json()).resolves.toEqual({ error: message });
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("maps a storage failure to a generic 502", async () => {
    h.client.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({ data: USER, error: null }),
      storage: { from: h.from },
    });
    h.issue.mockResolvedValue({ stagingPath: "staging", token: "fixture" });
    h.from.mockReturnValue({ uploadToSignedUrl: h.upload });
    h.upload.mockRejectedValue(new Error("bucket secret"));
    const res = await adminPOST(req());
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("bucket secret");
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

    const request = new Request("http://localhost/api/upload/editor-image", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=x" },
      body: stream,
      duplex: "half",
    } as RequestInit);

    const res = await adminPOST(request);

    expect(res.status).toBe(401);
    expect(bodyRead).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(h.auth).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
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

    const request = new Request("http://localhost/api/upload/editor-image", {
      method: "POST",
      headers: {
        authorization: "Bearer tok",
        "content-type": "multipart/form-data; boundary=x",
      },
      body: stream,
      duplex: "half",
    } as RequestInit);

    const res = await adminPOST(request);

    expect(res.status).toBe(401);
    expect(res.headers.get("x-asym-scope-refused")).toBe("ambiguous");
    expect(bodyRead).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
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
      const rpc = vi.fn().mockResolvedValue({ data: ASSET, error: null });
      h.client.mockResolvedValue({ rpc, storage: { from: h.from } });
      h.auth.mockResolvedValue(nonCareCtx);

      const res = await adminPOST(
        req({
          purpose: "care-note",
          file: new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" }),
        }),
      );

      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toEqual({ error: "Forbidden" });
      expect(rpc).not.toHaveBeenCalled();
      expect(h.issue).not.toHaveBeenCalled();
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it("refuses a dual-role person under their non-care assignment and admits the same person under their member_care assignment", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: ASSET, error: null });
    h.client.mockResolvedValue({ rpc, storage: { from: h.from } });
    h.from.mockReturnValue({ uploadToSignedUrl: h.upload });
    h.issue.mockResolvedValue({
      assetId: ASSET,
      stagingPath: "private-staging",
      token: "fixture",
    });
    h.finalize.mockResolvedValue({ id: ASSET, status: "ready" });

    h.auth.mockResolvedValueOnce(
      staffRoleCtx("finance", {
        assignmentId: "66666666-6666-4666-8666-666666666661",
      }),
    );
    const denied = await adminPOST(req({ purpose: "care-thread" }));
    expect(denied.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    expect(h.issue).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();

    h.auth.mockResolvedValueOnce(
      staffRoleCtx("member_care", {
        assignmentId: "66666666-6666-4666-8666-666666666662",
      }),
    );
    const admitted = await adminPOST(req({ purpose: "care-thread" }));
    expect(admitted.status).toBe(201);
    expect(rpc).toHaveBeenCalledOnce();
    expect(h.issue).toHaveBeenCalledOnce();
    expect(h.upload).toHaveBeenCalledOnce();
  });
});
