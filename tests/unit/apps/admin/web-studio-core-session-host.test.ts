import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openCoreSession } from "../../../../apps/admin/src/cms/tenancy/core-session";

import config from "../../../../apps/admin/payload.config";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { createServerClient } from "../../../../packages/database/node_modules/@supabase/ssr/dist/module/index.js";
import type { Database } from "@asym/database/types";

const USER = "00000000-0000-4000-8000-0000000000a1";

const ACTOR = {
  id: USER,
  collection: "principal-links",
  tenantId: "00000000-0000-0000-0000-000000000002",
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  staffRole: "development",
  isTenantAdmin: false,
};

const names: string[] = [];

type CreateClient = NonNullable<
  NonNullable<Parameters<typeof openCoreSession>[1]>["createClient"]
>;

let unexpected: Error | undefined;

const fakeClient = vi.fn<CreateClient>((url, key, options) => {
  names.push(options.cookieOptions.name);

  const client = createServerClient<Database>(url, key, {
    ...options,
    global: {
      ...options.global,
      fetch: async () => {
        unexpected = new Error("Unexpected session transport");

        throw unexpected;
      },
    },
  });

  vi.spyOn(client.auth, "getSession").mockResolvedValue({
    data: {
      session: {
        user: {
          id: USER,
          aud: "authenticated",
          app_metadata: {},
          user_metadata: {},
          created_at: "2026-11-01T00:00:00.000Z",
        },
        access_token: "offline-user",
        refresh_token: "offline-refresh",
        expires_in: 3600,
        token_type: "bearer",
      },
    },
    error: null,
  });

  return client;
});

async function payloadRequest(url: string, cookie: string) {
  const payload = new BasePayload();
  payload.config = await config;

  return await createPayloadRequest({
    payload,
    req: { url, headers: new Headers({ cookie }) },
    user: ACTOR,
  });
}

beforeEach(() => {
  names.length = 0;
  fakeClient.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("AL-2671 N6 PR 1: Web Studio names the session cookie from its request as every server site does", () => {
  it("a request that carries no Host header is judged by its own address: loopback HTTP keeps the plain name", async () => {
    const session = await openCoreSession(
      await payloadRequest(
        "http://127.0.0.1:3001/web-studio/api/web-studio/media/register",
        "sb-127-auth-token=base64-e30",
      ),
      { createClient: fakeClient },
    );

    expect(names).toEqual(["sb-127-auth-token"]);
    expect(session?.tenantId).toBe(ACTOR.tenantId);
  });

  it("over HTTPS with no Host header the name carries __Host-, as it does with one", async () => {
    await openCoreSession(
      await payloadRequest(
        "https://admin.example.org/web-studio/api/web-studio/media/register",
        "__Host-sb-127-auth-token=base64-e30",
      ),
      { createClient: fakeClient },
    );
    expect(names).toEqual(["__Host-sb-127-auth-token"]);
  });
});
