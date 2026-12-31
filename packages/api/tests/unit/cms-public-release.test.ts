import { nextWork } from "./next-request-store";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import type { PublicUseCacheStore } from "next/dist/server/app-render/work-unit-async-storage.external";
import { defaultConfig } from "next/dist/server/config-shared";
import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { entryAt } from "../fixtures/defined";
import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";

const T1 = "00000000-0000-4000-8000-000000000001";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const R2 = "00000000-0000-4000-8000-0000000000a2";
const S1 = "00000000-0000-4000-8000-0000000000b1";
const S2 = "00000000-0000-4000-8000-0000000000b2";
const GEN = 1;
const HOST = "site-a.localhost:3168";

type RpcAnswer = { data: unknown; error: unknown };

const rpcArgsSchema = z.record(z.string(), z.string());

type ReleaseTestState = {
  admitAnswer: RpcAnswer;
  answer: RpcAnswer;
  stalledRpc: "admit_public_request_v2" | "read_public_release" | null;
  calls: { fn: string; args: Record<string, string> }[];
  capabilities: (string | null)[];
  signals: { fn: string; signal: AbortSignal }[];
  lives: unknown[];
  tags: string[];
};

const state: ReleaseTestState = {
  admitAnswer: { data: [], error: null },
  answer: { data: [], error: null },
  stalledRpc: null,
  calls: [],
  capabilities: [],
  signals: [],
  lives: [],
  tags: [],
};

const {
  readPublicRelease: read,
  publicSiteGenerationTag,
  isValidPublicCacheTag,
} = await import("../../src/cms/public");

function readPublicRelease(...args: Parameters<typeof read>) {
  const store: PublicUseCacheStore = {
    type: "cache",
    phase: "render",
    consumerWillServerCache: true,
    implicitTags: undefined,
    draftMode: undefined,
    revalidate: Infinity,
    expire: Infinity,
    stale: Infinity,
    tags: null,
    explicitRevalidate: undefined,
    explicitExpire: undefined,
    explicitStale: undefined,
    hmrRefreshHash: undefined,
    isHmrRefresh: false,
    serverComponentsHmrCache: undefined,
    forceRevalidate: false,
    outerOwnerStack: undefined,
    pendingNestedCacheMetadata: new Set(),
    fallbackRootParamsPrerender: null,
    rootParams: undefined,
    readRootParamNames: new Set(),
    dynamicNestedCacheError: undefined,
  };

  return workAsyncStorage
    .run(nextWork("/about-us/page"), () =>
      workUnitAsyncStorage.run(store, () => read(...args)),
    )
    .finally(() => {
      const {
        explicitRevalidate: revalidate,
        explicitExpire: expire,
        explicitStale: stale,
      } = store;

      if (
        revalidate !== undefined ||
        expire !== undefined ||
        stale !== undefined
      ) {
        state.lives.push({ revalidate, expire, stale });
      }

      state.tags.push(...(store.tags ?? []));
    });
}

const BODY = {
  schemaVersion: 1,
  family: "standard",
  title: "About our ministry",
  slug: "about-us",
  path: "/about-us",
  summary: "Who we are.",
  seoDescription: "Who we are and how we serve.",
  missionaryId: null,
  fundId: null,
  blocks: [{ blockType: "hero", headline: "Who we are" }],
  content: null,
  legacyContentFallback: false,
};

beforeEach(() => {
  vi.stubEnv("__NEXT_USE_CACHE", "1");
  state.admitAnswer = {
    data: [
      {
        tenant_id: T1,
        release_id: R1,
        listed: true,
        site_id: S1,
        generation: GEN,
      },
    ],
    error: null,
  };
  state.answer = { data: [{ body: BODY }], error: null };
  state.stalledRpc = null;
  state.calls = [];
  state.capabilities = [];
  state.signals = [];
  state.lives = [];
  state.tags = [];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const fn = postgrestRequestUrl(input).pathname.replace(
        /^\/rest\/v1\/rpc\//,
        "",
      );

      const args = await parsePostgrestJsonBody(init, rpcArgsSchema);
      state.calls.push({ fn, args });
      state.capabilities.push(
        new Headers(init?.headers).get("x-asym-live-fund-links"),
      );

      if (init?.signal) {
        state.signals.push({ fn, signal: init.signal });
      }

      if (state.stalledRpc === fn) {
        return await new Promise<Response>(() => {});
      }

      const resolved =
        fn === "admit_public_request_v2" ? state.admitAnswer : state.answer;

      if (resolved.error !== null && resolved.error !== undefined) {
        return Response.json(resolved.error, { status: 500 });
      }

      return Response.json(resolved.data);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function readReleaseOutcome(): Promise<string> {
  try {
    await readPublicRelease(HOST, "/about-us", R1, S1, GEN);

    return "answered";
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("readPublicRelease", () => {
  it("reads the body through read_public_release with the host, path, release ID, site ID and generation, tags it, and keeps it for good", async () => {
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toEqual({
      audience: "public",
      family: "standard",
      title: "About our ministry",
      summary: "Who we are.",
      description: "Who we are and how we serve.",
      blocks: BODY.blocks,
      content: null,
    });
    expect(state.calls).toEqual([
      {
        fn: "admit_public_request_v2",
        args: { p_host: HOST, p_path: "/about-us" },
      },
      {
        fn: "read_public_release",
        args: { p_host: HOST, p_path: "/about-us", p_release_id: R1 },
      },
    ]);
    expect(state.capabilities).toEqual(["1", null]);
    const expectedTag = publicSiteGenerationTag(S1, GEN);
    expect(isValidPublicCacheTag(expectedTag)).toBe(true);
    expect(state.tags).toEqual([expectedTag]);
    expect(state.lives).toEqual([defaultConfig.cacheLife.max]);
  });

  it.each(["/checkout?fund_id=00000000-0000-4000-8000-0000000000d1", ""])(
    "never caches a fund link projection (%s) across a visibility change",
    async (buttonHref) => {
      const blocks = [{ blockType: "call-to-action", buttonHref }];
      state.answer = {
        data: [{ body: { ...BODY, blocks, hasFundReferences: true } }],
        error: null,
      };
      await expect(
        readPublicRelease(HOST, "/about-us", R1, S1, GEN),
      ).resolves.toMatchObject({ blocks });
      expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
      expect(state.tags).toEqual([]);
    },
  );

  it("refuses a row of another Site or another generation and keeps nothing", async () => {
    state.admitAnswer = {
      data: [
        {
          tenant_id: T1,
          release_id: R1,
          listed: true,
          site_id: S2,
          generation: GEN,
        },
      ],
      error: null,
    };
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
    expect(state.tags).toEqual([]);
    expect(state.calls.some((call) => call.fn === "read_public_release")).toBe(
      false,
    );

    state.calls = [];
    state.lives = [];
    state.tags = [];
    state.admitAnswer = {
      data: [
        {
          tenant_id: T1,
          release_id: R1,
          listed: true,
          site_id: S1,
          generation: GEN + 1,
        },
      ],
      error: null,
    };
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
    expect(state.tags).toEqual([]);
    expect(state.calls.some((call) => call.fn === "read_public_release")).toBe(
      false,
    );
  });

  it("refuses the old Site and generation when a name moves to another Site and serves the new generation with its own tag", async () => {
    const movedBody = { ...BODY, title: "New Site About" };

    state.admitAnswer = {
      data: [
        {
          tenant_id: T1,
          release_id: R2,
          listed: true,
          site_id: S2,
          generation: 2,
        },
      ],
      error: null,
    };
    state.answer = { data: [{ body: movedBody }], error: null };

    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, 1),
    ).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
    expect(state.tags).toEqual([]);

    state.lives = [];
    state.tags = [];
    await expect(
      readPublicRelease(HOST, "/about-us", R2, S2, 2),
    ).resolves.toEqual(expect.objectContaining({ title: "New Site About" }));
    expect(state.tags).toEqual([publicSiteGenerationTag(S2, 2)]);
    expect(state.lives).toEqual([defaultConfig.cacheLife.max]);
  });

  it("describes the page by its summary when it has no search description", async () => {
    state.answer = {
      data: [{ body: { ...BODY, seoDescription: null } }],
      error: null,
    };
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toEqual(expect.objectContaining({ description: "Who we are." }));
  });

  it.each<[unknown, string]>([
    ["missionary", "missionary"],
    ["project", "project"],
    ["standard", "standard"],
    [undefined, "standard"],
  ])(
    "gives the page's family, which picks its frame: %j reads as %s",
    async (family, expected) => {
      state.answer = { data: [{ body: { ...BODY, family } }], error: null };
      await expect(
        readPublicRelease(HOST, "/about-us", R1, S1, GEN),
      ).resolves.toEqual(expect.objectContaining({ family: expected }));
    },
  );

  it("answers nothing, and keeps nothing, when admission does not answer that release", async () => {
    state.answer = { data: [], error: null };
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
  });

  it.each<[string, { data: unknown; error: unknown }]>([
    [
      "unknown kind",
      { data: [{ body: { ...BODY, family: "anything else" } }], error: null },
    ],
    [
      "undated article",
      { data: [{ body: { ...BODY, family: "article" } }], error: null },
    ],
    [
      "impossible article date",
      {
        data: [
          { body: { ...BODY, family: "article", articleDate: "2026-02-31" } },
        ],
        error: null,
      },
    ],
    ["an error", { data: null, error: { message: "down" } }],
    ["an answer that is not a list", { data: { body: BODY }, error: null }],
    ["two rows", { data: [{ body: BODY }, { body: BODY }], error: null }],
    [
      "a body with no title",
      { data: [{ body: { ...BODY, title: "" } }], error: null },
    ],
    ["a body that is not a page", { data: [{ body: "page" }], error: null }],
    [
      "blocks that are not a list",
      { data: [{ body: { ...BODY, blocks: {} } }], error: null },
    ],
  ])("throws on %s, so nothing is kept", async (_label, answer) => {
    state.answer = answer;
    await expect(
      readPublicRelease(HOST, "/about-us", R1, S1, GEN),
    ).rejects.toThrow("public_release_unavailable");
    expect(state.lives).toEqual([]);
  });

  it("throws when read_public_release does not answer within admission's bound, aborts read_public_release, and keeps nothing: a read out of time is not a not-found", async () => {
    vi.useFakeTimers();
    state.stalledRpc = "read_public_release";

    const outcome = readReleaseOutcome();

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
    await expect(
      Promise.race([outcome, Promise.resolve("waiting")]),
    ).resolves.toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await expect(
      Promise.race([outcome, Promise.resolve("waiting")]),
    ).resolves.toBe("public_release_unavailable");
    expect(state.calls.map((call) => call.fn)).toEqual([
      "admit_public_request_v2",
      "read_public_release",
    ]);
    expect(state.signals).toHaveLength(2);
    expect(entryAt(state.signals, 0).fn).toBe("admit_public_request_v2");
    expect(entryAt(state.signals, 0).signal.aborted).toBe(false);
    expect(entryAt(state.signals, 1).fn).toBe("read_public_release");
    expect(entryAt(state.signals, 1).signal.aborted).toBe(true);
    expect(state.lives).toEqual([]);
    expect(state.tags).toEqual([]);
  });

  it("throws when admit_public_request_v2 does not answer within admission's bound, aborts admission before read_public_release runs, and keeps nothing", async () => {
    vi.useFakeTimers();
    state.stalledRpc = "admit_public_request_v2";

    const outcome = readReleaseOutcome();

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
    await expect(
      Promise.race([outcome, Promise.resolve("waiting")]),
    ).resolves.toBe("waiting");
    await vi.advanceTimersByTimeAsync(1);
    await expect(
      Promise.race([outcome, Promise.resolve("waiting")]),
    ).resolves.toBe("public_release_unavailable");
    expect(state.calls.map((call) => call.fn)).toEqual([
      "admit_public_request_v2",
    ]);
    expect(state.signals).toHaveLength(1);
    expect(entryAt(state.signals, 0).fn).toBe("admit_public_request_v2");
    expect(entryAt(state.signals, 0).signal.aborted).toBe(true);
    expect(state.lives).toEqual([]);
    expect(state.tags).toEqual([]);
  });
});
