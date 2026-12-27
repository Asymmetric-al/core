import { createHmac, randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { isObjectValue } from "../../../packages/auth/guards";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

type LookupRow = { tenant_id: string; site_id: string; generation: number } & (
  | { surfaces: readonly string[]; state: "ready" | "active"; is_home: boolean }
  | { release_id: string; listed: boolean }
);

interface ProbeFixture {
  resolveRows: LookupRow[];
  resolveCalls: number;
  sessionReads: number;
}

const state = vi.hoisted((): ProbeFixture => ({
  resolveRows: [],
  resolveCalls: 0,
  sessionReads: 0,
}));

const unexpected: string[] = [];

beforeEach(() => {
  const restore = stubSupabasePublicEnv();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      const lookup =
        request.url ===
        "https://example.supabase.co/rest/v1/rpc/resolve_verified_host";

      const admission =
        request.url ===
        "https://example.supabase.co/rest/v1/rpc/admit_public_request_v2";

      if (
        request.method === "POST" &&
        (lookup || admission) &&
        request.headers.get("apikey") === "anon-key"
      ) {
        const args: unknown = await request.json();

        if (
          isObjectValue(args) &&
          "p_host" in args &&
          args.p_host === "claimed-org.hope-missions.org" &&
          ((lookup && Object.keys(args).length === 1) ||
            (admission &&
              "p_path" in args &&
              (args.p_path === "/about-us" || args.p_path === null) &&
              Object.keys(args).length === 2))
        ) {
          state.resolveCalls += 1;

          const statusOnly = "p_path" in args && args.p_path === null;

          return Response.json(
            statusOnly
              ? state.resolveRows.map((row) => ({
                  ...row,
                  release_id: null,
                  listed: null,
                }))
              : state.resolveRows,
          );
        }
      }

      unexpected.push(`${request.method} ${request.url}`);
      throw new Error("Unexpected name lookup");
    },
  );

  return restore;
});

function retiredAdminProbe(
  host: string,
  key: string,
  generation: number,
  now: number,
) {
  const issuedAt = Math.floor(now / 1000);
  const nonce = randomBytes(16).toString("hex");

  const payload = [
    "domain-probe-req:v1",
    issuedAt,
    "admin",
    host,
    generation,
    nonce,
  ].join("\n");

  const signature = createHmac("sha256", key)
    .update(payload)
    .digest("base64url");

  return { header: `v1.${issuedAt}.admin.${generation}.${nonce}.${signature}` };
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Count getUser calls even for empty or malformed cookies. The real SDK can skip transport on those inputs and mask a forbidden session read.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return { data: { user: null }, error: null };
      },
    },
    rpc: async () => ({ data: false, error: null }),
  }),
}));

const {
  DOMAIN_PROBE_DIGEST_HEADER,
  DOMAIN_PROBE_HEADER,
  DOMAIN_PROBE_PATH,
  signDomainProbe,
  verifyDomainProbe,
} = await import("../../../packages/auth/domain-probe");

const { proxy: donorProxy } = await import("../../../apps/donor/proxy");
const { proxy: adminProxy } = await import("../../../apps/admin/proxy");

const { proxy: missionaryProxy } =
  await import("../../../apps/missionary/proxy");

describe("N5 PR 1 signed domain probe (R1)", () => {
  const HOST = "claimed-org.hope-missions.org";
  const OTHER_HOST = "other-org.hope-missions.org";
  let key = "";
  let previousKey = "";

  beforeEach(() => {
    state.resolveRows = [];
    state.resolveCalls = 0;
    state.sessionReads = 0;
    key = randomBytes(32).toString("hex").slice(0, 32);
    previousKey = randomBytes(32).toString("hex").slice(0, 32);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("FRONT_ADMIN_ORIGIN", "https://admin-internal.asymmetric.al");
    vi.stubEnv(
      "FRONT_MISSIONARY_ORIGIN",
      "https://missionary-internal.asymmetric.al",
    );
    vi.stubEnv("FRONT_STAMP_KEY_ADMIN", key);
    vi.stubEnv("FRONT_STAMP_KEY_MISSIONARY", previousKey);
    vi.stubEnv("FRONT_STAMP_KEY", key);
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", previousKey);
    vi.stubEnv("OPERATIONS_NAMES", "ops.asymmetric.al");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    assert.deepEqual(unexpected.splice(0), []);
  });

  it("answers a valid signed front probe on a claimed host with only the keyed digest and zero cookies or DB lookups", async () => {
    const now = Date.now();

    const signed = await signDomainProbe({
      host: HOST,
      target: "front",
      generation: 42,
      key,
      now,
    });

    const req = new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
      method: "GET",
      headers: {
        host: HOST,
        [DOMAIN_PROBE_HEADER]: signed.header,
      },
    });

    const res = await donorProxy(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get(DOMAIN_PROBE_DIGEST_HEADER)).toBe(
      signed.expectedDigest,
    );
    const body: unknown = await res.json();

    if (!isObjectValue(body)) {
      throw new Error("Expected a probe response object");
    }

    expect(body).toEqual({ digest: signed.expectedDigest });
    expect(Object.keys(body)).toEqual(["digest"]);
    expect(state.resolveCalls).toBe(0);
  });

  it("refuses expired (>60s), wrong-host, wrong-target, wrong-key, or unsigned probe requests and ordinary claimed-host paths with 404 no-store", async () => {
    const now = Date.now();

    const expired = await signDomainProbe({
      host: HOST,
      target: "front",
      generation: 42,
      key,
      now: now - 61_000,
    });

    const wrongHost = await signDomainProbe({
      host: OTHER_HOST,
      target: "front",
      generation: 42,
      key,
      now,
    });

    const wrongTarget = retiredAdminProbe(HOST, key, 42, now);

    const wrongKey = await signDomainProbe({
      host: HOST,
      target: "front",
      generation: 42,
      key: randomBytes(32).toString("hex").slice(0, 32),
      now,
    });

    for (const [label, header] of [
      ["missing", null],
      ["expired", expired.header],
      ["wrong-host", wrongHost.header],
      ["wrong-target", wrongTarget.header],
      ["wrong-key", wrongKey.header],
      ["malformed", "v1.not-a-probe"],
    ] as const) {
      const headers = new Headers({ host: HOST });

      if (header !== null) {
        headers.set(DOMAIN_PROBE_HEADER, header);
      }

      const res = await donorProxy(
        new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
          method: "GET",
          headers,
        }),
      );

      expect(res.status, label).toBe(404);
      expect(res.headers.get("cache-control"), label).toBe("no-store");
      expect(res.headers.get("set-cookie"), label).toBeNull();
      await expect(res.text(), label).resolves.toBe("");
    }

    const postProbe = await donorProxy(
      new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
        method: "POST",
        headers: {
          host: HOST,
          [DOMAIN_PROBE_HEADER]: (
            await signDomainProbe({
              host: HOST,
              target: "front",
              generation: 42,
              key,
              now,
            })
          ).header,
        },
      }),
    );

    expect(postProbe.status).toBe(404);

    for (const otherPath of ["/", "/login", "/admin/login"]) {
      const res = await donorProxy(
        new NextRequest(`https://${HOST}${otherPath}`, {
          method: "GET",
          headers: { host: HOST },
        }),
      );

      expect(res.status, otherPath).toBe(404);
      expect(res.headers.get("cache-control"), otherPath).toBe("no-store");
    }
  });

  it("the admin probe is gone, because a website name is proved by its refusals: its old path is refused on the front and the admin app answers no probe, stamped or not", async () => {
    const now = Date.now();

    const signed = retiredAdminProbe(HOST, key, 77, now);

    const frontRes = await donorProxy(
      new NextRequest(`https://${HOST}/admin/_asym/domain-probe`, {
        method: "GET",
        headers: {
          host: HOST,
          [DOMAIN_PROBE_HEADER]: signed.header,
        },
      }),
    );

    expect(frontRes.status).toBe(404);
    expect(frontRes.headers.get("cache-control")).toBe("no-store");
    expect(frontRes.headers.get("set-cookie")).toBeNull();
    expect(frontRes.headers.get("x-middleware-rewrite")).toBeNull();
    expect(state.resolveCalls).toBe(0);

    const adminRes = await adminProxy(
      new NextRequest(
        `https://admin-internal.asymmetric.al/admin${DOMAIN_PROBE_PATH}`,
        {
          method: "GET",
          headers: {
            host: HOST,
            [DOMAIN_PROBE_HEADER]: signed.header,
          },
          nextConfig: { basePath: "/admin" },
        },
      ),
    );

    expect(adminRes.status).toBe(404);
    expect(adminRes.headers.get("cache-control")).toBe("no-store");
    expect(adminRes.headers.get(DOMAIN_PROBE_DIGEST_HEADER)).toBeNull();
  });

  it("with paths on, a ready home name answers 404 no-store on every staff and missionary path before its name is looked up or a session read (issue 2877 item 75)", async () => {
    state.resolveRows = [
      {
        tenant_id: "00000000-0000-4000-8000-0000000000a1",
        site_id: "00000000-0000-4000-8000-00000000c0c1",
        generation: 42,
        surfaces: ["website"],
        state: "active",
        is_home: true,
      },
    ];

    for (const pathname of [
      "/admin",
      "/admin/login",
      "/admin/auth/callback",
      "/admin/api/admin/domains",
      `/admin${DOMAIN_PROBE_PATH}`,
      "/missionary",
      "/missionary/login",
      "/api/auth/sign-in",
      "/donor-dashboard",
    ]) {
      const res = await donorProxy(
        new NextRequest(`https://${HOST}${pathname}`, {
          method: "GET",
          headers: { host: HOST },
        }),
      );

      expect(res.status, pathname).toBe(404);
      expect(res.headers.get("cache-control"), pathname).toBe("no-store");
      expect(res.headers.get("set-cookie"), pathname).toBeNull();
      expect(res.headers.get("x-middleware-rewrite"), pathname).toBeNull();
    }

    expect(state.resolveCalls).toBe(0);
    expect(state.sessionReads).toBe(0);
  });

  it.each([undefined, "1"] as const)(
    "a routed path in another case, such as /Login, on an organization's name answers 404 no-store before its name is looked up, paths=%s (issue 2671 carry item 10)",
    async (mode) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
      state.resolveRows = [
        {
          tenant_id: "00000000-0000-4000-8000-0000000000a1",
          site_id: "00000000-0000-4000-8000-00000000c0c1",
          generation: 42,
          surfaces: ["website"],
          state: "active",
          is_home: true,
        },
      ];

      for (const pathname of [
        "/Login",
        "/LOGIN",
        "/Register",
        "/Auth/callback",
        "/Donor-Dashboard",
        "/Checkout",
      ]) {
        const res = await donorProxy(
          new NextRequest(`https://${HOST}${pathname}`, {
            method: "GET",
            headers: { host: HOST },
          }),
        );

        expect(res.status, pathname).toBe(404);
        expect(res.headers.get("cache-control"), pathname).toBe("no-store");
        expect(res.headers.get("set-cookie"), pathname).toBeNull();
      }

      expect(state.resolveCalls).toBe(0);
      expect(state.sessionReads).toBe(0);
    },
  );

  it.each([
    ["true", undefined],
    ["true", "1"],
    [undefined, undefined],
    [undefined, "1"],
  ] as const)(
    "with public releases %s and paths %s, the sign-in paths on an organization's name answer the empty 404 before any admission call or name lookup, but with releases on a page address goes to the Site's not-found page after one admission call; none reads a session or sets a cookie",
    async (releases, paths) => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      const tenant = "00000000-0000-4000-8000-0000000000a1";
      const siteId = "00000000-0000-4000-8000-00000000c0c1";
      const release = "00000000-0000-4000-8000-00000000e1e1";
      state.resolveRows = [
        releases === "true"
          ? {
              tenant_id: tenant,
              release_id: release,
              listed: true,
              site_id: siteId,
              generation: 42,
            }
          : {
              tenant_id: tenant,
              site_id: siteId,
              generation: 42,
              surfaces: ["website"],
              state: "active",
              is_home: true,
            },
      ];

      for (const [method, pathname, isPage] of [
        ["GET", "/Login", true],
        ["GET", "/login", true],
        ["GET", "/auth/callback", false],
        ["POST", "/api/auth/sign-in", false],
        ["POST", "/login", false],
        ["GET", "/donor-dashboard", true],
      ] as const) {
        const showsSitePage = releases === "true" && isPage;
        state.resolveCalls = 0;

        const res = await donorProxy(
          new NextRequest(`https://${HOST}${pathname}`, {
            method,
            headers: { host: HOST, cookie: "sb-example-auth-token=x" },
          }),
        );

        expect(res.status, `${method} ${pathname}`).toBe(
          showsSitePage ? 200 : 404,
        );
        expect(res.headers.get("cache-control"), pathname).toBe("no-store");
        expect(res.headers.get("set-cookie"), pathname).toBeNull();
        expect(state.resolveCalls, `${method} ${pathname}`).toBe(
          showsSitePage ? 1 : 0,
        );
        expect(
          res.headers
            .get("x-middleware-rewrite")
            ?.endsWith("/help/site-not-found") ?? false,
          `${method} ${pathname}`,
        ).toBe(showsSitePage);
      }

      expect(state.sessionReads).toBe(0);
      state.resolveCalls = 0;
      const lookedUp = releases === "true" ? "/about-us" : "/cookies";

      const page = await donorProxy(
        new NextRequest(`https://${HOST}${lookedUp}`, {
          method: "GET",
          headers: { host: HOST },
        }),
      );

      expect(state.resolveCalls, `${lookedUp} is admitted once`).toBe(1);
      expect(page.status).toBe(200);
      expect(page.headers.get("x-middleware-next")).toBe("1");
      expect(page.headers.get("x-middleware-request-x-asym-name-tenant")).toBe(
        paths === "1" ? tenant : null,
      );
      expect(page.headers.get("x-middleware-request-x-asym-release-id")).toBe(
        releases === "true" ? release : null,
      );
      expect(page.headers.get("x-middleware-request-x-asym-site-id")).toBe(
        releases === "true" ? siteId : null,
      );
      expect(
        page.headers.get("x-middleware-request-x-asym-name-generation"),
      ).toBe(releases === "true" ? "42" : null);
    },
  );

  it("refuses a generation mismatch when verifying the response digest and supports key rotation via previousKey", async () => {
    const now = Date.now();

    const probeA = await signDomainProbe({
      host: HOST,
      target: "front",
      generation: 10,
      key: previousKey,
      now,
    });

    const probeB = await signDomainProbe({
      host: HOST,
      target: "front",
      generation: 11,
      key: previousKey,
      nonce: probeA.nonce,
      now,
    });

    const verified = await verifyDomainProbe({
      host: HOST,
      target: "front",
      header: probeA.header,
      keys: { key, previousKey },
      now,
    });

    assert.isTrue(verified.ok);
    expect(verified.digest).toBe(probeA.expectedDigest);
    expect(verified.digest).not.toBe(probeB.expectedDigest);
  });

  it("A4: refuses claimed and ready non-active custom hosts with 404 no-store before auth across all three proxies when CORE_SERVE_UNDER_PATHS is unset or 0, while the donor app alone answers the signed probe now that the admin probe is gone", async () => {
    for (const mode of [undefined, "0"] as const) {
      if (mode === undefined) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
      } else {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
      }

      for (const [stateLabel, rows] of [
        ["claimed", []],
        [
          "ready",
          [
            {
              tenant_id: "00000000-0000-4000-8000-0000000000a1",
              site_id: "00000000-0000-4000-8000-00000000c0c1",
              generation: 42,
              surfaces: ["website", "donor_account", "staff", "missionary"],
              state: "ready",
              is_home: true,
            },
          ],
        ],
      ] as const) {
        state.resolveRows = [...rows];
        state.sessionReads = 0;

        for (const [appName, appProxy, paths] of [
          [
            "donor",
            donorProxy,
            ["/", "/login", "/donor-dashboard", "/register"],
          ],
          ["admin", adminProxy, ["/", "/login", "/settings/sites"]],
          ["missionary", missionaryProxy, ["/", "/login"]],
        ] as const) {
          for (const pathname of paths) {
            const res = await appProxy(
              new NextRequest(`https://${HOST}${pathname}`, {
                method: "GET",
                headers: { host: HOST },
              }),
            );

            expect(
              res.status,
              `${String(mode)} ${stateLabel} ${appName} ${pathname}`,
            ).toBe(404);
            expect(
              res.headers.get("cache-control"),
              `${String(mode)} ${stateLabel} ${appName} ${pathname}`,
            ).toBe("no-store");
            expect(
              res.headers.get("set-cookie"),
              `${String(mode)} ${stateLabel} ${appName} ${pathname}`,
            ).toBeNull();
          }
        }

        expect(state.sessionReads, `${String(mode)} ${stateLabel}`).toBe(0);

        const now = Date.now();

        const frontSigned = await signDomainProbe({
          host: HOST,
          target: "front",
          generation: 42,
          key,
          now,
        });

        const frontProbeRes = await donorProxy(
          new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
            method: "GET",
            headers: {
              host: HOST,
              [DOMAIN_PROBE_HEADER]: frontSigned.header,
            },
          }),
        );

        expect(frontProbeRes.status).toBe(200);
        expect(frontProbeRes.headers.get(DOMAIN_PROBE_DIGEST_HEADER)).toBe(
          frontSigned.expectedDigest,
        );

        const adminProbeRes = await adminProxy(
          new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
            method: "GET",
            headers: {
              host: HOST,
              [DOMAIN_PROBE_HEADER]: frontSigned.header,
            },
          }),
        );

        expect(adminProbeRes.status).toBe(404);
        expect(
          adminProbeRes.headers.get(DOMAIN_PROBE_DIGEST_HEADER),
        ).toBeNull();
      }

      state.resolveCalls = 0;

      const legacyLocal = await donorProxy(
        new NextRequest("http://localhost:3000/login", {
          method: "GET",
          headers: { host: "localhost:3000" },
        }),
      );

      expect(legacyLocal.status).not.toBe(404);
      expect(state.resolveCalls).toBe(0);
    }
  });
});
