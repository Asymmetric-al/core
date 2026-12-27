import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createRequestStoreForAPI } from "next/dist/server/async-storage/request-store";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET } from "../../../packages/api/src/auth/session";

const USER = {
  id: "0a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  email: "ada@example.test",
};

const PREVIOUS_EMAIL = "previous@example.test";

const PROFILE = {
  id: "p-1",
  user_id: USER.id,
  email: USER.email,
  first_name: "Ada",
  last_name: "Lovelace",
  display_name: null,
  avatar_url: null,
};

const PROFILE_ROW = new Map(
  Object.entries({ ...PROFILE, email: PREVIOUS_EMAIL }),
);

function inRequest<T>(request: NextRequest, read: () => Promise<T>) {
  const store = createRequestStoreForAPI(
    request,
    request.nextUrl,
    { tags: [], expirationsByCacheKind: new Map() },
    undefined,
    undefined,
    undefined,
  );

  const work = createWorkStore({
    page: request.nextUrl.pathname,
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 60 } },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
      waitUntil: undefined,
      onClose: vi.fn<(callback: () => void) => void>(),
      onAfterTaskError: undefined,
    },
  });

  return workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(store, read),
  );
}

const token = "fixture-access";

function cookieFor(userId: string) {
  const session = {
    access_token: token,
    refresh_token: "fixture-refresh",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: userId, email: PREVIOUS_EMAIL },
  };

  return `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

const reads: Request[] = [];
const unexpected: string[] = [];
let signedIn = true;
let denied = false;
const requestHeaderReads = vi.fn<(name: string) => void>();

beforeEach(() => {
  signedIn = true;
  denied = false;
  reads.length = 0;
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://profile.example.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "profile-anon");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);

      if (
        req.headers.get("apikey") === "profile-anon" &&
        req.headers.get("authorization") === `Bearer ${token}` &&
        req.method === "GET" &&
        !req.headers.has("x-asym-tenant") &&
        !req.headers.has("x-asym-assignment")
      ) {
        if (
          req.url === "https://profile.example.test/auth/v1/user" &&
          signedIn
        ) {
          reads.push(req);

          return Response.json(USER);
        }

        if (
          url.origin === "https://profile.example.test" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${USER.id}` &&
          url.searchParams.size === 2 &&
          signedIn
        ) {
          reads.push(req);

          const columns = url.searchParams.get("select")?.split(",") ?? [];

          return denied
            ? Response.json({ code: "42501" }, { status: 403 })
            : Response.json([
                Object.fromEntries(
                  columns.map((column) => [column, PROFILE_ROW.get(column)]),
                ),
              ]);
        }
      }

      unexpected.push(`${req.method} ${req.url}`);
      throw new Error("Unexpected session request");
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  assert.deepEqual(unexpected.splice(0), []);
});

function ask(query = "", stale = false) {
  const request = new NextRequest(
    `http://localhost:3000/api/auth/session${query}`,
    {
      headers: {
        host: "localhost:3000",
        authorization: "Bearer unrelated-request",
        cookie: signedIn ? `sb-profile-auth-token=${cookieFor(USER.id)}` : "",
      },
    },
  );

  const readHeader = request.headers.get.bind(request.headers);
  vi.spyOn(request.headers, "get").mockImplementation((name) => {
    requestHeaderReads(name.toLowerCase());

    if (stale && name.toLowerCase() === "authorization") {
      throw new Error("ambiguous scope");
    }

    return readHeader(name);
  });

  return inRequest(request, () => GET(request));
}

describe("AL-2671 N6 PR 1, invariant 3: Core's session route answers the profile", () => {
  it("answers the person and the profile, the own row read on the session that verified the person, with no tenant scope, never cached", async () => {
    const response = await ask("?profile=1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      user: USER,
      profile: PROFILE,
    });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store, must-revalidate, max-age=0",
    );
    expect(reads.map((req) => new URL(req.url).pathname)).toEqual([
      "/auth/v1/user",
      "/rest/v1/profiles",
    ]);
    expect(requestHeaderReads).not.toHaveBeenCalledWith("authorization");
    expect(
      reads.map((req) => [
        req.headers.get("x-asym-tenant"),
        req.headers.get("x-asym-assignment"),
      ]),
    ).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(
      reads.map((req) => new URL(req.url).searchParams.get("user_id")),
    ).toEqual([null, `eq.${USER.id}`]);
    expect(
      reads.map((req) => new URL(req.url).searchParams.get("select")),
    ).toEqual([
      null,
      "id,user_id,first_name,last_name,display_name,avatar_url",
    ]);
  });

  it("answers the own profile to a stale tab whose scope the resolver refuses, so its page still sends its reads and shows their refusal", async () => {
    await expect((await ask("?profile=1", true)).json()).resolves.toEqual({
      user: USER,
      profile: PROFILE,
    });
  });

  it("reads no profile unless asked, and none for a signed-out request", async () => {
    await expect((await ask()).json()).resolves.toEqual({ user: USER });
    signedIn = false;
    await expect((await ask("?profile=1")).json()).resolves.toEqual({
      user: null,
      profile: null,
    });
    expect(reads.map((req) => new URL(req.url).pathname)).toEqual([
      "/auth/v1/user",
    ]);
  });

  it("answers no profile, and still the person, when the profile read fails", async () => {
    denied = true;
    await expect((await ask("?profile=1")).json()).resolves.toEqual({
      user: USER,
      profile: null,
    });
  });
});
