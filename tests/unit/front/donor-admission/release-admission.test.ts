import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  donorRequest,
  expectRefused,
  forwarded,
  HOME_B,
  NAME,
  resetOnMode,
  SITE_A,
  TA,
} from "./fixtures";

import type { Answer, Init } from "./fixtures";

vi.hoisted(() => {
  process.env.GUEST_GIVING_ENABLED = "true";
  process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
  process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY = "pk_test_51giving";
});

const RELEASE_ID = "x-asym-release-id";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const FORGED = "00000000-0000-4000-8000-0000000000ff";
const CORE = "localhost:25160";

type Call = { fn: string; args: Record<string, unknown> };

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [] as string[],
  lookupClients: 0,
  offMode: false,
  answer: (() => ({ data: [], error: null })) as (
    host: string,
    callIndex: number,
  ) => Answer,
  calls: [] as Call[],
  admit: (() => ({ data: [], error: null })) as (args: {
    p_host: string;
    p_path: string | null;
  }) => Answer | Promise<Answer>,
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
        return { data: { user: null } };
      },
    },
    rpc: async (fn: string) => {
      throw new Error(fn);
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;
    return {
      rpc: (fn: string, args: Record<string, unknown>) => {
        state.calls.push({ fn, args });
        if (fn === "resolve_verified_host") {
          const host = String(args.p_host);
          state.lookups.push(host);
          const answer = state.answer(host, state.lookups.length);
          return { abortSignal: () => Promise.resolve(answer) };
        }
        if (fn !== "admit_public_request") throw new Error(fn);
        const answer = state.admit(
          args as { p_host: string; p_path: string | null },
        );
        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const donorModule = await import("../../../../apps/donor/proxy");

function admitted(
  releaseId: string | null,
  listed: unknown = releaseId === null ? null : true,
): Answer {
  return {
    data: [{ tenant_id: TA, release_id: releaseId, listed }],
    error: null,
  };
}

const knownAdmission = ({ p_path }: { p_path: string | null }) =>
  admitted(p_path === null ? null : R1);

const admissionReads = () =>
  state.calls.filter((call) => call.fn === "admit_public_request");

beforeEach(() => {
  resetOnMode(state);
  state.calls = [];
  state.admit = knownAdmission;
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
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
  (_label, paths, nameTenant) => {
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
            fn: "admit_public_request",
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
    ])("the transport form %s reads the page path %s", async (raw, path) => {
      const res = await donorModule.proxy(donorRequest(SITE_A, raw));
      expect(admissionReads(), raw).toEqual([
        { fn: "admit_public_request", args: { p_host: SITE_A, p_path: path } },
      ]);
      expect(forwarded(res, RELEASE_ID), raw).toBe(R1);
    });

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
      ["/api/media/x", {}],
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
            fn: "admit_public_request",
            args: { p_host: SITE_A, p_path: null },
          },
        ]);
        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(forwarded(res, RELEASE_ID), path).toBeNull();
        expect(forwarded(res, NAME), path).toBe(nameTenant);
      },
    );

    it.each(["/", "/about-us", "/privacy", "/checkout", "/api/health"])(
      "a refused read answers %s with the empty 404, before any session read",
      async (path) => {
        state.admit = () => ({ data: [], error: null });
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, path)),
          path,
        );
        expect(admissionReads(), path).toHaveLength(1);
        expect(state.sessionReads, path).toBe(0);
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
    });

    it.each([
      "/privacy/missing",
      "/terms/2024",
      "/cookies/x",
      "/help",
      "/help/contact",
      "/privacy/missing.rsc",
    ])(
      "%s, under a code route but answered by no route, is the empty 404 with no admission read",
      async (path) => {
        await expectRefused(
          await donorModule.proxy(donorRequest(SITE_A, path)),
          path,
        );
        expect(state.calls, path).toEqual([]);
        expect(state.sessionReads, path).toBe(0);
      },
    );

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

    it.each([
      "/workers",
      "/home",
      "/login",
      "/donor-dashboard",
      "/api/profile",
    ])("%s is refused with no admission read", async (path) => {
      await expectRefused(
        await donorModule.proxy(donorRequest(SITE_A, path)),
        path,
      );
      expect(state.calls, path).toEqual([]);
    });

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
          fn: "admit_public_request",
          args: { p_host: SITE_A, p_path: "/about-us" },
        },
      ]);
      expect(forwarded(res, NAME)).toBe(nameTenant);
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
    });
  });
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
});
