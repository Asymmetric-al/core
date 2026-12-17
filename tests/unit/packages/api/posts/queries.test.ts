import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { getPostReactionStatus } from "../../../../../packages/api/src/posts/queries";

type ReactionResult = {
  data: { post_id: string }[] | null;
  error: { message: string } | null;
};

function createReactionClient(results: Record<string, ReactionResult>) {
  const requests: URL[] = [];

  const supabase = createClient<Database>("https://example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);

        requests.push(url);

        const table = url.pathname.split("/").at(-1);
        const result = table === undefined ? undefined : results[table];

        if (result === undefined) {
          throw new Error(`Unexpected table: ${url.pathname}`);
        }

        return Response.json(result.error ?? result.data, {
          status: result.error ? 400 : 200,
        });
      },
    },
  });

  return { supabase, requests };
}

function expectReactionQueries(requests: URL[], postIds: string[]) {
  expect(requests).toHaveLength(3);
  expect(requests.map((request) => request.pathname)).toEqual(
    expect.arrayContaining([
      "/rest/v1/post_fires",
      "/rest/v1/post_likes",
      "/rest/v1/post_prayers",
    ]),
  );

  for (const { searchParams } of requests) {
    expect(searchParams.getAll("select")).toEqual(["post_id"]);
    expect(searchParams.getAll("post_id")).toEqual([
      `in.(${postIds.join(",")})`,
    ]);
    expect(searchParams.getAll("user_id")).toEqual(["eq.user-1"]);
  }
}

describe("api/posts/queries", () => {
  it("returns reaction sets for a user (happy path)", async () => {
    const { supabase, requests } = createReactionClient({
      post_likes: {
        data: [{ post_id: "post-1" }],
        error: null,
      },
      post_prayers: {
        data: [{ post_id: "post-2" }],
        error: null,
      },
      post_fires: {
        data: [{ post_id: "post-3" }],
        error: null,
      },
    });

    const result = await getPostReactionStatus(
      supabase,
      ["post-1", "post-2", "post-3"],
      "user-1",
    );

    expect(result.likedSet.has("post-1")).toBe(true);
    expect(result.prayedSet.has("post-2")).toBe(true);
    expect(result.firedSet.has("post-3")).toBe(true);
    expectReactionQueries(requests, ["post-1", "post-2", "post-3"]);
  });

  it("returns empty sets when queries return no rows", async () => {
    const { supabase, requests } = createReactionClient({
      post_likes: { data: null, error: null },
      post_prayers: { data: null, error: null },
      post_fires: { data: null, error: null },
    });

    const result = await getPostReactionStatus(supabase, ["post-1"], "user-1");

    expect(result.likedSet.size).toBe(0);
    expect(result.prayedSet.size).toBe(0);
    expect(result.firedSet.size).toBe(0);
    expectReactionQueries(requests, ["post-1"]);
  });

  it("returns partial sets when one query errors", async () => {
    const { supabase, requests } = createReactionClient({
      post_likes: {
        data: null,
        error: { message: "likes query failed" },
      },
      post_prayers: {
        data: [{ post_id: "post-2" }],
        error: null,
      },
      post_fires: {
        data: [{ post_id: "post-3" }],
        error: null,
      },
    });

    const result = await getPostReactionStatus(
      supabase,
      ["post-2", "post-3"],
      "user-1",
    );

    expect(result.likedSet.size).toBe(0);
    expect(result.prayedSet.has("post-2")).toBe(true);
    expect(result.firedSet.has("post-3")).toBe(true);
    expectReactionQueries(requests, ["post-2", "post-3"]);
  });
});
