import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const R1 = "00000000-0000-4000-8000-0000000000a1";
const HOST = "site-a.localhost:3168";

const state = vi.hoisted(() => ({
  answer: { data: [] as unknown, error: null as unknown },
  stalled: false,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  signals: [] as AbortSignal[],
  lives: [] as unknown[],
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
      const answer = state.stalled
        ? new Promise<never>(() => undefined)
        : Promise.resolve(state.answer);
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
}));

const { readPublicRelease } = await import("../../src/cms/public");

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
  state.answer = { data: [{ body: BODY }], error: null };
  state.stalled = false;
  state.calls = [];
  state.signals = [];
  state.lives = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("readPublicRelease", () => {
  it("reads the body through read_public_release with the host, path and release ID, and keeps it for good", async () => {
    await expect(readPublicRelease(HOST, "/about-us", R1)).resolves.toEqual({
      family: "standard",
      title: "About our ministry",
      summary: "Who we are.",
      description: "Who we are and how we serve.",
      blocks: BODY.blocks,
      content: null,
    });
    expect(state.calls).toEqual([
      {
        fn: "read_public_release",
        args: { p_host: HOST, p_path: "/about-us", p_release_id: R1 },
      },
    ]);
    expect(state.lives).toEqual(["max"]);
  });

  it("describes the page by its summary when it has no search description", async () => {
    state.answer = {
      data: [{ body: { ...BODY, seoDescription: null } }],
      error: null,
    };
    await expect(readPublicRelease(HOST, "/about-us", R1)).resolves.toEqual(
      expect.objectContaining({ description: "Who we are." }),
    );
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
      await expect(readPublicRelease(HOST, "/about-us", R1)).resolves.toEqual(
        expect.objectContaining({ family: expected }),
      );
    },
  );

  it("answers nothing, and keeps nothing, when admission does not answer that release", async () => {
    state.answer = { data: [], error: null };
    await expect(readPublicRelease(HOST, "/about-us", R1)).resolves.toBeNull();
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
    await expect(readPublicRelease(HOST, "/about-us", R1)).rejects.toThrow(
      "public_release_unavailable",
    );
    expect(state.lives).toEqual([]);
  });

  it("throws when the read does not answer within admission's bound, aborts the call, and keeps nothing: a read out of time is not a not-found", async () => {
    vi.useFakeTimers();
    state.stalled = true;
    const outcome = readPublicRelease(HOST, "/about-us", R1).then(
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
