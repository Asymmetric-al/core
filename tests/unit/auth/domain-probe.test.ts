import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  resolveRows: [] as Record<string, unknown>[],
  resolveCalls: 0,
  sessionReads: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: () => ({
      abortSignal: async () => {
        state.resolveCalls += 1;
        return { data: state.resolveRows, error: null };
      },
    }),
  }),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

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
  ADMIN_DOMAIN_PROBE_PATH,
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
    const body = (await res.json()) as Record<string, unknown>;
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
    const wrongTarget = await signDomainProbe({
      host: HOST,
      target: "admin",
      generation: 42,
      key,
      now,
    });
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
      const headers: Record<string, string> = { host: HOST };
      if (header !== null) headers[DOMAIN_PROBE_HEADER] = header;
      const res = await donorProxy(
        new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
          method: "GET",
          headers,
        }),
      );
      expect(res.status, label).toBe(404);
      expect(res.headers.get("cache-control"), label).toBe("no-store");
      expect(res.headers.get("set-cookie"), label).toBeNull();
      expect(await res.text(), label).toBe("");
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

  it("rewrites a valid signed admin probe from front to admin with a fresh front stamp, and admin answers with only the keyed admin digest", async () => {
    const now = Date.now();
    const signed = await signDomainProbe({
      host: HOST,
      target: "admin",
      generation: 77,
      key,
      now,
    });

    const frontRes = await donorProxy(
      new NextRequest(`https://${HOST}${ADMIN_DOMAIN_PROBE_PATH}`, {
        method: "GET",
        headers: {
          host: HOST,
          [DOMAIN_PROBE_HEADER]: signed.header,
        },
      }),
    );
    expect(frontRes.status).toBe(200);
    const rewriteTarget = frontRes.headers.get("x-middleware-rewrite");
    expect(rewriteTarget).toBe(
      `https://admin-internal.asymmetric.al${ADMIN_DOMAIN_PROBE_PATH}`,
    );
    expect(state.resolveCalls).toBe(0);

    const forwardedOrigin = frontRes.headers.get(
      "x-middleware-request-x-asym-front-origin",
    );
    const forwardedStamp = frontRes.headers.get(
      "x-middleware-request-x-asym-front-stamp",
    );
    const forwardedProbe = frontRes.headers.get(
      "x-middleware-request-x-asym-domain-probe",
    );
    expect(forwardedOrigin).toBe(`https://${HOST}`);
    expect(forwardedStamp).toBeTruthy();
    expect(forwardedProbe).toBe(signed.header);

    const adminRes = await adminProxy(
      new NextRequest(
        `https://admin-internal.asymmetric.al${ADMIN_DOMAIN_PROBE_PATH}`,
        {
          method: "GET",
          headers: {
            host: "admin-internal.asymmetric.al",
            "x-asym-front-origin": forwardedOrigin!,
            "x-asym-front-stamp": forwardedStamp!,
            [DOMAIN_PROBE_HEADER]: forwardedProbe!,
          },
          nextConfig: { basePath: "/admin" },
        },
      ),
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("cache-control")).toBe("no-store");
    expect(adminRes.headers.get("set-cookie")).toBeNull();
    expect(adminRes.headers.get(DOMAIN_PROBE_DIGEST_HEADER)).toBe(
      signed.expectedDigest,
    );
    expect(await adminRes.json()).toEqual({ digest: signed.expectedDigest });
    expect(state.resolveCalls).toBe(0);

    const unstampedAdminRes = await adminProxy(
      new NextRequest(
        `https://admin-internal.asymmetric.al${ADMIN_DOMAIN_PROBE_PATH}`,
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
    expect(unstampedAdminRes.status).toBe(404);
    expect(unstampedAdminRes.headers.get("cache-control")).toBe("no-store");
  });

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
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.digest).toBe(probeA.expectedDigest);
      expect(verified.digest).not.toBe(probeB.expectedDigest);
    }
  });

  it("A4: refuses claimed and ready non-active custom hosts with 404 no-store before auth across all three proxies when CORE_SERVE_UNDER_PATHS is unset or 0, while still answering the signed probe", async () => {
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

        const adminSigned = await signDomainProbe({
          host: HOST,
          target: "admin",
          generation: 42,
          key,
          now,
        });
        const adminProbeRes = await adminProxy(
          new NextRequest(`https://${HOST}${DOMAIN_PROBE_PATH}`, {
            method: "GET",
            headers: {
              host: HOST,
              [DOMAIN_PROBE_HEADER]: adminSigned.header,
            },
          }),
        );
        expect(adminProbeRes.status).toBe(200);
        expect(adminProbeRes.headers.get(DOMAIN_PROBE_DIGEST_HEADER)).toBe(
          adminSigned.expectedDigest,
        );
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
