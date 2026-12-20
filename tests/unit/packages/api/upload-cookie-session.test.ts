import type { Caller } from "./file-route-fixture";
import { createAuthRequests } from "../../auth/next-auth-request";
import { authSessionOf, createAuthContextReader } from "@asym/auth/context";
import type { AuthContextPorts } from "@asym/auth/context";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { connection } from "next/server";
import { cookies, headers } from "next/headers";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createRequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { uploadEditorImage } from "../../../../packages/api/src/upload/editor-image";
import { uploadImage } from "../../../../packages/api/src/upload/image";
import type { ImageUploadDependencies } from "../../../../packages/api/src/upload/image";
import {
  callerTransport,
  checkTransport,
  assignment,
  tenant as TENANT,
  userId as USER,
  hasMethod,
} from "./file-route-fixture";

const SCOPE = { tenantId: TENANT, assignmentId: assignment };
const ASSET_ID = "88888888-8888-4888-8888-888888888888";
const requests = createAuthRequests();

const bearer = vi.fn<AuthContextPorts["openBearerSession"]>(() => {
  throw new Error("Unexpected bearer session");
});

const { getAuthContext } = createAuthContextReader({
  cookies,
  headers,
  connection: async () => {
    await connection();
  },
  openSession: (url, key, options) =>
    authSessionOf(createServerClient<Database>(url, key, options)),
  openBearerSession: bearer,
});

const session = vi.fn(createRequestSessionClient);

const dependencies: ImageUploadDependencies = {
  readAuth: getAuthContext,
  openSession: session,
  issue: async (_auth, { assetId }) => ({
    stagingPath: `tmp/${TENANT}/${assetId}`,
    token: "tok",
  }),
  finalize: async (_auth, { assetId }) => ({ id: assetId }),
};

const caller: Caller = {
  role: "staff",
  token: "cookie-caller",
  userId: USER,
  profileId: USER,
  staffRole: "member_care",
};

const transport = callerTransport(caller, async (input, init) => {
  const req = new Request(input, init);
  const url = new URL(req.url);

  if (req.method === "POST" && !url.search) {
    if (
      caller.role === "donor" &&
      url.pathname === "/rest/v1/rpc/start_donor_avatar_upload"
    ) {
      assert.deepEqual(await req.json(), {
        p_tenant_id: TENANT,
        p_byte_size: 1024,
        p_mime_type: "image/webp",
      });

      return Response.json({ asset_id: ASSET_ID });
    }

    if (
      caller.role === "donor" &&
      url.pathname === "/rest/v1/rpc/admit_donor_avatar_finalize"
    ) {
      assert.deepEqual(await req.json(), {
        p_tenant_id: TENANT,
        p_asset_id: ASSET_ID,
      });

      return Response.json(null);
    }

    if (
      caller.role === "staff" &&
      url.pathname === "/rest/v1/rpc/start_care_media_upload"
    ) {
      assert.deepEqual(await req.json(), {
        p_tenant_id: TENANT,
        p_purpose: "care-note",
        p_byte_size: 1024,
        p_mime_type: "image/webp",
      });

      return Response.json(USER);
    }
  }

  const asset = caller.role === "donor" ? ASSET_ID : USER;

  if (
    req.method === "PUT" &&
    url.pathname ===
      `/storage/v1/object/upload/sign/cms-media/tmp/${TENANT}/${asset}` &&
    url.search === "?token=tok" &&
    init?.body instanceof FormData
  ) {
    const file = init.body.get("");
    assert.instanceOf(file, File);
    assert.strictEqual(file.type, "image/webp");
    assert.strictEqual(file.size, 1024);

    return Response.json({ Key: `tmp/${TENANT}/${asset}` });
  }

  throw new Error(`Unexpected upload ${req.method} ${url.pathname}`);
});

function observeBucket() {
  const { storage } = createServerClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    { cookies: { getAll: () => [] } },
  );

  const prototype = Reflect.getPrototypeOf(storage);

  if (!hasMethod(prototype, storage, "from")) {
    throw new Error("Bucket method unavailable");
  }

  return vi.spyOn(prototype, "from");
}

let from: ReturnType<typeof observeBucket>;

function webp(size = 1024) {
  const bytes = new Uint8Array(size);
  bytes.set(
    Buffer.from(
      "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
      "base64",
    ),
  );
  new DataView(bytes.buffer).setUint32(4, size - 8, true);

  return new File([bytes], "photo.webp", { type: "image/webp" });
}

function cookieRequest(
  path: string,
  fields: Record<string, string>,
  signedIn = true,
) {
  const token = signedIn
    ? Buffer.from(
        JSON.stringify({
          access_token: caller.token,
          refresh_token: "cookie-refresh",
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          expires_in: 3600,
          token_type: "bearer",
          user: { id: USER },
        }),
      ).toString("base64url")
    : "e30";

  const form = new FormData();
  form.set("file", webp());

  for (const [name, value] of Object.entries(fields)) {
    form.set(name, value);
  }

  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      host: "localhost:3000",
      cookie: `sb-127-auth-token=base64-${token}`,
      "x-asym-role-class": caller.role,
    },
    body: form,
  });
}

beforeEach(() => {
  caller.role = "staff";
  vi.stubGlobal("fetch", transport);
  from = observeBucket();
});

afterEach(async () => {
  from.mockRestore();
  vi.unstubAllGlobals();
  await requests.settle();
  checkTransport(transport);
});

describe("AL-2671 N6 PR 1, invariant 3: the upload routes take the request's own session", () => {
  it("stores a donor avatar through custody for a request that carries only its session cookie", async () => {
    caller.role = "donor";

    const request = cookieRequest("/api/upload/image", {
      bucket: "profiles",
      path: "avatars",
    });

    const response = await requests.inRequest(
      request,
      async (req) => await uploadImage(req, dependencies),
    );

    expect(response.status).toBe(201);
    expect(session).toHaveBeenCalledExactlyOnceWith(request, SCOPE);
    expect(from).toHaveBeenCalledWith("cms-media");
    expect(bearer).not.toHaveBeenCalled();
  });

  it("stores an editor image for a staff request that carries only its session cookie", async () => {
    const request = cookieRequest("/api/upload/editor-image", {
      purpose: "care-note",
    });

    const response = await requests.inRequest(
      request,
      async (req) => await uploadEditorImage(req, dependencies),
    );

    expect(response.status).toBe(201);
    expect(session).toHaveBeenCalledExactlyOnceWith(request, SCOPE);
    expect(from).toHaveBeenCalledWith("cms-media");
    expect(bearer).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request with 401 before reading the form", async () => {
    const request = cookieRequest(
      "/api/upload/image",
      { path: "avatars" },
      false,
    );

    const response = await requests.inRequest(
      request,
      async (req) => await uploadImage(req, dependencies),
    );

    expect(request.bodyUsed).toBe(false);

    expect(response.status).toBe(401);
    expect(session).not.toHaveBeenCalled();
  });
});
