import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const T1 = "00000000-0000-4000-8000-000000000001";
const R1 = "00000000-0000-4000-8000-0000000000a1";
const R2 = "00000000-0000-4000-8000-0000000000a2";
const S1 = "00000000-0000-4000-8000-0000000000b1";
const S2 = "00000000-0000-4000-8000-0000000000b2";
const GEN = 1;
const HOST = "site-a.localhost:3168";

const state = vi.hoisted(() => ({
  admitAnswer: { data: [] as unknown, error: null as unknown },
  answer: { data: [] as unknown, error: null as unknown },
  stalled: false,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  signals: [] as AbortSignal[],
  lives: [] as unknown[],
  tags: [] as string[],
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: Record<string, unknown>) => {
      state.calls.push({ fn, args });
      const resolved =
        fn === "admit_public_request" ? state.admitAnswer : state.answer;
      const answer = state.stalled
        ? new Promise<never>(() => undefined)
        : Promise.resolve(resolved);
      return Object.assign(answer, {
        abortSignal: (signal: AbortSignal) => {
          state.signals.push(signal);
          return answer;
        },
      });
    },
  }),
}));

vi.mock("next/cache", () => ({
  cacheLife: (profile: unknown) => {
    state.lives.push(profile);
  },
  cacheTag: (...tags: string[]) => {
    state.tags.push(...tags);
  },
}));

const publicCms = await import("../../src/cms/public");
const { readPublicRelease, isValidPublicCacheTag } = publicCms;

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
  state.stalled = false;
  state.calls = [];
  state.signals = [];
  state.lives = [];
  state.tags = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("readPublicRelease", () => {
  it("reads the body through read_public_release with the host, path, release ID, site ID and generation, tags it, and keeps it for good", async () => {
    const read = readPublicRelease as (
      host: string,
      path: string,
      releaseId: string,
      siteId: string,
      generation: number,
    ) => Promise<unknown>;
    await expect(read(HOST, "/about-us", R1, S1, GEN)).resolves.toEqual({
      family: "standard",
      title: "About our ministry",
      summary: "Who we are.",
      description: "Who we are and how we serve.",
      blocks: BODY.blocks,
      content: null,
    });
    expect(state.calls).toEqual([
      {
        fn: "admit_public_request",
        args: { p_host: HOST, p_path: "/about-us" },
      },
      {
        fn: "read_public_release",
        args: { p_host: HOST, p_path: "/about-us", p_release_id: R1 },
      },
    ]);
    const tagBuilder = (
      publicCms as {
        publicSiteGenerationTag?: (
          siteId: string,
          generation: number,
        ) => string;
      }
    ).publicSiteGenerationTag;
    expect(typeof tagBuilder).toBe("function");
    const expectedTag = tagBuilder!(S1, GEN);
    expect(isValidPublicCacheTag(expectedTag)).toBe(true);
    expect(state.tags).toEqual([expectedTag]);
    expect(state.lives).toEqual(["max"]);
  });

  it("refuses a row of another Site or another generation and keeps nothing", async () => {
    const read = readPublicRelease as (
      host: string,
      path: string,
      releaseId: string,
      siteId: string,
      generation: number,
    ) => Promise<unknown>;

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
    await expect(read(HOST, "/about-us", R1, S1, GEN)).resolves.toBeNull();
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
    await expect(read(HOST, "/about-us", R1, S1, GEN)).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
    expect(state.tags).toEqual([]);
    expect(state.calls.some((call) => call.fn === "read_public_release")).toBe(
      false,
    );
  });

  it("refuses the old Site and generation when a name moves to another Site and serves the new generation with its own tag", async () => {
    const read = readPublicRelease as (
      host: string,
      path: string,
      releaseId: string,
      siteId: string,
      generation: number,
    ) => Promise<unknown>;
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

    await expect(read(HOST, "/about-us", R1, S1, 1)).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
    expect(state.tags).toEqual([]);

    state.lives = [];
    state.tags = [];
    await expect(read(HOST, "/about-us", R2, S2, 2)).resolves.toEqual(
      expect.objectContaining({ title: "New Site About" }),
    );
    const tagBuilder = (
      publicCms as {
        publicSiteGenerationTag?: (
          siteId: string,
          generation: number,
        ) => string;
      }
    ).publicSiteGenerationTag;
    expect(state.tags).toEqual([tagBuilder!(S2, 2)]);
    expect(state.lives).toEqual(["max"]);
  });

  it("describes the page by its summary when it has no search description", async () => {
    state.answer = {
      data: [{ body: { ...BODY, seoDescription: null } }],
      error: null,
    };
    await expect(
      (
        readPublicRelease as (
          host: string,
          path: string,
          releaseId: string,
          siteId: string,
          generation: number,
        ) => Promise<unknown>
      )(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toEqual(expect.objectContaining({ description: "Who we are." }));
  });

  it.each<[unknown, string]>([
    ["missionary", "missionary"],
    ["project", "project"],
    ["standard", "standard"],
    [undefined, "standard"],
    ["anything else", "standard"],
  ])(
    "gives the page's family, which picks its frame: %j reads as %s",
    async (family, expected) => {
      state.answer = { data: [{ body: { ...BODY, family } }], error: null };
      await expect(
        (
          readPublicRelease as (
            host: string,
            path: string,
            releaseId: string,
            siteId: string,
            generation: number,
          ) => Promise<unknown>
        )(HOST, "/about-us", R1, S1, GEN),
      ).resolves.toEqual(expect.objectContaining({ family: expected }));
    },
  );

  it("answers nothing, and keeps nothing, when admission does not answer that release", async () => {
    state.answer = { data: [], error: null };
    await expect(
      (
        readPublicRelease as (
          host: string,
          path: string,
          releaseId: string,
          siteId: string,
          generation: number,
        ) => Promise<unknown>
      )(HOST, "/about-us", R1, S1, GEN),
    ).resolves.toBeNull();
    expect(state.lives).toEqual([{ stale: 0, revalidate: 0, expire: 0 }]);
  });

  it.each<[string, { data: unknown; error: unknown }]>([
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
      (
        readPublicRelease as (
          host: string,
          path: string,
          releaseId: string,
          siteId: string,
          generation: number,
        ) => Promise<unknown>
      )(HOST, "/about-us", R1, S1, GEN),
    ).rejects.toThrow("public_release_unavailable");
    expect(state.lives).toEqual([]);
  });

  it("throws when the read does not answer within admission's bound, aborts the call, and keeps nothing: a read out of time is not a not-found", async () => {
    vi.useFakeTimers();
    state.stalled = true;
    const outcome = (
      readPublicRelease as (
        host: string,
        path: string,
        releaseId: string,
        siteId: string,
        generation: number,
      ) => Promise<unknown>
    )(HOST, "/about-us", R1, S1, GEN).then(
      () => "answered",
      (error: Error) => error.message,
    );
    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS - 1);
    expect(await Promise.race([outcome, Promise.resolve("waiting")])).toBe(
      "waiting",
    );
    await vi.advanceTimersByTimeAsync(1);
    expect(await Promise.race([outcome, Promise.resolve("waiting")])).toBe(
      "public_release_unavailable",
    );
    expect(state.signals).toHaveLength(1);
    expect(state.signals[0]!.aborted).toBe(true);
    expect(state.lives).toEqual([]);
  });
});
