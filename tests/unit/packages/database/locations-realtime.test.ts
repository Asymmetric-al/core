import { describe, expect, it } from "vitest";

import { supabaseTableCollectionRegistry } from "../../../../packages/database/collections";

// AL-2675 (WP2b, second release; activation review, defect 12, and council
// R14): the migration takes these six tables, and locations, which has no
// collection since AL-2680, out of the supabase_realtime publication; the
// installed adapter keeps an errored catch-all channel that Realtime rejoins,
// so a collection of theirs that subscribed would loop on reconnecting.
const OUT_OF_THE_PUBLICATION = [
  "funds",
  "posts",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
] as const;

describe("collections of the tables out of the Realtime publication", () => {
  it.each(OUT_OF_THE_PUBLICATION)(
    "does not realtime-sync %s, which the second release of WP2b takes out of the publication",
    (table) => {
      // Every collection registered for the table, not the first alone
      // (review of pull request 2737, thread 4641188166).
      const collections = supabaseTableCollectionRegistry.filter(
        (entry) => "tableName" in entry && entry.tableName === table,
      );

      expect(collections.length, `${table} has a collection`).toBeGreaterThan(
        0,
      );
      for (const collection of collections)
        expect(collection.realtime, table).toBe("disabled");
    },
  );
});
