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

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  donorRequest,
  expectNotFoundPageRewrite,
  expectRefused,
  forwarded,
  HOME_B,
  NAME,
  resetOnMode,
  SITE_A,
  TA,
  TB,
  UNKNOWN,
} from "./fixtures";

import type { AdmissionState, Answer, Init } from "./fixtures";

vi.hoisted(() => {
  process.env.GUEST_GIVING_ENABLED = "true";
  process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_51giving";
});

const RELEASE_ID = "x-asym-release-id";
const SITE_ID = "x-asym-site-id";
const NAME_GEN = "x-asym-name-generation";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const SITE_ID_A = "00000000-0000-4000-8000-0000000000b1";
const GEN_A = 1;
const FORGED = "00000000-0000-4000-8000-0000000000ff";
const CORE = "localhost:25160";

type AdmissionArgs = { p_host: string; p_path: string | null };

type Call = { fn: string; args: { p_host: string; p_path?: string | null } };

type RowOverrides = {
  tenant_id?: null;
  site_id?: string | null;
  generation?: string | number | null;
};

type ReleaseState = AdmissionState & {
  oldAddress: Answer;
  calls: Call[];
  admit: (args: AdmissionArgs) => Answer | Promise<Answer>;
};

const state = vi.hoisted((): ReleaseState => ({
  userId: null,
  rows: [],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: false,
  answer: () => ({ data: [], error: null }),
  oldAddress: { data: [], error: null },
  calls: [],
  admit: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A missing published page must rewrite without consulting the visitor's session. Count getUser and refuse any unexpected session RPC.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return { data: { user: null } };
      },
    },
    rpc: async (fn: string) => {
      throw new Error(fn);
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Release admission verifies the exact RPC and path, including a single read for missing pages and no read for media, against a fixed release inventory.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;

    return {
      rpc: (fn: string, args: Call["args"]) => {
        state.calls.push({ fn, args });

        if (fn === "resolve_verified_host") {
          const host = args.p_host;
          state.lookups.push(host);
          const answer = state.answer(host, state.lookups.length);

          return { abortSignal: () => Promise.resolve(answer) };
        }

        if (fn === "read_public_old_address") {
          return {
            setHeader: () => ({
              abortSignal: () => Promise.resolve(state.oldAddress),
            }),
          };
        }

        if (fn !== "admit_public_request_v2") {
          throw new Error(fn);
        }

        const { p_path } = args;
        assert.isDefined(p_path);
        const answer = state.admit({ ...args, p_path });

        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const donorModule = await import("../../../../apps/donor/proxy");

function admitted(
  releaseId: string | null,
  listed: unknown = releaseId === null ? null : true,
  extra: RowOverrides = {},
): Answer {
  return {
    data: [
      {
        tenant_id: TA,
        release_id: releaseId,
        listed,
        site_id: SITE_ID_A,
        generation: GEN_A,
        ...extra,
      },
    ],
    error: null,
  };
}

const knownAdmission = ({ p_path }: { p_path: string | null }) =>
  admitted(p_path === null ? null : R1);

const admissionReads = () =>
  state.calls.filter((call) => call.fn === "admit_public_request_v2");

const askedPaths = () => admissionReads().map((call) => call.args.p_path);

const refusedPageOfAdmittedName = () =>
  admitted(null, null, { tenant_id: null });

async function expectSiteNotFound(response: Response, label: string) {
  expect(response.status, label).toBe(200);
  expect(response.headers.get("x-middleware-rewrite"), label).toBe(
    `http://${SITE_A}/help/site-not-found`,
  );
  expect(response.headers.get("cache-control"), label).toBe("no-store");
  expect(response.headers.get("x-robots-tag"), label).toBe("noindex");
  await expect(response.text(), label).resolves.toBe("");
  expect(response.headers.get("set-cookie"), label).toBeNull();
  expect(response.headers.get("x-middleware-next"), label).toBeNull();
  expect(response.headers.get("location"), label).toBeNull();

  for (const name of [
    RELEASE_ID,
    NAME,
    "x-asym-tenant",
    "x-asym-role-class",
    "x-asym-front-origin",
    "x-asym-front-stamp",
  ]) {
    expect(forwarded(response, name), `${label}: ${name}`).toBeNull();
  }
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
  state.calls = [];
  state.oldAddress = { data: [], error: null };
  state.admit = knownAdmission;
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY", "test-site-chrome-signing-key-32b");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe.each([
  ["paths off", undefined, null],
  ["paths on", "1", TA],
] as const)(
  "release admission on, %s, on an organization's name",
  (_mode, paths, nameTenant) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
    });

    it.each(["/", "/about-us", "/about-us/team"])(
      "%s costs one admission read and forwards the admitted release ID",
      async (path) => {
        const res = await donorModule.proxy(
          donorRequest(SITE_A, path, { headers: { [RELEASE_ID]: FORGED } }),
        );

        expect(state.calls, path).toEqual([
          {
            fn: "admit_public_request_v2",
            args: { p_host: SITE_A, p_path: path },
          },
        ]);
        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(forwarded(res, RELEASE_ID), path).toBe(R1);
        expect(forwarded(res, NAME), path).toBe(nameTenant);
        expect(state.sessionReads, path).toBe(0);
      },
    );

    it.each([
      ["/about-us.rsc", "/about-us"],
      ["/index.rsc", "/"],
      ["/about-us.segments/_tree.segment.rsc", "/about-us"],
      ["/about-us/", "/about-us"],
    ])(
      "the transport form %s reads the page path %s and normalizes x-asym-pathname",
      async (raw, path) => {
        const { verifySiteChromeProof } =
          await import("../../../../packages/auth/release-admission");

        const res = await donorModule.proxy(
          donorRequest(SITE_A, raw, {
            headers: {
              "x-asym-pathname": "/spoofed",
              "x-asym-site-chrome": "forged",
            },
          }),
        );

        expect(admissionReads(), raw).toEqual([
          {
            fn: "admit_public_request_v2",
            args: { p_host: SITE_A, p_path: path },
          },
        ]);
        expect(forwarded(res, RELEASE_ID), raw).toBe(R1);
        expect(forwarded(res, "x-asym-pathname"), raw).toBe(path);
        const stamp = forwarded(res, "x-asym-site-chrome");
        expect(stamp, raw).not.toBe("forged");
        await expect(verifySiteChromeProof(SITE_A, path, stamp)).resolves.toBe(
          true,
        );
      },
    );

    it.each<[string, string, boolean, string | null]>([
      ["a link-only page", "/about-us", false, "noindex"],
      ["a link-only home page", "/", false, "noindex"],
      [
        "the transport form of a link-only page",
        "/about-us.rsc",
        false,
        "noindex",
      ],
      ["a listed page", "/about-us", true, null],
    ])(
      "%s (%s), listed %s, carries X-Robots-Tag %s",
      async (_label, path, listed, tag) => {
        state.admit = ({ p_path }) =>
          admitted(p_path === null ? null : R1, listed);
        const res = await donorModule.proxy(donorRequest(SITE_A, path));
        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(res.headers.get("x-robots-tag"), path).toBe(tag);
      },
    );

    it("a code-owned route carries no X-Robots-Tag", async () => {
      const res = await donorModule.proxy(donorRequest(SITE_A, "/privacy"));
      expect(res.headers.get("x-robots-tag")).toBeNull();
    });

    it.each<[string, Init]>([
      ["/privacy", {}],
      ["/terms", {}],
      ["/cookies", {}],
      ["/help/about", {}],
      ["/checkout", {}],
      ["/api/checkout/config", {}],
      ["/api/health", {}],
    ])(
      "the code-owned route %s reads status alone and forwards no release ID",
      async (path, init) => {
        const res = await donorModule.proxy(
          donorRequest(SITE_A, path, {
            ...init,
            headers: { ...init.headers, [RELEASE_ID]: FORGED },
          }),
        );

        expect(state.calls, path).toEqual([
          {
            fn: "admit_public_request_v2",
            args: { p_host: SITE_A, p_path: null },
          },
        ]);
        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(forwarded(res, RELEASE_ID), path).toBeNull();
        expect(forwarded(res, NAME), path).toBe(nameTenant);
      },
    );

    it("the media route /api/media/x reads nothing and forwards no release ID and no name: its handler admits the image itself (AL-2680 WP7 4f part 1, N1)", async () => {
      const res = await donorModule.proxy(
        donorRequest(SITE_A, "/api/media/x", {
          headers: { [RELEASE_ID]: FORGED },
        }),
      );

      expect(state.calls).toEqual([]);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("x-robots-tag")).toBeNull();
      expect(forwarded(res, RELEASE_ID)).toBeNull();
      expect(forwarded(res, NAME)).toBeNull();
    });

    it.each<[string, (string | null)[]]>([
      ["/", ["/"]],
      ["/about-us", ["/about-us"]],
      ["/privacy", [null]],
      ["/checkout", [null]],
      ["/api/health", [null]],
    ])(
      "a refused read answers %s with the empty 404, before any session read",
      async (path, asked) => {
        state.admit = () => ({ data: [], error: null });
        const res = await donorModule.proxy(donorRequest(SITE_A, path));
        await expectRefused(res, path);
        expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
        expect(askedPaths(), path).toEqual(asked);
        expect(state.sessionReads, path).toBe(0);
      },
    );

    describe("old addresses", () => {
      const destination = {
        path: "/about/team",
        site_id: SITE_ID_A,
        generation: GEN_A,
      };

      beforeEach(() => {
        state.admit = refusedPageOfAdmittedName;
        state.oldAddress = { data: [destination], error: null };
      });

      it.each(["GET", "HEAD"])(
        "sends %s straight to the current page with ordered query parameters and no caching",
        async (method) => {
          const query =
            "?via=a%20b&go=%2f&via=b+c&blank=&flag&next=https%3A%2F%2Fexample.com";

          const response = await donorModule.proxy(
            donorRequest(SITE_A, `/former/${query}`, {
              method,
              headers: { "x-forwarded-host": "other.example.org" },
            }),
          );

          expect(response.status).toBe(308);
          expect(response.headers.get("x-middleware-rewrite")).toBeNull();
          const url = new URL(response.headers.get("location") ?? "");
          expect(url.origin + url.pathname).toBe(`http://${SITE_A}/about/team`);
          expect([...url.searchParams]).toEqual([
            ...new URLSearchParams(query),
          ]);
          expect(response.headers.get("cache-control")).toBe(
            "private, no-store",
          );
          expect(response.headers.get("set-cookie")).toBeNull();
          expect(response.body).toBeNull();
          expect(state.calls).toEqual(
            ["admit_public_request_v2", "read_public_old_address"].map(
              (fn) => ({ fn, args: { p_host: SITE_A, p_path: "/former" } }),
            ),
          );
        },
      );

      it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
        "never looks for an old address for %s",
        async (method) => {
          const res = await donorModule.proxy(
            donorRequest(SITE_A, "/former", { method }),
          );

          await expectRefused(res, method);
          expect(state.calls).toHaveLength(1);
        },
      );

      it.each(["/", "/former.rsc", "/former.segments/_tree.segment.rsc"])(
        "never asks about the home page or a resolved transport at %s",
        async (path) => {
          const res = await donorModule.proxy(donorRequest(SITE_A, path));
          expect(res.headers.get("location")).toBeNull();
          expect(state.calls).toHaveLength(1);
        },
      );

      it.each([
        ["rsc", "1"],
        ["sec-fetch-dest", "image"],
        ["accept", "application/json"],
        ["accept", "text/x-component"],
        ["purpose", "prefetch"],
        ["sec-purpose", "prefetch"],
        ["next-router-prefetch", "1"],
        ["next-router-segment-prefetch", "/_tree"],
      ])("ignores %s: %s on a plain visit", async (name, value) => {
        const response = await donorModule.proxy(
          donorRequest(SITE_A, "/former", { headers: { [name]: value } }),
        );

        expect(response.status).toBe(308);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
      });

      it.each([
        { data: null, error: { message: "unavailable" } },
        { data: [destination, destination], error: null },
        { data: [{ ...destination, site_id: FORGED }], error: null },
        { data: [{ ...destination, generation: GEN_A + 1 }], error: null },
        ...[
          "/former",
          "/",
          "/login",
          "/about#x",
          "/about?next=1",
          "//foreign.example",
          "/a/../b",
          "/about%2fteam",
          "https://elsewhere.example",
        ].map((path) => ({ data: [{ ...destination, path }], error: null })),
      ])(
        "gives no destination when the lookup fails or is inconsistent %#",
        async (answer) => {
          state.oldAddress = answer;
          const res = await donorModule.proxy(donorRequest(SITE_A, "/former"));
          await expectRefused(res, "unconfirmed", 503);
          expect(state.calls).toHaveLength(2);
        },
      );
    });

    it.each(["/missing", "/about-us/gone", "/give", "/missionaries"])(
      "%s, a page the name's live release does not hold, is rewritten to the Site's own not-found page, noindex and no-store, once the name's status is admitted",
      async (path) => {
        const { verifySiteChromeProof } =
          await import("../../../../packages/auth/release-admission");

        state.admit = refusedPageOfAdmittedName;

        const res = await donorModule.proxy(
          donorRequest(SITE_A, path, {
            headers: {
              [RELEASE_ID]: FORGED,
              [NAME]: TB,
              "x-asym-pathname": "/spoofed",
              "x-asym-site-chrome": "forged",
            },
          }),
        );

        await expectSiteNotFound(res, path);
        expect(forwarded(res, "x-asym-pathname"), path).toBe(
          "/help/site-not-found",
        );
        const stamp = forwarded(res, "x-asym-site-chrome");
        expect(stamp, path).not.toBe("forged");
        await expect(
          verifySiteChromeProof(SITE_A, "/help/site-not-found", stamp),
        ).resolves.toBe(true);
        expect(askedPaths(), path).toEqual([path]);
        expect(state.sessionReads, path).toBe(0);
      },
    );

    it("answers a HEAD request for a missing page as it answers GET", async () => {
      state.admit = refusedPageOfAdmittedName;
      await expectSiteNotFound(
        await donorModule.proxy(
          donorRequest(SITE_A, "/missing", { method: "HEAD" }),
        ),
        "HEAD",
      );
      expect(askedPaths()).toEqual(["/missing"]);
    });

    it("keeps the visitor's session out of the Site's not-found page and forwards their other cookies", async () => {
      state.admit = refusedPageOfAdmittedName;

      const res = await donorModule.proxy(
        donorRequest(SITE_A, "/missing", {
          headers: {
            cookie: "sb-local-auth-token=secret; theme=dark",
            authorization: "Bearer secret",
          },
        }),
      );

      await expectSiteNotFound(res, "with a session");
      expect(forwarded(res, "cookie")).toBe("theme=dark");
      expect(forwarded(res, "authorization")).toBeNull();
    });

    it.each<[string, Init]>([
      ["/missing.rsc", {}],
      ["/missing.segments/_tree.segment.rsc", {}],
      ["/missing", { method: "POST", body: "x" }],
    ])(
      "%s, a missing page asked in a form the not-found page does not answer, is the empty 404 after its one read",
      async (path, init) => {
        state.admit = refusedPageOfAdmittedName;
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, path, init)),
          path,
        );
        expect(askedPaths(), path).toEqual(["/missing"]);
      },
    );

    it("answers 503 no-store after a single failed admission read", async () => {
      state.admit = () => ({ data: null, error: { message: "unavailable" } });
      await expectRefused(
        await donorModule.proxy(donorRequest(SITE_A, "/missing")),
        "database unavailable",
        503,
      );
      expect(askedPaths()).toEqual(["/missing"]);
    });

    it.each([
      "/help/site-not-found",
      "/help/site-not-found/",
      "/help/site-not-found.rsc",
    ])(
      "%s, the Site's not-found route, which only the proxy rewrites to, is the empty 404 with noindex and no admission read",
      async (path) => {
        const res = await donorModule.proxy(donorRequest(SITE_A, path));
        await expectRefused(res, path);
        expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
        expect(state.calls, path).toEqual([]);
      },
    );

    it("leaves the router key out of the website home address", async () => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "account.localhost:25160");

      const response = await donorModule.proxy(
        donorRequest(SITE_A, "/home?from=mail&_rsc=cache", {
          headers: { rsc: "1" },
        }),
      );

      expect(response.headers.get("location")).toBe(
        `http://${SITE_A}/?from=mail`,
      );
    });

    it.each(["/home?from=mail", "/home/?from=mail"])(
      "%s answers 308 to the Site's home, keeping the query, after one admission read of the home page",
      async (path) => {
        const res = await donorModule.proxy(
          donorRequest(SITE_A, path, {
            headers: { [RELEASE_ID]: FORGED },
          }),
        );

        expect(res.status, path).toBe(308);
        expect(res.headers.get("location"), path).toBe(
          `http://${SITE_A}/?from=mail`,
        );
        expect(res.headers.get("cache-control"), path).toBe("no-store");
        expect(res.headers.get("x-middleware-next"), path).toBeNull();
        expect(res.headers.get("set-cookie"), path).toBeNull();
        expect(state.calls, path).toEqual([
          {
            fn: "admit_public_request_v2",
            args: { p_host: SITE_A, p_path: "/" },
          },
        ]);
        expect(state.sessionReads, path).toBe(0);
      },
    );

    it.each<[string, () => Answer, number]>([
      ["a refused home page", () => ({ data: [], error: null }), 404],
      ["a failed read", () => ({ data: null, error: { message: "x" } }), 503],
    ])(
      "/home on %s answers the empty refusal",
      async (label, answer, status) => {
        state.admit = answer;
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, "/home")),
          label,
          status,
        );
        expect(askedPaths(), label).toEqual(["/"]);
      },
    );

    it.each(["/home", "/home/"])(
      "%s on a name no Site holds answers the empty 404 with noindex and no redirect",
      async (path) => {
        state.admit = (args) =>
          args.p_host === UNKNOWN
            ? { data: [], error: null }
            : knownAdmission(args);
        const res = await donorModule.proxy(donorRequest(UNKNOWN, path));
        await expectRefused(res, `unknown ${path}`);
        expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
      },
    );

    it.each(["/home.rsc", "/home.segments/_tree.segment.rsc"])(
      "%s, a transport form of /home, is the empty 404 with no admission read",
      async (path) => {
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, path)),
          path,
        );
        expect(state.calls, path).toEqual([]);
      },
    );

    it.each<[string, string, () => Answer | Promise<Answer>]>([
      [
        "/about-us",
        "an error",
        () => ({ data: null, error: { message: "x" } }),
      ],
      ["/about-us", "no array", () => ({ data: {}, error: null })],
      [
        "/about-us",
        "two rows",
        () => ({
          data: [admitted(R1).data, admitted(R1).data].flat(),
          error: null,
        }),
      ],
      [
        "/about-us",
        "a tenant that is not an ID",
        () => ({
          data: [{ tenant_id: "TA", release_id: R1, listed: true }],
          error: null,
        }),
      ],
      [
        "/about-us",
        "Site standing without its generation",
        () => admitted(null, null, { tenant_id: null, generation: null }),
      ],
      [
        "/about-us",
        "Site standing with a listing",
        () => admitted(null, true, { tenant_id: null }),
      ],
      [
        "/privacy",
        "refused-page standing on a status read",
        () => admitted(null, null, { tenant_id: null }),
      ],
      ["/about-us", "no release on a page read", () => admitted(null)],
      ["/about-us", "a release that is not an ID", () => admitted("r1")],
      ["/privacy", "a release on a status read", () => admitted(R1)],
      [
        "/about-us",
        "no listing on a page read",
        () => ({ data: [{ tenant_id: TA, release_id: R1 }], error: null }),
      ],
      ["/about-us", "a null listing on a page read", () => admitted(R1, null)],
      [
        "/about-us",
        "a listing that is not a boolean",
        () => admitted(R1, "true"),
      ],
      ["/privacy", "a listing on a status read", () => admitted(null, false)],
      [
        "/about-us",
        "a thrown call",
        () => {
          throw new Error("down");
        },
      ],
      ["/about-us", "a rejected call", () => Promise.reject(new Error("down"))],
    ])("%s answers 503 no-store on %s", async (path, _label, answer) => {
      state.admit = answer;
      await expectRefused(
        await donorModule.proxy(donorRequest(SITE_A, path)),
        `${path} ${_label}`,
        503,
      );
      expect(state.sessionReads).toBe(0);
    });

    it("answers 503 no-store when no answer comes within three seconds", async () => {
      vi.useFakeTimers();
      state.admit = () => new Promise<Answer>(() => {});
      const pending = donorModule.proxy(donorRequest(SITE_A, "/about-us"));
      await vi.advanceTimersByTimeAsync(3000);
      await expectRefused(await pending, "timeout", 503);
      expect(state.sessionReads).toBe(0);
    });

    describe("an address no page may hold", () => {
      const RESERVED = [
        "/workers",
        "/workers/x",
        "/funds",
        "/projects",
        "/care",
        "/give/monthly",
        "/missionaries/x",
        "/web-studio/x",
        "/help",
        "/help/contact",
        "/privacy/missing",
        "/terms/2024",
        "/cookies/x",
        "/checkout/x",
        "/Admin",
        "/Workers/x",
        "/admin",
        "/admin/crm/",
        "/missionary/updates",
        "/login",
        "/login/",
        "/register",
        "/forgot-password/reset",
        "/donor-dashboard",
        "/donor-dashboard/wallet",
        "/no-access",
      ];

      it.each(RESERVED)(
        "%s is rewritten to the Site's own not-found page after one status read and no session read",
        async (path) => {
          const { verifySiteChromeProof } =
            await import("../../../../packages/auth/release-admission");

          const res = await donorModule.proxy(
            donorRequest(SITE_A, path, {
              headers: {
                cookie: "sb-local-auth-token=secret; theme=dark",
                authorization: "Bearer secret",
                [RELEASE_ID]: FORGED,
                [SITE_ID]: FORGED,
                [NAME_GEN]: "999",
                [NAME]: TB,
                "x-asym-pathname": "/spoofed",
                "x-asym-site-chrome": "forged",
              },
            }),
          );

          await expectSiteNotFound(res, path);
          expect(state.calls, path).toEqual([
            {
              fn: "admit_public_request_v2",
              args: { p_host: SITE_A, p_path: null },
            },
          ]);
          expect(state.sessionReads, path).toBe(0);
          expect(forwarded(res, SITE_ID), path).toBe(SITE_ID_A);
          expect(forwarded(res, NAME_GEN), path).toBe(String(GEN_A));
          expect(forwarded(res, "cookie"), path).toBe("theme=dark");
          expect(forwarded(res, "authorization"), path).toBeNull();
          expect(forwarded(res, "x-asym-pathname"), path).toBe(
            "/help/site-not-found",
          );
          await expect(
            verifySiteChromeProof(
              SITE_A,
              "/help/site-not-found",
              forwarded(res, "x-asym-site-chrome"),
            ),
            path,
          ).resolves.toBe(true);
        },
      );

      it("answers a HEAD request as it answers GET", async () => {
        await expectSiteNotFound(
          await donorModule.proxy(
            donorRequest(SITE_A, "/workers", { method: "HEAD" }),
          ),
          "HEAD /workers",
        );
        expect(askedPaths()).toEqual([null]);
      });

      it("answers /checkout the same way while guest giving is closed", async () => {
        vi.stubEnv("GUEST_GIVING_ENABLED", "");
        vi.resetModules();
        const closed = await import("../../../../apps/donor/proxy");
        await expectSiteNotFound(
          await closed.proxy(donorRequest(SITE_A, "/checkout")),
          "/checkout",
        );
        expect(askedPaths()).toEqual([null]);
        expect(state.sessionReads).toBe(0);
      });

      it.each<[string, Init]>([
        ["/api/profile", {}],
        ["/api/profile.rsc", {}],
        ["/API/profile", {}],
        ["/auth", {}],
        ["/auth/callback", {}],
        ["/auth/nope", {}],
        ["/Auth/nope", {}],
        ["/_next/nope", {}],
        ["/_NEXT/nope", {}],
        ["/help/not-found", {}],
        ["/Help/Not-Found", {}],
        ["/Help/site-not-found", {}],
        ["/workers.rsc", {}],
        ["/workers.segments/_tree.segment.rsc", {}],
        ["/privacy/missing.rsc", {}],
        ["/login.rsc", {}],
        ["/admin.rsc", {}],
        ["/admin/crm.rsc", {}],
        ["/Admin.rsc", {}],
        ["/admin//crm", {}],
        ["/admin/a%5cb", {}],
        ["/workers", { method: "POST", body: "x" }],
        ["/login", { method: "POST", body: "x" }],
        ["/admin", { method: "DELETE" }],
        ["/Admin", { method: "PUT", body: "x" }],
      ])(
        "%s (%j) keeps the empty 404 with no admission read and no session read",
        async (path, init) => {
          await expectRefused(
            await donorModule.proxy(donorRequest(SITE_A, path, init)),
            path,
          );
          expect(state.calls, path).toEqual([]);
          expect(state.sessionReads, path).toBe(0);
        },
      );

      it.each<[string, () => Answer | Promise<Answer>]>([
        [
          "a name no Site holds, an inactive Site or a suspended organization",
          () => ({ data: [], error: null }),
        ],
        ["a failed read", () => ({ data: null, error: { message: "x" } })],
        ["a rejected read", () => Promise.reject(new Error("down"))],
        [
          "a status without its Site",
          () => admitted(null, null, { site_id: null }),
        ],
        [
          "a status without its generation",
          () => admitted(null, null, { generation: null }),
        ],
      ])("keeps the empty 404, never a 503, on %s", async (label, answer) => {
        state.admit = answer;

        for (const path of ["/workers", "/Admin", "/admin", "/login"]) {
          state.calls = [];
          const res = await donorModule.proxy(donorRequest(SITE_A, path));
          await expectRefused(res, `${path}: ${label}`);
          expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
          expect(askedPaths(), path).toEqual([null]);
          expect(state.sessionReads, path).toBe(0);
        }
      });

      it("keeps the empty 404 with no read while releases are off", async () => {
        vi.stubEnv("PUBLIC_RELEASES_ENABLED", undefined);

        for (const path of ["/workers", "/Admin", "/admin", "/login"]) {
          await expectRefused(
            await donorModule.proxy(donorRequest(SITE_A, path)),
            path,
          );
        }

        expect(state.calls).toEqual([]);
        expect(state.sessionReads).toBe(0);
      });
    });

    it.each(["/help/not-found", "/help/not-found/", "/help/not-found.rsc"])(
      "%s, the application's not-found route, which only Core's names are rewritten to, is the empty 404 with no admission read",
      async (path) => {
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, path)),
          path,
        );
        expect(state.calls, path).toEqual([]);
        expect(state.sessionReads, path).toBe(0);
      },
    );

    it("makes no read without a host", async () => {
      await expectRefused(
        await donorModule.proxy(donorRequest(null, "/about-us")),
        "no host",
      );
      expect(state.calls).toEqual([]);
    });

    it("takes the organization from the host header only", async () => {
      const req = new NextRequest(
        "http://url-host.localhost:9999/about-us?host=x&tenant=y",
        {
          headers: {
            host: SITE_A,
            "x-forwarded-host": HOME_B,
            [NAME]: "00000000-0000-0000-0000-000000000002",
          },
        },
      );

      const res = await donorModule.proxy(req);
      expect(state.calls).toEqual([
        {
          fn: "admit_public_request_v2",
          args: { p_host: SITE_A, p_path: "/about-us" },
        },
      ]);
      expect(forwarded(res, NAME)).toBe(nameTenant);
    });

    it("strips client-sent x-asym-site-id and x-asym-name-generation and forwards the admitted values beside x-asym-release-id", async () => {
      state.admit = () => admitted(R1, true, { generation: 7 });

      const res = await donorModule.proxy(
        donorRequest(SITE_A, "/about-us", {
          headers: {
            [RELEASE_ID]: FORGED,
            [SITE_ID]: FORGED,
            [NAME_GEN]: "999",
          },
        }),
      );

      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(forwarded(res, RELEASE_ID)).toBe(R1);
      expect(forwarded(res, SITE_ID)).toBe(SITE_ID_A);
      expect(forwarded(res, NAME_GEN)).toBe("7");
    });

    it("strips client-sent x-asym-site-id and x-asym-name-generation on the Site not-found rewrite and forwards the admitted tuple", async () => {
      state.admit = refusedPageOfAdmittedName;

      const res = await donorModule.proxy(
        donorRequest(SITE_A, "/missing", {
          headers: {
            [SITE_ID]: FORGED,
            [NAME_GEN]: "999",
          },
        }),
      );

      expect(forwarded(res, SITE_ID)).toBe(SITE_ID_A);
      expect(forwarded(res, NAME_GEN)).toBe(String(GEN_A));
    });
  },
);

describe("the admission parser carries whether the page is listed", () => {
  const client = (answer: Answer) => ({
    rpc: () => ({ abortSignal: () => Promise.resolve(answer) }),
  });

  it.each([true, false])(
    "carries listed %s from a page read",
    async (listed) => {
      const { admitPublicRequest } =
        await import("../../../../packages/auth/release-admission");

      await expect(
        admitPublicRequest(SITE_A, "/about-us", client(admitted(R1, listed))),
      ).resolves.toEqual({
        kind: "admitted",
        tenantId: TA,
        releaseId: R1,
        listed,
        siteId: SITE_ID_A,
        generation: GEN_A,
      });
    },
  );

  it("carries no listing from a status read", async () => {
    const { admitPublicRequest } =
      await import("../../../../packages/auth/release-admission");

    await expect(
      admitPublicRequest(SITE_A, null, client(admitted(null))),
    ).resolves.toEqual({
      kind: "admitted",
      tenantId: TA,
      releaseId: null,
      listed: null,
      siteId: SITE_ID_A,
      generation: GEN_A,
    });
  });

  it.each<[string, RowOverrides]>([
    ["missing site_id", { site_id: undefined }],
    ["null site_id", { site_id: null }],
    ["non-canonical site_id", { site_id: "site-1" }],
    ["missing generation", { generation: undefined }],
    ["null generation", { generation: null }],
    ["zero generation", { generation: 0 }],
    ["negative generation", { generation: -1 }],
    ["fractional generation", { generation: 1.5 }],
    ["string generation", { generation: "1" }],
  ])(
    "refuses a page admission row with %s, the same answer as an unknown name",
    async (_label, overrides) => {
      const { admitPublicRequest } =
        await import("../../../../packages/auth/release-admission");

      await expect(
        admitPublicRequest(
          SITE_A,
          "/about-us",
          client(admitted(R1, true, overrides)),
        ),
      ).resolves.toEqual({ kind: "refused" });
    },
  );
});

describe("release admission on, on Core's names", () => {
  it.each(["/privacy", "/terms"])(
    "%s makes no admission read",
    async (path) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
      await donorModule.proxy(donorRequest(CORE, path));
      expect(admissionReads(), path).toEqual([]);
    },
  );

  it("strips client-sent x-asym-site-id and x-asym-name-generation on Core's host", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);

    const res = await donorModule.proxy(
      donorRequest(CORE, "/privacy", {
        headers: {
          [SITE_ID]: FORGED,
          [NAME_GEN]: "99",
        },
      }),
    );

    expect(forwarded(res, SITE_ID)).toBeNull();
    expect(forwarded(res, NAME_GEN)).toBeNull();
  });

  it.each(["/help/site-not-found", "/help/site-not-found/"])(
    "%s, the Site's not-found route asked for on Core's name, is answered as a mistyped address is and strips spoofed x-asym-pathname",
    async (path) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);

      const res = await donorModule.proxy(
        donorRequest(CORE, path, {
          headers: {
            "x-asym-pathname": "/spoofed",
            "x-asym-site-chrome": "forged",
          },
        }),
      );

      await expectNotFoundPageRewrite(res, path, `http://${CORE}`);
      expect(forwarded(res, "x-asym-pathname"), path).toBeNull();
      expect(forwarded(res, "x-asym-site-chrome"), path).toBeNull();
      expect(state.calls, path).toEqual([]);
    },
  );
});

describe.each(["true", "false"])(
  "/home on Core's name, release switch %s",
  (releases) => {
    it("answers 308 to /, keeping the query, with no read", async () => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
      const res = await donorModule.proxy(donorRequest(CORE, "/home?x=1"));
      expect(res.status).toBe(308);
      expect(res.headers.get("location")).toBe(`http://${CORE}/?x=1`);
      expect(res.headers.get("x-middleware-next")).toBeNull();
      expect(state.calls).toEqual([]);
      expect(state.sessionReads).toBe(0);
    });
  },
);

describe("release admission off, /home on an organization's name", () => {
  beforeEach(() => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
  });

  it("answers 308 to / with no Site name once the verified domain is active for the website (switch-off contract checks resolve_verified_host alone, matching other switch-off website routes; Site status, tenant status and home release head are gated once PUBLIC_RELEASES_ENABLED=true)", async () => {
    const res = await donorModule.proxy(donorRequest(SITE_A, "/home"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`http://${SITE_A}/`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.text()).resolves.toBe("");
    expect(state.lookups).toEqual([SITE_A]);
    expect(admissionReads()).toEqual([]);
  });

  it.each<[string, string, () => void, number]>([
    ["a name no Site holds", UNKNOWN, () => {}, 404],
    ["a name still in ready state", "ready-b.localhost:25160", () => {}, 404],
    [
      "a donor-account-only name (not for website)",
      "bare-b.localhost:25160",
      () => {},
      404,
    ],
    [
      "a failed lookup",
      SITE_A,
      () => {
        state.answer = () => ({ data: null, error: { message: "x" } });
      },
      503,
    ],
  ])(
    "on %s (%s) answers the empty refusal",
    async (label, host, arrange, status) => {
      arrange();
      const res = await donorModule.proxy(donorRequest(host, "/home"));
      await expectRefused(res, label, status);

      expect(res.headers.get("x-robots-tag"), label).toBe(
        status === 404 ? "noindex" : null,
      );

      expect(admissionReads(), label).toEqual([]);
    },
  );
});

describe("siteChromeProof requires a validated shared server signing key and exempt /api strips x-asym-site-chrome", () => {
  const VALID_KEY = "a".repeat(32);
  const PREVIOUS_KEY = "b".repeat(32);

  function clearSigningKeys() {
    vi.stubEnv("FRONT_STAMP_KEY_ADMIN", "");
    vi.stubEnv("FRONT_STAMP_KEY", "");
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "");
    vi.stubEnv("INNGEST_SIGNING_KEY", "");
  }

  async function forgeWithSecret(
    secret: string,
    host: string,
    pathname: string,
  ) {
    const encoder = new TextEncoder();

    const derived = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(`asym-site-chrome-key-v1\0${secret}`),
    );

    const key = await crypto.subtle.importKey(
      "raw",
      derived,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );

    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(`v1\n${host.trim().toLowerCase()}\n${pathname}`),
    );

    const b64url = Buffer.from(sig).toString("base64url");

    return `v1.${b64url}`;
  }

  it("fails closed when only TURNSTILE_SECRET_KEY (including Cloudflare test key) is set and rejects a Turnstile-forged proof", async () => {
    clearSigningKeys();
    const turnstileTestKey = "1x0000000000000000000000000000000AA";
    vi.stubEnv("TURNSTILE_SECRET_KEY", turnstileTestKey);

    const { signSiteChromeProof, verifySiteChromeProof } =
      await import("../../../../packages/auth/release-admission");

    await expect(signSiteChromeProof(SITE_A, "/")).resolves.toBeNull();
    const forged = await forgeWithSecret(turnstileTestKey, SITE_A, "/");
    await expect(verifySiteChromeProof(SITE_A, "/", forged)).resolves.toBe(
      false,
    );
  });

  it("fails closed when no server signing key is configured (no process-local UUID fallback)", async () => {
    clearSigningKeys();
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");

    const { signSiteChromeProof, verifySiteChromeProof } =
      await import("../../../../packages/auth/release-admission");

    await expect(signSiteChromeProof(SITE_A, "/about-us")).resolves.toBeNull();
    await expect(
      verifySiteChromeProof(
        SITE_A,
        "/about-us",
        "v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      ),
    ).resolves.toBe(false);
  });

  it("rejects short (< 32-byte) server keys", async () => {
    clearSigningKeys();
    vi.stubEnv("FRONT_STAMP_KEY", "too-short-key");

    const { signSiteChromeProof, verifySiteChromeProof } =
      await import("../../../../packages/auth/release-admission");

    await expect(signSiteChromeProof(SITE_A, "/")).resolves.toBeNull();
    const forged = await forgeWithSecret("too-short-key", SITE_A, "/");
    await expect(verifySiteChromeProof(SITE_A, "/", forged)).resolves.toBe(
      false,
    );
  });

  it.each([
    "FRONT_STAMP_KEY_ADMIN",
    "FRONT_STAMP_KEY",
    "RESEND_ENCRYPTION_KEY",
    "INNGEST_SIGNING_KEY",
  ] as const)(
    "signs and verifies with a valid >= 32-byte %s",
    async (envKey) => {
      clearSigningKeys();
      vi.stubEnv(envKey, VALID_KEY);

      const { signSiteChromeProof, verifySiteChromeProof } =
        await import("../../../../packages/auth/release-admission");

      const proof = await signSiteChromeProof(SITE_A, "/about-us");
      expect(proof).toMatch(/^v1\.[A-Za-z0-9_-]{43}$/);
      await expect(
        verifySiteChromeProof(SITE_A, "/about-us", proof),
      ).resolves.toBe(true);
      await expect(verifySiteChromeProof(SITE_A, "/", proof)).resolves.toBe(
        false,
      );
    },
  );

  it("accepts FRONT_STAMP_KEY_PREVIOUS during rotation when FRONT_STAMP_KEY is configured", async () => {
    clearSigningKeys();
    vi.stubEnv("FRONT_STAMP_KEY", PREVIOUS_KEY);

    const { signSiteChromeProof, verifySiteChromeProof } =
      await import("../../../../packages/auth/release-admission");

    const oldProof = await signSiteChromeProof(SITE_A, "/about-us");
    expect(oldProof).toMatch(/^v1\.[A-Za-z0-9_-]{43}$/);

    vi.stubEnv("FRONT_STAMP_KEY", VALID_KEY);
    vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", PREVIOUS_KEY);
    await expect(
      verifySiteChromeProof(SITE_A, "/about-us", oldProof),
    ).resolves.toBe(true);
  });

  it("admitExemptRequest strips x-asym-site-chrome on exempt /api/ routes", async () => {
    const { admitExemptRequest } =
      await import("../../../../packages/auth/front");

    const res = await admitExemptRequest(
      new NextRequest("http://admin.localhost/api/health/migrations", {
        headers: {
          host: "admin.localhost",
          "x-asym-site-chrome": "v1.forged",
        },
      }),
      "/api/health/migrations",
      "staff",
    );

    expect(forwarded(res, "x-asym-site-chrome")).toBeNull();
  });
});
