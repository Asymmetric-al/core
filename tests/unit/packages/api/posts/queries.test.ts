import { createClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { getPostReactionStatus } from "../../../../../packages/api/src/posts/queries";

type ReactionResult = {
  data: Array<{ post_id: string }> | null;
  error: { message: string } | null;
};

function createReactionClient(results: Record<string, ReactionResult>) {
  const supabase = createClient("https://example.test", "unit-test", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : input);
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
  const from = supabase.from.bind(supabase);
  const likesTable = from("post_likes");
  const query = likesTable.select("post_id");
  const projection: { select: (columns: "post_id") => typeof query } =
    likesTable;
  const likes = {
    select: vi.spyOn(projection, "select").mockReturnValue(query),
    inFn: vi.spyOn(query, "in"),
    eq: vi.spyOn(query, "eq"),
  };

  vi.spyOn(supabase, "from").mockImplementation((name) => {
    if (!Object.hasOwn(results, name)) {
      throw new Error(`Unexpected table: ${name}`);
    }

    return name === "post_likes" ? likesTable : from(name);
  });

  return { supabase, likes };
}

describe("api/posts/queries", () => {
  it("returns reaction sets for a user (happy path)", async () => {
    const { supabase, likes } = createReactionClient({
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
    expect(likes.select).toHaveBeenCalledWith("post_id");
    expect(likes.inFn).toHaveBeenCalledWith("post_id", [
      "post-1",
      "post-2",
      "post-3",
    ]);
    expect(likes.eq).toHaveBeenCalledWith("user_id", "user-1");
  });

  it("returns empty sets when queries return no rows", async () => {
    const { supabase } = createReactionClient({
      post_likes: { data: null, error: null },
      post_prayers: { data: null, error: null },
      post_fires: { data: null, error: null },
    });

    const result = await getPostReactionStatus(supabase, ["post-1"], "user-1");

    expect(result.likedSet.size).toBe(0);
    expect(result.prayedSet.size).toBe(0);
    expect(result.firedSet.size).toBe(0);
  });

  it("returns partial sets when one query errors", async () => {
    const { supabase } = createReactionClient({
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
  });
});
