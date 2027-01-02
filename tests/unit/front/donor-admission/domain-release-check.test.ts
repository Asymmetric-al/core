import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  checkDomains,
  closeServers,
  coreStub,
  html,
  serve,
} from "../../scripts/release/support/domain-check-servers";
import { donorRequest, resetOnMode, SITE_A, TA, UNKNOWN } from "./fixtures";

import type { Asked } from "../../scripts/release/support/domain-check-servers";
import type { AdmissionState } from "./fixtures";

interface LookupArgs {
  p_host: string;
  p_path?: string | null;
}

function liveRelease(host: string, path: string | null) {
  return {
    data:
      host === SITE_A
        ? [
            {
              tenant_id: TA,
              release_id:
                path === null ? null : "00000000-0000-4000-8000-0000000000a1",
              listed: path === null ? null : true,
              site_id: "00000000-0000-4000-8000-0000000000b1",
              generation: 1,
            },
          ]
        : [],
    error: null,
  };
}

const state = vi.hoisted<AdmissionState>(() => ({
  userId: null,
  rows: [],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: false,
  answer: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2676: The stub session client always writes a refresh cookie, so a session read on an organization's name shows as a Set-Cookie. The real SDK skips that write on a cookie it cannot parse.
vi.mock("@supabase/ssr", async () => {
  const { sessionClient } = await import("./mock-clients");

  return sessionClient(state);
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2676: The proxy builds its own lookup client for the name and for the live release, and the unit network guard admits only the loopback stub servers.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, { p_host, p_path }: LookupArgs) => ({
      abortSignal: async () =>
        fn === "admit_public_request_v2"
          ? liveRelease(p_host, p_path ?? null)
          : state.answer(p_host, 0),
    }),
  }),
}));

const donorModule = await import("../../../../apps/donor/proxy");

const throughProxy = (host: string) => async (asked: Asked) => {
  const { cookie, "content-type": contentType } = asked.headers;

  const headers = {
    host,
    ...(cookie !== undefined && { cookie }),
    ...(contentType !== undefined && { "content-type": contentType }),
  };

  const response = await donorModule.proxy(
    donorRequest(host, asked.path, {
      method: asked.method,
      headers,
      ...(asked.body !== "" && { body: asked.body }),
    }),
  );

  const kept = Object.fromEntries(
    [...response.headers].filter(([name]) => !name.startsWith("x-middleware-")),
  );

  const cookies = response.headers.getSetCookie();

  if (cookies.length > 0) {
    Object.assign(kept, { "set-cookie": cookies });
  }

  if (response.headers.get("x-middleware-rewrite")?.endsWith("-not-found")) {
    return { status: 404, headers: kept, body: "<h1>Page not found</h1>" };
  }

  return response.headers.has("x-middleware-next")
    ? html(kept)
    : { status: response.status, headers: kept, body: await response.text() };
};

async function checkWebsiteAt(host: string, sitePath = "/") {
  const [admin, donor, missionary, site] = await Promise.all([
    serve(coreStub("admin")),
    serve(coreStub("donor")),
    serve(coreStub("missionary")),
    serve(throughProxy(host)),
  ]);

  return await checkDomains({
    siteUrl: site.url,
    sitePath,
    coreUrls: {
      admin: admin.url,
      donor: donor.url,
      missionary: missionary.url,
    },
    allowLoopback: true,
  });
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeServers();
});

describe.each([
  ["releases on, paths off", "true", "0", "/"],
  ["releases on, paths on", "true", "1", "/"],
  ["releases off, paths off", "false", "0", "/privacy"],
  ["releases off, paths on", "false", "1", "/privacy"],
])(
  "AL-2676 domain release check against the donor proxy: %s",
  (_mode, releases, paths, page) => {
    beforeEach(() => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      vi.stubEnv("FRONT_STAMP_KEY", "test-site-chrome-signing-key-32b");
    });

    it("passes on an active organization-owned website, which never reads a session", async () => {
      const verdict = await checkWebsiteAt(SITE_A, page);

      expect(verdict.failures).toEqual([]);
      expect(verdict.passed).toBe(true);
      expect(state.sessionReads).toBe(0);
    });

    it("fails on the public page alone for a name no organization holds", async () => {
      const { failures } = await checkWebsiteAt(UNKNOWN, page);

      expect(failures).toEqual([
        `website: GET ${page} answered HTTP 404`,
        `website: GET ${page} with session cookies answered HTTP 404`,
      ]);
    });

    it("fails when the address is served as one of Core's own names, where sign-in lives", async () => {
      const { failures } = await checkWebsiteAt("localhost:25160", page);

      expect(failures).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^website: GET \/login answered HTTP 200/),
          expect.stringMatching(/^website: GET \/donor-dashboard redirected/),
        ]),
      );
    });
  },
);

describe("AL-2676 domain release check while public releases are off", () => {
  it("finds the root of an organization's website refused", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    const { failures } = await checkWebsiteAt(SITE_A);

    expect(failures).toEqual([
      "website: GET / answered HTTP 404",
      "website: GET / with session cookies answered HTTP 404",
    ]);
  });
});
