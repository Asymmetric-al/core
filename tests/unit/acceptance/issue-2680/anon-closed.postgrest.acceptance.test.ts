import { spawnSync } from "node:child_process";

import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import {
  anon,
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

function stackPublishableKey() {
  const status = spawnSync(
    process.execPath,
    ["scripts/supabase-cli.mjs", "status", "-o", "env"],
    { encoding: "utf8" },
  );
  if (status.status !== 0) return undefined;
  return /^PUBLISHABLE_KEY="?([^"\r\n]+?)"?$/m.exec(status.stdout)?.[1];
}

describe.skipIf(!required && !(url && anon))(
  "AL-2680 WP7 4b NA-06: anon reads none of the six content tables through the data API",
  () => {
    const publishable = url && anon ? stackPublishableKey() : undefined;
    const keys = [
      ["the publishable key", publishable],
      ["the legacy anon key", anon],
    ] as const;

    it("the stack reports a publishable key", () => {
      expect(publishable).toMatch(/^sb_publishable_/);
    });

    for (const [name, key] of keys)
      describe(`with ${name}`, () => {
        const client = () =>
          createClient(url!, key!, {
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

        it.each(CLOSED)(
          "a write to %s is refused with 42501",
          async (table) => {
            const { error, status } = await client()
              .from(table)
              .insert({ id: crypto.randomUUID() });
            expect(error?.code, error?.message).toBe("42501");
            expect(status).toBe(401);
          },
        );
      });
  },
);
