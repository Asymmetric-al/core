import { randomBytes } from "node:crypto";

import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  signFrontStamp,
} from "../../packages/auth/front";
import {
  requestOrigin,
  trustedMutationSource,
} from "../../packages/auth/request-headers";
import { adminEveRouteAuth } from "../../packages/eve-runtime/src/admin-session-auth";

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const sessionOwnership = vi.hoisted(() => {
  class EveRouteAuthError extends Error {
    readonly reason: string;
    readonly status: 401 | 403 | 503;
    constructor(reason: string, status: 401 | 403 | 503) {
      super(reason);
      this.reason = reason;
      this.status = status;
    }
  }

  const authorizeEveAdminRouteRequest =
    vi.fn<(request: Request) => Promise<object>>();

  return {
    authorizeEveAdminRouteRequest,
    authorizeEveAdminRouteRequestWithSession: async (request: Request) => ({
      identity: await authorizeEveAdminRouteRequest(request),
      sessionClient: undefined,
    }),
    claimEveSessionFromAuthSnapshot: vi.fn(),
    EveRouteAuthError,
    getEveSessionIdFromRoute: vi.fn(() => null),
    identityFromEveSessionAuthSnapshot: vi.fn(() => null),
    toEveSessionAuthSnapshot: vi.fn(),
  };
});

vi.mock("@asym/api/eve/session-ownership", () => sessionOwnership);

const FRONT = "https://front.test";
const STAFF_SESSION_URL = "https://staff.example.test/eve/v1/session";
const WRITE_BODY = '{"message":"Explain this page"}';

function stampKey(): string {
  return randomBytes(32).toString("hex").slice(0, 32);
}

async function frontWrite(options: {
  key: string;
  method?: string;
  origin?: string;
  stampOrigin?: string;
  prefix?: string;
  issuedAt?: number;
  stamp?: string | null;
  headers?: Record<string, string>;
}) {
  const stampOrigin = options.stampOrigin ?? FRONT;

  const stamp =
    options.stamp === undefined
      ? await signFrontStamp(
          stampOrigin,
          options.prefix ?? "/admin",
          options.key,
          options.issuedAt ?? Date.now(),
        )
      : options.stamp;

  const stampHeaders: Record<string, string> = {};

  if (stamp !== null) {
    stampHeaders[FRONT_STAMP_HEADER] = stamp;
  }

  return new Request(STAFF_SESSION_URL, {
    method: options.method ?? "POST",
    headers: {
      host: "staff.example.test",
      cookie: "session=fixture",
      "content-type": "application/json",
      origin: options.origin ?? FRONT,
      [FRONT_ORIGIN_HEADER]: stampOrigin,
      ...stampHeaders,
      ...options.headers,
    },
    body: WRITE_BODY,
  });
}

const originalArgv = process.argv;

beforeEach(() => {
  vi.stubEnv("OPERATIONS_NAMES", "admin.example.test");
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  process.argv = originalArgv;
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  expect(network.reached.splice(0)).toEqual([]);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("Eve runtime admin session auth", () => {
  it.each<Record<string, string>>([
    { origin: "https://admin.example.test", "content-type": "text/plain" },
    { "content-type": "application/json" },
  ])("checks cookie writes before session ownership: %j", async (headers) => {
    const request = new Request("https://admin.example.test/eve/v1/session", {
      method: "POST",
      headers: {
        host: "admin.example.test",
        ...headers,
        cookie: "session=fixture",
      },
    });

    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  // Fix check M3: every write method, not only POST.
  it.each(["PUT", "PATCH", "DELETE"])(
    "checks a cookie-carrying %s like a POST",
    async (method) => {
      for (const headers of [
        {
          origin: "https://other.example.test",
          "content-type": "application/json",
        },
        { origin: "https://admin.example.test", "content-type": "text/plain" },
      ]) {
        const request = new Request(
          "https://admin.example.test/eve/v1/session/s-1",
          {
            method,
            headers: {
              host: "admin.example.test",
              ...headers,
              cookie: "session=fixture",
            },
          },
        );

        await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
          name: "ForbiddenError",
        });
      }

      expect(
        sessionOwnership.authorizeEveAdminRouteRequest,
      ).not.toHaveBeenCalled();
    },
  );

  it.each(["POST", "GET"])(
    "preserves verified browser session %s requests",
    async (method) => {
      const headers = new Headers({
        host: "admin.example.test",
        cookie: "session=fixture",
        "sec-fetch-site": "same-origin",
      });

      if (method === "POST") {
        headers.set("content-type", "application/json; charset=utf-8");
      }

      const request = new Request("https://admin.example.test/eve/v1/session", {
        method,
        headers,
      });

      sessionOwnership.authorizeEveAdminRouteRequest.mockResolvedValue({});
      await adminEveRouteAuth(request);
      expect(
        sessionOwnership.authorizeEveAdminRouteRequest,
      ).toHaveBeenCalledWith(request);
    },
  );

  it("does not trust a spoofed loopback Host outside the local eval process", async () => {
    process.argv = ["node", "eve", "dev"];
    sessionOwnership.authorizeEveAdminRouteRequest.mockRejectedValue(
      new sessionOwnership.EveRouteAuthError("unauthenticated", 401),
    );

    const request = new Request("https://localhost/eve/v1/session", {
      method: "POST",
    });

    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
      response: expect.objectContaining({ status: 403 }),
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it("keeps the deterministic local eval path isolated to loopback", async () => {
    process.argv = ["node", "eve", "eval"];

    await expect(
      adminEveRouteAuth(
        new Request("http://127.0.0.1:3000/eve/v1/session", {
          method: "POST",
        }),
      ),
    ).resolves.toBeNull();
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it("ignores a forged x-asym-front-origin header when the switch is OFF and refuses foreign Origin writes", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    const request = new Request("https://admin.example.test/eve/v1/session", {
      method: "POST",
      headers: {
        host: "admin.example.test",
        cookie: "session=fixture",
        "content-type": "application/json",
        origin: "https://evil.example",
        "x-asym-front-origin": "https://evil.example",
      },
    });

    expect(requestOrigin(request)).toBe("https://admin.example.test");
    expect(trustedMutationSource(request)).toBe(false);
    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it("still requires app auth for non-loopback requests during an eval", async () => {
    process.argv = ["node", "eve", "eval"];
    sessionOwnership.authorizeEveAdminRouteRequest.mockRejectedValue(
      new sessionOwnership.EveRouteAuthError("unauthenticated", 401),
    );

    await expect(
      adminEveRouteAuth(
        new Request("https://admin.example.test/eve/v1/session", {
          headers: { host: "admin.example.test" },
          method: "POST",
        }),
      ),
    ).rejects.toMatchObject({ name: "UnauthenticatedError" });
  });
});

describe("Eve session writes through the front's /admin stamp", () => {
  it.each([
    ["no x-forwarded-host", {}],
    ["x-forwarded-host the front's name", { "x-forwarded-host": "front.test" }],
  ])(
    "refuses a correctly stamped staff request before session ownership (%s)",
    async (_label, headers) => {
      const key = stampKey();
      vi.stubEnv("FRONT_STAMP_KEY", key);
      const request = await frontWrite({ key, headers });
      await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
        name: "ForbiddenError",
      });
      expect(
        sessionOwnership.authorizeEveAdminRouteRequest,
      ).not.toHaveBeenCalled();
      await expect(request.text()).resolves.toBe(WRITE_BODY);
    },
  );

  it.each<[string, (key: string) => Promise<Request>]>([
    ["an unstamped write", (key) => frontWrite({ key, stamp: null })],
    [
      "a cross-site Origin with a valid stamp",
      (key) => frontWrite({ key, origin: "https://evil.test" }),
    ],
    [
      "a text/plain POST with a valid stamp",
      (key) => frontWrite({ key, headers: { "content-type": "text/plain" } }),
    ],
    [
      "a text/plain PUT with a valid stamp",
      (key) =>
        frontWrite({
          key,
          method: "PUT",
          headers: { "content-type": "text/plain" },
        }),
    ],
    [
      "a forged stamp",
      (key) =>
        frontWrite({
          key,
          stamp: `v1.${Math.floor(Date.now() / 1000)}.${"A".repeat(43)}`,
        }),
    ],
    [
      "a 61-second-old stamp",
      (key) => frontWrite({ key, issuedAt: Date.now() - 61_000 }),
    ],
    [
      "a /missionary stamp",
      (key) => frontWrite({ key, prefix: "/missionary" }),
    ],
    ["a stamp of another key", () => frontWrite({ key: stampKey() })],
    [
      "an http stamp on an https request",
      (key) =>
        frontWrite({
          key,
          stampOrigin: "http://front.test",
          origin: "http://front.test",
        }),
    ],
    [
      "x-forwarded-host a third host",
      (key) =>
        frontWrite({ key, headers: { "x-forwarded-host": "evil.test" } }),
    ],
    [
      "a blank x-forwarded-host",
      (key) => frontWrite({ key, headers: { "x-forwarded-host": "" } }),
    ],
    [
      "an x-forwarded-host list",
      (key) =>
        frontWrite({
          key,
          headers: { "x-forwarded-host": "front.test, evil.test" },
        }),
    ],
  ])("refuses %s", async (_label, build) => {
    const key = stampKey();
    vi.stubEnv("FRONT_STAMP_KEY", key);
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", undefined);
    sessionOwnership.authorizeEveAdminRouteRequest.mockResolvedValue({});
    const request = await build(key);

    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ["FRONT_STAMP_KEY unset", undefined],
    ["FRONT_STAMP_KEY empty", ""],
    ["FRONT_STAMP_KEY under 32 bytes", "a".repeat(31)],
  ])(
    "refuses a valid stamp with %s, even with FRONT_STAMP_KEY_PREVIOUS valid",
    async (_label, primary) => {
      const key = stampKey();
      vi.stubEnv("FRONT_STAMP_KEY", primary);
      vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", key);
      sessionOwnership.authorizeEveAdminRouteRequest.mockResolvedValue({});
      const request = await frontWrite({ key });

      await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
        name: "ForbiddenError",
      });
      expect(
        sessionOwnership.authorizeEveAdminRouteRequest,
      ).not.toHaveBeenCalled();
    },
  );
});

describe("Human Eve sessions require the direct operations host and retain only trusted scope claims", () => {
  it.each(["GET", "POST"] as const)(
    "with CORE_SERVE_UNDER_PATHS=1, refuses an unstamped %s request before session ownership",
    async (method) => {
      const key = stampKey();
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("FRONT_STAMP_KEY", key);

      const headers = new Headers({
        host: "staff.example.test",
        cookie: "session=fixture",
        origin: "https://staff.example.test",
      });

      const init: RequestInit = { method, headers };

      if (method === "POST") {
        headers.set("content-type", "application/json");
        init.body = WRITE_BODY;
      }

      const request = new Request(STAFF_SESSION_URL, init);

      await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
        name: "ForbiddenError",
      });
      expect(
        sessionOwnership.authorizeEveAdminRouteRequest,
      ).not.toHaveBeenCalled();
    },
  );

  it("with CORE_SERVE_UNDER_PATHS=1, refuses a validly signed stamp for a non-Core front origin", async () => {
    const key = stampKey();
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("FRONT_STAMP_KEY", key);

    const request = await frontWrite({
      key,
      stampOrigin: "https://charity.org",
      origin: "https://charity.org",
    });

    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it("refuses a valid Core staff stamp before reading the operator session", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    const key = stampKey();
    vi.stubEnv("FRONT_STAMP_KEY", key);

    const request = await frontWrite({
      key,
      stampOrigin: "https://app.asymmetric.al",
      origin: "https://app.asymmetric.al",
    });

    await expect(adminEveRouteAuth(request)).rejects.toMatchObject({
      name: "ForbiddenError",
    });
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).not.toHaveBeenCalled();
  });

  it("strips untrusted x-asym-* headers and preserves scope claims on the direct operations host (D-209)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    const snapshot = { kind: "operator-snapshot" };
    sessionOwnership.authorizeEveAdminRouteRequest.mockResolvedValue({});
    sessionOwnership.toEveSessionAuthSnapshot.mockReturnValue(snapshot);

    const request = new Request("https://admin.example.test/eve/v1/session", {
      method: "POST",
      body: WRITE_BODY,
      headers: {
        host: "admin.example.test",
        "x-asym-role-class": "staff",
        "x-asym-name-tenant": "00000000-0000-4000-8000-000000000099",
        "x-asym-name-generation": "9",
        "x-asym-pathname": "/admin/eve/v1/session",
        "x-asym-tenant": "00000000-0000-4000-8000-000000000001",
        "x-asym-assignment": "00000000-0000-4000-8000-000000000002",
        "x-asym-scope-generation": "3",
        "x-asym-background": "1",
      },
    });

    await expect(adminEveRouteAuth(request)).resolves.toBe(snapshot);
    expect(
      sessionOwnership.authorizeEveAdminRouteRequest,
    ).toHaveBeenCalledOnce();

    const call = sessionOwnership.authorizeEveAdminRouteRequest.mock.calls[0];

    assert.isDefined(call);

    const [forwarded] = call;

    expect(forwarded.headers.has(FRONT_ORIGIN_HEADER)).toBe(false);
    expect(forwarded.headers.has(FRONT_STAMP_HEADER)).toBe(false);
    expect(forwarded.headers.has("x-asym-role-class")).toBe(false);
    expect(forwarded.headers.has("x-asym-name-tenant")).toBe(false);
    expect(forwarded.headers.has("x-asym-name-generation")).toBe(false);
    expect(forwarded.headers.has("x-asym-pathname")).toBe(false);
    expect(forwarded.headers.get("x-asym-tenant")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
    expect(forwarded.headers.get("x-asym-assignment")).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
    expect(forwarded.headers.get("x-asym-scope-generation")).toBe("3");
    expect(forwarded.headers.has("x-asym-background")).toBe(false);
    expect(request.bodyUsed).toBe(false);
    await expect(request.text()).resolves.toBe(WRITE_BODY);
  });
});
