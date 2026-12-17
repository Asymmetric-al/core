/**
 * #2407 PR (a) criteria 12 and 23 [A]: POST /api/upload/editor-image on the
 * admin mount, the only one since WP7 2a, through its route module (dynamic
 * import, so the file loads on develop and each case fails on its own).
 * Seams (same as issue-2308/upload-image): @asym/auth/context getAuthContext
 * and createBearerSupabaseClient are mocked; storage is a recorder.
 * Mutants: M13 (client text in key / upsert) c12 success cases, M14 c12
 * type/size cases, M22 criterion 23.
 *
 * D-18 (AL-2671 N6 PR 1, invariant 3): no page script holds a session token,
 * so the route acts as the request's own session, a bearer or the HttpOnly
 * session cookie, through `createRequestSessionClient`, the seam mocked here
 * in place of createBearerSupabaseClient. Criterion 12's first case refuses a
 * request that carries no session at all, as strictly as it refused one with
 * no bearer; a stored image checks the client is made for the request itself
 * under its resolved scope, where it checked the token.
 * Fix round 1, R2: a request carries what a browser now sends, the
 * session cookie alone; a bearer is sent only where a case names one.
 */
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { existsSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO } from "./harness";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import { requestScopeOf } from "@asym/auth/context";

import type * as AuthModule from "@asym/auth/context";

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  auth: vi.fn<(req: Request) => Promise<AuthModule.AuthContext>>(),
  client: vi.fn(),
  from: vi.fn(),
  upload:
    vi.fn<
      (
        path: string,
        token: string,
        file: File,
        options: { contentType: string; upsert?: boolean },
      ) => Promise<
        | { data: { path: string }; error: null }
        | { data: null; error: { message: string } }
      >
    >(),
  publicUrl: vi.fn(),
}));

vi.mock("../../../../packages/api/src/storage/media-store", () => ({
  issueSignedUpload: async () => ({
    stagingPath: "server-staging",
    token: "signed",
  }),
  finalizeMediaUpload: async () => ({ id: ASSET }),
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: h.auth,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: h.client,
  }),
);

const MOUNTS = ["admin"] as const;

type Mount = (typeof MOUNTS)[number];

const routeModules = {
  admin: () =>
    import("../../../../apps/admin/app/api/upload/editor-image/route"),
};

const route = (mount: Mount) =>
  `apps/${mount}/app/api/upload/editor-image/route.ts`;

const TOKEN = "acceptance-caller-token";
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;

if (projectUrl === undefined) {
  throw new TypeError("Missing projectUrl");
}

const BROWSER_SESSION = `sb-${new URL(projectUrl).hostname.split(".")[0]}-auth-token=base64-e30`;
const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const ASSET = "44444444-4444-4444-8444-444444444444";

const signatures = {
  "image/jpeg": [0xff, 0xd8, 0xff, 0xe0],
  "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  "image/gif": [...Buffer.from("GIF89a")],
  "image/webp": [...Buffer.from("RIFF\0\0\0\0WEBP")],
};

/** Signature-valid bytes of `type`; the client file name always lies (.html). */
function image(type: keyof typeof signatures = "image/webp", size = 1024) {
  const bytes = new Uint8Array(size);
  bytes.set(signatures[type]);

  return new File([bytes], "client-name.html", { type });
}

type Actor =
  | "staff"
  | "admin"
  | "super_admin"
  | "super_admin (no tenant)"
  | "missionary"
  | "donor";

const ACTORS: Actor[] = [
  "staff",
  "admin",
  "super_admin",
  "super_admin (no tenant)",
  "missionary",
  "donor",
];

const STAFFISH: Actor[] = [
  "staff",
  "admin",
  "super_admin",
  "super_admin (no tenant)",
];

/** AuthContext per actor; ctx.tenantId is the demo tenant for S (context.ts:281-300). */
function ctxFor(actor: Actor): AuthModule.AuthContext {
  const role = actor === "super_admin (no tenant)" ? "super_admin" : actor;
  const staff = actor === "staff";
  const tenantId = actor === "super_admin (no tenant)" ? DEMO : TENANT;

  return {
    userId: USER,
    tenantId,
    profileId: "33333333-3333-4333-8333-333333333333",
    email: "caller@example.test",
    role,
    // AL-2675: authority is the membership the request acts under. A
    // super_admin acts under the flagged staff row the backfill gives it in its
    // tenant (the demo tenant when its profile had none).
    memberships: staff
      ? [
          {
            tenantId: TENANT,
            role: "staff",
            staffRole: "member_care",
            isActive: true,
          },
        ]
      : membershipsForRole(role, tenantId),
    isAuthenticated: true,
  };
}

function request({
  file = image(),
  purpose = "care-thread",
  token = null,
  cookie = BROWSER_SESSION,
  length,
}: {
  file?: File | null;
  purpose?: string | null;
  token?: string | null;
  cookie?: string;
  length?: string;
} = {}) {
  const form = new FormData();

  if (file) {
    form.set("file", file);
  }

  if (purpose !== null) {
    form.set("purpose", purpose);
  }

  // Client text that must never reach the key or bucket.
  for (const [k, v] of Object.entries({
    path: "../../evil",
    bucket: "profiles",
    name: "evil",
    tenantId: "other-tenant",
    userId: "other-user",
  })) {
    form.set(k, v);
  }

  const headers = new Headers(cookie ? { cookie } : {});

  if (token !== null) {
    headers.set("authorization", `Bearer ${token}`);
  }

  if (length !== undefined) {
    headers.set("content-length", length);
  }

  return new Request("http://localhost:4000/api/upload/editor-image", {
    method: "POST",
    headers,
    body: form,
  });
}

async function post(mount: Mount, req: Request) {
  expect(
    existsSync(route(mount)),
    `${route(mount)} missing: #2407a upload route not implemented`,
  ).toBe(true);

  const mod = await routeModules[mount]();

  return await mod.POST(req);
}

async function rejected(mount: Mount, req: Request, status: number) {
  const response = await post(mount, req);
  expect(response.status).toBe(status);
  const error: unknown = expect.any(String);
  await expect(response.json()).resolves.toEqual({ error });
}

async function firstActor() {
  const result = h.auth.mock.results[0];

  if (!result || result.type !== "return") {
    throw new TypeError("Missing auth result");
  }

  return await result.value;
}

async function stored(mount: Mount, req: Request, ext = "webp") {
  const response = await post(mount, req);
  expect(response.status).toBe(201);
  const path = `/api/media/${ASSET}`;
  await expect(response.json()).resolves.toEqual({ path, url: path });
  const ctx = await firstActor();
  expect(h.client).toHaveBeenCalledWith(req, requestScopeOf(ctx));
  expect(h.rpc).toHaveBeenCalledWith(
    "start_care_media_upload",
    expect.objectContaining({ p_tenant_id: ctx.tenantId }),
  );
  expect(h.from.mock.calls).toEqual([["cms-media"]]);
  expect(h.upload).toHaveBeenCalledExactlyOnceWith(
    "server-staging",
    "signed",
    expect.anything(),
    {
      contentType: `image/${ext === "jpg" ? "jpeg" : ext}`,
      upsert: false,
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  h.auth.mockImplementation(async () => ctxFor("staff"));
  h.rpc.mockImplementation(async () => {
    const actor = await firstActor();

    return actor.role === "staff"
      ? { data: ASSET, error: null }
      : { data: null, error: { code: "42501" } };
  });
  h.client.mockResolvedValue({ rpc: h.rpc, storage: { from: h.from } });
  h.from.mockReturnValue({
    uploadToSignedUrl: h.upload,
    getPublicUrl: h.publicUrl,
  });
  h.upload.mockImplementation(async (path: string) => ({
    data: { path },
    error: null,
  }));
  vi.spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("No live services"),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  const requests = vi.mocked(globalThis.fetch).mock.calls;
  vi.restoreAllMocks();

  if (requests.length > 0) {
    throw new Error("Editor uploads must not contact live services");
  }
});

describe.each(MOUNTS)("#2407a criterion 12 [A] %s mount", (mount) => {
  it("#2407a criterion 12: a request with no session, neither a bearer nor the session cookie, returns 401 before auth or client lookup", async () => {
    await rejected(mount, request({ token: null, cookie: "" }), 401);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.auth).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: an unresolved bearer returns 401 without storage", async () => {
    h.auth.mockImplementation(async () => ({
      ...ctxFor("missionary"),
      isAuthenticated: false,
      userId: null,
    }));
    await rejected(mount, request({ token: "unresolvable" }), 401);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: missing public config returns 503", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    h.client.mockResolvedValue(null);
    await rejected(mount, request(), 503);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it.each([null, "avatars", "editor", "../feed", "FEED", "feed"])(
    "#2407a criterion 12: purpose %s returns 400",
    async (purpose) => {
      await rejected(mount, request({ purpose }), 400);
      expect(h.upload).not.toHaveBeenCalled();
    },
  );

  it("#2407a criterion 12: care-thread from a donor returns 403 without storage", async () => {
    h.auth.mockImplementation(async () => ctxFor("donor"));
    await rejected(mount, request(), 403);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: missing file returns 400", async () => {
    await rejected(mount, request({ file: null }), 400);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it.each([
    ["text/plain", new File(["text"], "t.txt", { type: "text/plain" })],
    ["image/svg+xml", new File(["<svg/>"], "t.svg", { type: "image/svg+xml" })],
    [
      "image/png declared over non-PNG bytes",
      new File(["not PNG"], "f.png", { type: "image/png" }),
    ],
  ])("#2407a criterion 12: %s returns 415 (M14)", async (_label, file) => {
    await rejected(mount, request({ file }), 415);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: 4,000,000 bytes succeed; one more byte, or an oversize declared Content-Length, returns 413 before storage (M14)", async () => {
    const atLimit = request({ file: image("image/webp", 4_000_000) });
    expect((await atLimit.clone().arrayBuffer()).byteLength).toBeLessThan(
      4_500_000,
    );
    await stored(mount, atLimit);
    expect(h.publicUrl).not.toHaveBeenCalled();
    h.from.mockClear();
    h.upload.mockClear();

    const refused = await post(
      mount,
      request({ file: image("image/webp", 4_000_001) }),
    );

    expect(refused.status).toBe(413);
    await expect(refused.json()).resolves.toEqual({
      error: "Image file must be 4 MB or smaller.",
    });
    await rejected(mount, request({ length: String(6 * 1024 * 1024) }), 413);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: a streamed body past the cap with an understated Content-Length returns 413 (M14)", async () => {
    const form = await request({
      file: image("image/webp", 4_000_000),
    }).formData();

    form.set("padding", "x".repeat(128 * 1024));
    const encoded = new Response(form);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    let sent = 0;

    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= bytes.length) {
          c.close();

          return;
        }

        c.enqueue(bytes.subarray(sent, (sent += 16 * 1024)));
      },
    });

    const headers = new Headers(encoded.headers);
    headers.set("authorization", `Bearer ${TOKEN}`);
    headers.set("content-length", "1000");

    const init = {
      method: "POST",
      headers,
      body,
      duplex: "half",
    } satisfies RequestInit & { duplex: "half" };

    const req = new Request(
      "http://localhost:4000/api/upload/editor-image",
      init,
    );

    await rejected(mount, req, 413);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.from).not.toHaveBeenCalled();
  });

  it.each([
    ["image/jpeg", "jpg"],
    ["image/png", "png"],
    ["image/webp", "webp"],
  ] as const)(
    "#2407a criterion 12: care-thread %s stages the verified %s bytes, never the client name, path, bucket or ids (M13)",
    async (type, ext) => {
      const file = image(type);
      const req = request({ file });
      await stored(mount, req, ext);
      expect(h.publicUrl).not.toHaveBeenCalled();
      expect(h.auth).toHaveBeenCalledWith(req);
      const call = h.upload.mock.calls[0];

      if (call === undefined) {
        throw new TypeError("Missing call");
      }

      const uploaded = call[2];
      await expect(new Response(uploaded).arrayBuffer()).resolves.toEqual(
        await file.arrayBuffer(),
      );
    },
  );

  it("refuses a GIF before staging bytes", async () => {
    await rejected(mount, request({ file: image("image/gif") }), 415);
    expect(h.upload).not.toHaveBeenCalled();
  });

  it("#2407a criterion 12: storage failure returns a generic 502 that never echoes storage detail", async () => {
    h.upload.mockResolvedValue({
      data: null,
      error: { message: "private detail" },
    });
    const response = await post(mount, request());
    expect(response.status).toBe(502);
    const body: unknown = await response.json();

    if (!isRecord(body)) {
      throw new TypeError("Expected an error response");
    }

    const error: unknown = expect.any(String);
    expect(body).toEqual({ error });
    expect(body.error).not.toContain("private detail");
    expect(h.upload).toHaveBeenCalledOnce();
  });
});

describe("#2407a criterion 12 [A] admin mount, care purposes (interim r1.1)", () => {
  it.each(["care-thread", "care-note"])(
    "stores %s for an admitted Member Care assignment",
    async (purpose) => {
      await stored("admin", request({ purpose }));
      expect(h.publicUrl).not.toHaveBeenCalled();
    },
  );

  it.each(STAFFISH.filter((actor) => actor !== "staff"))(
    "rejects %s before calling start_care_media_upload or storage when the selected assignment lacks care.access (D-18, W4b-R16)",
    async (actor) => {
      h.auth.mockImplementation(async () => ctxFor(actor));
      await rejected("admin", request(), 403);
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.rpc).not.toHaveBeenCalled();
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["care-thread", "missionary"],
    ["care-thread", "donor"],
    ["care-note", "missionary"],
    ["care-note", "donor"],
  ] as const)(
    "#2407a criterion 12: %s from %s returns 403 without storage",
    async (purpose, actor) => {
      h.auth.mockImplementation(async () => ctxFor(actor));
      await rejected("admin", request({ purpose }), 403);
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.from).not.toHaveBeenCalled();
    },
  );
});

describe("#2407a criterion 23 [A], since WP7 2a: the missionary app has no editor-image route at all", () => {
  it.each(ACTORS)(
    "#2407a criterion 23: no route takes a care or feed image from %s in the missionary app",
    () => {
      expect(
        existsSync("apps/missionary/app/api/upload/editor-image/route.ts"),
      ).toBe(false);
    },
  );
});
