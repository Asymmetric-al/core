import { requestScopeOf } from "@asym/auth/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminPOST } from "../../../../../packages/api/src/upload/editor-image";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";

const h = vi.hoisted(() => ({
  auth: vi.fn(),
  client: vi.fn(),
  from: vi.fn(),
  upload: vi.fn(),
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));
vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: h.client,
  }),
);

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function ctx(role: string, isAuthenticated = true) {
  return {
    userId: USER,
    tenantId: TENANT,
    profileId: USER,
    email: "u@example.test",
    role,
    memberships: membershipsForRole(role, TENANT),
    isAuthenticated,
  } as unknown as AuthModule.AuthContext;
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
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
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
      () => (vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ""), req()),
      503,
    ],
    [
      "unresolved session",
      () => (h.auth.mockResolvedValue(ctx("staff", false)), req()),
      401,
    ],
    ["unknown purpose", () => req({ purpose: "covers" }), 400],
    [
      "the retired feed purpose, from a missionary",
      () => (
        h.auth.mockResolvedValue(ctx("missionary")),
        req({ purpose: "feed" })
      ),
      400,
    ],
    [
      "the retired feed purpose, from staff",
      () => req({ purpose: "feed" }),
      400,
    ],
    [
      "donor care-thread",
      () => (h.auth.mockResolvedValue(ctx("donor")), req()),
      403,
    ],
    [
      "missionary care-note",
      () => (
        h.auth.mockResolvedValue(ctx("missionary")),
        req({ purpose: "care-note" })
      ),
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
    expect(await res.json()).toEqual({ error: expect.any(String) });
    expect(h.from).not.toHaveBeenCalled();
  });

  it.each([
    ["care-thread", "staff"],
    ["care-note", "admin"],
  ] as const)(
    "stores %s from %s under the caller's folder",
    async (purpose, role) => {
      h.auth.mockResolvedValue(ctx(role));
      const res = await adminPOST(
        req({ purpose, path: "evil", bucket: "profiles" }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as { url: string; path: string };
      expect(body.path).toMatch(
        new RegExp(`^editor/${TENANT}/${USER}/[0-9a-f-]{36}\\.png$`),
      );
      expect(body.url).toBe(`https://cdn/${body.path}`);
      expect(h.client).toHaveBeenCalledWith(
        expect.any(Request),
        requestScopeOf(ctx(role)),
      );
      expect(h.from.mock.calls).toEqual([["document-uploads"]]);
      expect(h.upload).toHaveBeenCalledWith(body.path, expect.any(File), {
        contentType: "image/png",
        upsert: false,
      });
    },
  );

  it("maps a storage failure to a generic 502", async () => {
    h.upload.mockRejectedValue(new Error("bucket secret"));
    const res = await adminPOST(req());
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("bucket secret");
  });
});
