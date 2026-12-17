import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NO_SESSION_READS,
  expectSameAs,
  installProxyHarness,
  MODES,
  OPS,
  PROTECTED_CACHE,
  request,
  state,
  TENANT,
  USER,
} from "./operator-area-proxy-harness";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The proxy harness counts SSR client creation before any I/O and switches the operator-list answer to compare every segment-prefetch path with its page.
vi.mock("@supabase/ssr", async () =>
  (await import("./operator-area-proxy-harness")).supabaseSsrModule(),
);

const { proxy } = await import("../../../../apps/admin/proxy");

const { frontNotFound, signFrontStamp } =
  await import("../../../../packages/auth/front");

installProxyHarness();

const nameLookup = vi.fn(async () => {
  throw new Error("Operator transport paths must not read a verified name");
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (nameLookup.mock.calls.length > 0) {
    throw new Error("Operator transport triggered name resolution");
  }
});

const OPERATOR_TRANSPORT: [string, string][] = [
  ["/operator.segments/_full.segment.rsc", "/operator"],
  ["/operator.segments/_full.segment", "/operator"],
  ["/operator.segments/_tree.segment.rsc", "/operator"],
  ["/operator.segments/(operator)/operator/__PAGE__.segment.rsc", "/operator"],
  ["/operator.rsc", "/operator"],
  ["/operator.rsc.rsc", "/operator"],
  ["/%6Fperator.rsc", "/operator"],
  ["/operator%2Esegments/_full.segment.rsc", "/operator"],
  ["/operator%2Ersc", "/operator"],
];

const TENANT_OPERATOR_TRANSPORT = [
  `/${TENANT}/operator.segments/_full.segment.rsc`,
  `/${TENANT}/operator.segments/_full.segment`,
  `/${TENANT}/operator.rsc`,
  `/${TENANT}~finance/operator.segments/_full.segment.rsc`,
  `/${TENANT}/%6Fperator.rsc`,
];

describe.each(MODES)(
  "AL-2910 carry item 1: the operator area's segment-prefetch and .rsc forms, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubGlobal("fetch", nameLookup);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockReturnValue(undefined);
    });

    it.each(TENANT_OPERATOR_TRANSPORT)(
      "refuses %s inside a tenant address with frontNotFound(), before any session read",
      async (path) => {
        state.user = { id: USER };

        for (const host of [OPS, "unlisted.example"]) {
          await expectSameAs(
            await proxy(request(mode, path, { host })),
            frontNotFound(),
          );
        }

        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "refuses %s off the operations host as its page %s is refused, before any session read",
      async (transport, page) => {
        state.user = { id: USER };

        for (const host of [
          "core-admin-git-feature.vercel.app",
          "127.0.0.1:3130",
          "unlisted.example",
        ]) {
          const expected = await proxy(request(mode, page, { host }));
          expect(expected.status, host).not.toBe(200);
          await expectSameAs(
            await proxy(request(mode, transport, { host })),
            expected,
          );
        }

        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "refuses %s when the front stamped it, before any session read",
      async (transport) => {
        state.user = { id: USER };
        const origin = "https://one.example.test";
        const stamp = await signFrontStamp(origin, "/admin", state.stampKey);
        await expectSameAs(
          await proxy(
            request(mode, transport, {
              headers: {
                "x-asym-front-origin": origin,
                "x-asym-front-stamp": stamp,
              },
            }),
          ),
          frontNotFound(),
        );
        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "holds %s on the operations host to the operator list, as its page %s",
      async (transport) => {
        const signedOut = await proxy(request(mode, transport));
        expect(signedOut.status).toBe(307);
        expect(signedOut.headers.get("location")).toContain("/login");

        state.user = { id: USER };
        state.listAnswer = { data: false, error: null };
        await expectSameAs(
          await proxy(request(mode, transport)),
          frontNotFound(),
        );
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);

        state.listAnswer = { data: true, error: null };
        const admitted = await proxy(request(mode, transport));
        expect(admitted.status).toBe(200);
        expect(admitted.headers.get("cache-control")).toBe(PROTECTED_CACHE);
        expect(admitted.headers.get("referrer-policy")).toBe("no-referrer");
      },
    );
  },
);
