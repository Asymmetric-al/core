import { createClient } from "@supabase/supabase-js";
import type { Database } from "../../packages/database/types/supabase.generated";
import { describe, expect, it, vi } from "vitest";

import {
  fetchUserPostInteractions,
  fetchUserPostInteractionSets,
  toUserPostInteractionSets,
} from "../../packages/database/supabase/post-interactions";
import type { UserPostInteractionRow } from "../../packages/database/supabase/post-interactions";

function interactionClient(reply?: UserPostInteractionRow[] | Error) {
  const client = createClient<Database>(
    "https://example.supabase.co",
    "fixture",
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (input, init) => {
          const request = new Request(input, init);

          if (
            request.method !== "POST" ||
            new URL(request.url).pathname !==
              "/rest/v1/rpc/get_user_post_interactions" ||
            !reply
          ) {
            throw new Error("Unexpected post interaction request");
          }

          if (reply instanceof Error) {
            return Response.json({ message: reply.message }, { status: 400 });
          }

          return Response.json(reply);
        },
      },
    },
  );

  return { supabaseAdmin: client, rpc: vi.spyOn(client, "rpc") };
}

describe("post interaction helpers", () => {
  it("normalizes post IDs before calling the RPC", async () => {
    const rows: UserPostInteractionRow[] = [
      {
        post_id: "post-1",
        user_liked: true,
        user_prayed: false,
        user_fired: true,
      },
    ];

    const { supabaseAdmin, rpc } = interactionClient(rows);

    const result = await fetchUserPostInteractions(supabaseAdmin, "user-1", [
      " post-1 ",
      "post-1",
      "",
      "post-2",
    ]);

    expect(rpc).toHaveBeenCalledWith("get_user_post_interactions", {
      p_user_id: "user-1",
      p_post_ids: ["post-1", "post-2"],
    });
    expect(result).toEqual(rows);
  });

  it("returns early when user or post IDs are missing", async () => {
    const { supabaseAdmin, rpc } = interactionClient();

    await expect(
      fetchUserPostInteractions(supabaseAdmin, "", ["post-1"]),
    ).resolves.toEqual([]);
    await expect(
      fetchUserPostInteractions(supabaseAdmin, "user-1", []),
    ).resolves.toEqual([]);

    expect(rpc).not.toHaveBeenCalled();
  });

  it("throws when the RPC returns an error", async () => {
    const rpcError = new Error("rpc failed");
    const { supabaseAdmin } = interactionClient(rpcError);

    await expect(
      fetchUserPostInteractions(supabaseAdmin, "user-1", ["post-1"]),
    ).rejects.toThrow("rpc failed");
  });

  it("maps rows to membership sets", async () => {
    const rows: UserPostInteractionRow[] = [
      {
        post_id: "post-1",
        user_liked: true,
        user_prayed: false,
        user_fired: true,
      },
      {
        post_id: "post-2",
        user_liked: false,
        user_prayed: true,
        user_fired: false,
      },
    ];

    const { supabaseAdmin } = interactionClient(rows);

    const setsFromRows = toUserPostInteractionSets(rows);

    const setsFromFetch = await fetchUserPostInteractionSets(
      supabaseAdmin,
      "user-1",
      ["post-1", "post-2"],
    );

    expect(setsFromRows.likedPostIds.has("post-1")).toBe(true);
    expect(setsFromRows.prayedPostIds.has("post-2")).toBe(true);
    expect(setsFromRows.firedPostIds.has("post-1")).toBe(true);

    expect([...setsFromFetch.likedPostIds]).toEqual(["post-1"]);
    expect([...setsFromFetch.prayedPostIds]).toEqual(["post-2"]);
    expect([...setsFromFetch.firedPostIds]).toEqual(["post-1"]);
  });
});
