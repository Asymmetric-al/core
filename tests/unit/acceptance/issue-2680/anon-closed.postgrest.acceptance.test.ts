import { readText } from "../../../fixtures/pg-results";
import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  anon,
  publishable,
  required,
  url,
} from "../issue-2678/identity-keys.postgrest-fixture";

const CLOSED = [
  "locations",
  "post_comments",
  "post_fires",
  "post_likes",
  "post_prayers",
  "posts",
] as const;

describe.skipIf(!required && !(url && anon))(
  "AL-2680 WP7 4b NA-06: anon reads none of the six content tables through the data API",
  () => {
    const keys = [
      ["the publishable key", publishable],
      ["the legacy anon key", anon],
    ] as const;

    it("the stack reports a publishable key", () => {
      expect(publishable).toMatch(/^sb_publishable_/);
    });

    describe.each(keys)("with %s", (_name, key) => {
      const client = () =>
        createClient<Database>(readText(url), readText(key), {
          auth: { persistSession: false, autoRefreshToken: false },
        });

      it.each(CLOSED)(
        "a read of %s is refused with 42501, not answered empty",
        async (table) => {
          const { data, error, status } = await client()
            .from(table)
            .select("id")
            .limit(1);

          expect(data).toBeNull();
          expect(error?.code, error?.message).toBe("42501");
          expect(status).toBe(401);
        },
      );

      it.each(CLOSED)("a write to %s is refused with 42501", async (table) => {
        const { error, status } = await client()
          .from(table)
          .insert({ id: crypto.randomUUID() });

        expect(error?.code, error?.message).toBe("42501");
        expect(status).toBe(401);
      });
    });
  },
);
