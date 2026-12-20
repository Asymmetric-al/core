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
import sharp from "sharp";
import { createAuthRequests } from "../../auth/next-auth-request";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { existsSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEMO } from "./harness";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import { requestScopeOf } from "@asym/auth/context";

import type * as AuthModule from "@asym/auth/context";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  adminPOST,
  uploadEditorImage,
} from "../../../../packages/api/src/upload/editor-image";

const adminKey = vi.hoisted(() => {
  const key = "offline-editor-audit";
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", key);

  return key;
});

const failures: unknown[] = [];
let storageFailure = false;

let h: ReturnType<typeof editorSession>;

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

const cookieName = `sb-${new URL(projectUrl).hostname.split(".")[0]}-auth-token`;
const BROWSER_SESSION = `${cookieName}=base64-e30`;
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

  const memberships: AuthModule.AuthContext["memberships"] = staff
    ? [
        {
          tenantId: TENANT,
          role: "staff",
          staffRole: "member_care",
          isActive: true,
        },
      ]
    : membershipsForRole(role, tenantId);

  const membership = memberships[0];

  if (!membership) {
    throw new Error("Missing editor membership");
  }

  return {
    userId: USER,
    tenantId,
    profileId: "33333333-3333-4333-8333-333333333333",
    email: "caller@example.test",
    role,
    // AL-2675: authority is the membership the request acts under. A
    // super_admin acts under the flagged staff row the backfill gives it in its
    // tenant (the demo tenant when its profile had none).
    memberships,
    assignment: {
      userId: USER,
      tenantId,
      assignmentId: "55555555-5555-4555-8555-555555555555",
      revision: "1",
      membershipRole: membership.role,
      staffRole: membership.staffRole,
      isTenantAdmin: membership.isTenantAdmin ?? false,
    },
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

  expect(mod.POST).toBe(adminPOST);

  return await uploadEditorImage(req, {
    readAuth: async (input) => {
      if (!input) {
        throw new Error("Expected the upload request");
      }

      return await h.auth(input);
    },
    openSession: h.client,
    issue: async () => ({ stagingPath: "server-staging", token: "signed" }),
    finalize: async () => ({ id: ASSET }),
  });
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
  expect(requestScopeOf(ctx)).toEqual({
    tenantId: TENANT,
    assignmentId: "55555555-5555-4555-8555-555555555555",
  });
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

function editorSession() {
  const auth = vi.fn(
    async (_request: Request): Promise<AuthModule.AuthContext> =>
      ctxFor("staff"),
  );

  const session = createFakeSupabaseClient(async (input, init) => {
    try {
      const req = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(req.url);

      if (
        origin !== FAKE_SUPABASE_URL ||
        req.headers.get("authorization") !== "Bearer anon-key"
      ) {
        throw new Error("Unexpected media caller");
      }

      if (
        req.method === "POST" &&
        pathname === "/rest/v1/rpc/start_care_media_upload"
      ) {
        const actor = await firstActor();

        return actor.role === "staff"
          ? Response.json(ASSET)
          : Response.json({ code: "42501" }, { status: 403 });
      }

      if (
        req.method === "PUT" &&
        pathname ===
          "/storage/v1/object/upload/sign/cms-media/server-staging" &&
        searchParams.get("token") === "signed" &&
        req.headers.get("x-upsert") === "false"
      ) {
        const staged = (await req.formData()).get("");
        const original = h.upload.mock.calls.at(-1)?.[2];

        if (
          !(staged instanceof File) ||
          !(original instanceof File) ||
          staged.type !== original.type ||
          !Buffer.from(await staged.arrayBuffer()).equals(
            Buffer.from(await original.arrayBuffer()),
          )
        ) {
          throw new Error("Unexpected signed upload body");
        }

        if (storageFailure) {
          return Response.json({ message: "private detail" }, { status: 400 });
        }

        return Response.json({ Key: "cms-media/server-staging" });
      }

      throw new Error("Unexpected media request");
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });

  const rpc = vi.spyOn(session, "rpc");
  const bucket = session.storage.from("cms-media");

  const from = vi.spyOn(session.storage, "from").mockImplementation((name) => {
    if (name !== "cms-media") {
      const error = new Error("Unexpected editor bucket");
      failures.push(error);
      throw error;
    }

    return bucket;
  });

  const upload = vi.spyOn(bucket, "uploadToSignedUrl");
  const publicUrl = vi.spyOn(bucket, "getPublicUrl");

  const client = vi.fn(
    async (_request: Request, _scope: ReturnType<typeof requestScopeOf>) =>
      session,
  );

  return { auth, rpc, client, from, upload, publicUrl };
}

beforeEach(() => {
  storageFailure = false;
  h = editorSession();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("No live services"),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  const requests = vi.mocked(globalThis.fetch).mock.calls;
  vi.restoreAllMocks();

  if (failures.length > 0) {
    throw new AggregateError(failures.splice(0), "Unexpected upload request");
  }

  if (requests.length > 0) {
    throw new Error("Editor uploads must not contact live services");
  }
});

describe.each(MOUNTS)("#2407a criterion 12 [A] %s mount", (mount) => {
  it("#2407a criterion 12: a request with no session, neither a bearer nor the session cookie, returns 401 before auth or client lookup", async () => {
    const mod = await routeModules[mount]();
    expect((await mod.POST(request({ token: null, cookie: "" }))).status).toBe(
      401,
    );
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
    h.client.mockRejectedValue(new Error("Missing public config"));
    const mod = await routeModules[mount]();
    expect((await mod.POST(request())).status).toBe(503);
    await rejected(mount, request(), 503);
    expect(h.client).not.toHaveBeenCalled();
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

      if (!(uploaded instanceof File)) {
        throw new TypeError("Expected the verified file");
      }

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
    storageFailure = true;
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

const membership = "55555555-5555-4555-8555-555555555555";
const stagingKey = `cms-media/tmp/${TENANT}/${ASSET}`;
const signedPath = `/storage/v1/object/upload/sign/${stagingKey}`;

function mediaAsset(size: number, staged: boolean) {
  const now = "2026-12-17T00:00:00Z";

  return {
    id: ASSET,
    tenant_id: TENANT,
    status: staged ? "ready" : "uploading",
    declared_byte_size: size,
    declared_mime_type: "image/png",
    mime_type: staged ? "image/png" : null,
    content_hash: null,
    master_key: null,
    variants: {},
    byte_size: staged ? size : null,
    width: staged ? 3 : null,
    height: staged ? 3 : null,
    created_by: USER,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    purge_after: null,
    care_purpose: "care-thread",
  };
}

async function mediaAdmin(req: Request, size: number, staged: boolean) {
  const { pathname, searchParams } = new URL(req.url);
  expect(req.headers.get("authorization")).toBe(`Bearer ${adminKey}`);

  switch (`${req.method} ${pathname}`) {
    case "GET /rest/v1/media_assets":
    case "PATCH /rest/v1/media_assets": {
      expect(searchParams.get("tenant_id")).toBe(`eq.${TENANT}`);
      expect(searchParams.get("id")).toBe(`eq.${ASSET}`);

      if (req.method === "GET") {
        return Response.json([mediaAsset(size, staged)]);
      }

      expect(searchParams.get("created_by")).toBe(`eq.${USER}`);
      expect(searchParams.get("status")).toBe("eq.uploading");

      return Response.json([{ id: ASSET }]);
    }

    case "POST /rest/v1/rpc/prepare_media_upload_token": {
      await expect(req.json()).resolves.toEqual({
        p_tenant_id: TENANT,
        p_asset_id: ASSET,
      });

      return Response.json({ outcome: "prepared" });
    }

    case `POST ${signedPath}`: {
      return Response.json({
        url: `/object/upload/sign/${stagingKey}?token=signed`,
      });
    }

    default: {
      throw new Error(`Unexpected media admin request: ${pathname}`);
    }
  }
}

type MountedCase =
  | "cookie"
  | "bearer"
  | "wrong role"
  | "wrong tenant"
  | "storage failure";

function editorTransport(bytes: Buffer, scenario: MountedCase) {
  const sent: string[] = [];
  let staged = false;

  const transport: typeof fetch = async (input, init) => {
    try {
      const req = new Request(input, init);
      const { origin, pathname, searchParams } = new URL(req.url);
      const operation = `${req.method} ${pathname}`;
      sent.push(operation);
      expect(origin).toBe(projectUrl);

      if (req.headers.get("apikey") === adminKey) {
        return await mediaAdmin(req, bytes.length, staged);
      }

      expect(req.headers.get("apikey")).toBe("test-anon-key");
      expect(req.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);

      switch (operation) {
        case "GET /auth/v1/user": {
          return Response.json({ id: USER });
        }

        case "GET /rest/v1/profiles": {
          expect(searchParams.get("user_id")).toBe(`eq.${USER}`);

          return Response.json({ id: USER });
        }

        case "POST /rest/v1/rpc/current_user_assignments": {
          return Response.json([
            {
              id: membership,
              user_id: USER,
              tenant_id: scenario === "wrong tenant" ? USER : TENANT,
              role: "staff",
              staff_role: scenario === "wrong role" ? "finance" : "member_care",
              is_tenant_admin: false,
              updated_at: "1",
            },
          ]);
        }

        default: {
          expect(req.headers.get("x-asym-tenant")).toBe(TENANT);
          expect(req.headers.get("x-asym-assignment")).toBe(membership);
          break;
        }
      }

      switch (operation) {
        case "POST /rest/v1/rpc/start_care_media_upload": {
          await expect(req.json()).resolves.toEqual({
            p_purpose: "care-thread",
            p_tenant_id: TENANT,
            p_mime_type: "image/png",
            p_byte_size: bytes.length,
          });

          return Response.json(ASSET);
        }

        case `PUT ${signedPath}`: {
          expect(searchParams.get("token")).toBe("signed");
          expect(req.headers.get("x-upsert")).toBe("false");
          const file = (await req.formData()).get("");

          if (!(file instanceof File)) {
            throw new TypeError("Missing staged file");
          }

          expect(file.type).toBe("image/png");
          expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);

          if (scenario === "storage failure") {
            return Response.json(
              { message: "private detail" },
              { status: 400 },
            );
          }

          staged = true;

          return Response.json({ Key: stagingKey });
        }

        case "POST /rest/v1/rpc/admit_care_media_finalize": {
          expect(staged).toBe(true);
          await expect(req.json()).resolves.toEqual({ p_asset_id: ASSET });

          return Response.json(true);
        }

        default: {
          throw new Error(`Unexpected mounted editor request: ${operation}`);
        }
      }
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  return { sent, transport };
}

async function mountedUpload(scenario: MountedCase) {
  const mod = await routeModules.admin();
  expect(mod.POST).toBe(adminPOST);

  const bytes = await sharp({
    create: { width: 3, height: 3, channels: 3, background: "#123456" },
  })
    .png()
    .toBuffer();

  const cookieSession = Buffer.from(
    JSON.stringify({
      access_token: TOKEN,
      refresh_token: "offline-refresh",
      expires_at: 4_102_444_800,
      user: { id: USER },
    }),
  ).toString("base64url");

  const req = request({
    file: new File([new Uint8Array(bytes)], "client-name.html", {
      type: "image/png",
    }),
    ...(scenario === "cookie"
      ? { cookie: `${cookieName}=base64-${cookieSession}` }
      : { cookie: "", token: TOKEN }),
  });

  expect(req.headers.has("authorization")).toBe(scenario !== "cookie");
  expect(req.headers.has("cookie")).toBe(scenario === "cookie");
  req.headers.set("host", "localhost:4000");
  req.headers.set("x-asym-role-class", "staff");
  req.headers.set("x-asym-tenant", TENANT);
  req.headers.set("x-asym-assignment", membership);
  req.headers.set("sec-fetch-site", "same-origin");
  const requests = createAuthRequests();
  const { sent, transport } = editorTransport(bytes, scenario);
  stubSupabasePublicEnv(projectUrl, "test-anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", adminKey);
  vi.stubGlobal("fetch", transport);

  try {
    const response = await requests.inRequest(req, mod.POST);
    expect(sent).toContain("GET /auth/v1/user");

    return { response, sent };
  } finally {
    try {
      await requests.settle();
    } finally {
      vi.unstubAllGlobals();
    }
  }
}

describe("#2407a criterion 12 [A] mounted editor upload", () => {
  it.each<MountedCase>(["cookie", "bearer"])(
    "signs, stages and admits a PNG with only the %s",
    async (scenario) => {
      const { response, sent } = await mountedUpload(scenario);
      expect(response.status).toBe(201);
      const path = `/api/media/${ASSET}`;
      await expect(response.json()).resolves.toEqual({ url: path, path });
      expect(sent).toContain("POST /rest/v1/rpc/start_care_media_upload");
      expect(sent).toContain("POST /rest/v1/rpc/prepare_media_upload_token");
      expect(sent).toContain(`POST ${signedPath}`);
      expect(sent).toContain(`PUT ${signedPath}`);
      expect(sent).toContain("POST /rest/v1/rpc/admit_care_media_finalize");
    },
  );

  it.each<[MountedCase, number]>([
    ["wrong role", 403],
    ["wrong tenant", 401],
  ])("refuses the %s before staging", async (scenario, status) => {
    const { response, sent } = await mountedUpload(scenario);
    expect(response.status).toBe(status);
    await expect(response.text()).resolves.not.toMatch(
      /private detail|audit unavailable/,
    );
    expect(sent).not.toContain("POST /rest/v1/rpc/start_care_media_upload");
    expect(sent).not.toContain(`PUT ${signedPath}`);
    expect(sent).not.toContain("POST /rest/v1/rpc/admit_care_media_finalize");
  });

  it("returns a generic 502 without admitting a failed storage write", async () => {
    const { response, sent } = await mountedUpload("storage failure");
    expect(response.status).toBe(502);
    await expect(response.text()).resolves.not.toMatch(
      /private detail|audit unavailable/,
    );
    expect(sent).toContain(`PUT ${signedPath}`);
    expect(sent).not.toContain("POST /rest/v1/rpc/admit_care_media_finalize");
  });
});
