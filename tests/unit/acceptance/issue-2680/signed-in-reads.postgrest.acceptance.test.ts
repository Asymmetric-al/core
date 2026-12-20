import { readRowId, readText } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  anon,
  database,
  identityKeysFixture,
  required,
  service,
  url,
} from "../issue-2678/identity-keys.postgrest-fixture";
import type { Person } from "../issue-2678/identity-keys.postgrest-fixture";

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2680 WP7 4b NA-06: signed-in post reads follow AL-2671 engagement privacy and only staff read their tenant's locations since AL-2677 Wave 3",
  () => {
    const fx = identityKeysFixture();

    const seeded = {
      locationA: randomUUID(),
      draftA: randomUUID(),
      locationB: randomUUID(),
      comment: randomUUID(),
      like: randomUUID(),
      prayer: randomUUID(),
      fire: randomUUID(),
    };

    beforeAll(async () => {
      const db = fx.db;

      await db.query(
        `insert into public.locations (id, tenant_id, title, lat, lng, status) values
           ($1, $4, 'Published in A', 1, 1, 'published'),
           ($2, $4, 'Draft in A', 2, 2, 'draft'),
           ($3, $5, 'Published in B', 3, 3, 'published')`,
        [seeded.locationA, seeded.draftA, seeded.locationB, fx.TA, fx.TB],
      );
      await db.query(
        "insert into public.post_comments (id, post_id, user_id, tenant_id, content) values ($1, $2, $3, $4, 'A comment')",
        [seeded.comment, fx.ids.postW, fx.user.donor, fx.TA],
      );

      for (const [table, id] of [
        ["post_likes", seeded.like],
        ["post_prayers", seeded.prayer],
        ["post_fires", seeded.fire],
      ] as const) {
        await db.query(
          `insert into public.${table} (id, post_id, user_id, tenant_id) values ($1, $2, $3, $4)`,
          [id, fx.ids.postW, fx.user.donor, fx.TA],
        );
      }
    });

    afterAll(async () => {
      await fx.db?.query("delete from public.locations where id = any($1)", [
        [seeded.locationA, seeded.draftA, seeded.locationB],
      ]);
    });

    const visible = async (who: Person, table: string, ids: string[]) => {
      const response = await fx.as(
        who,
        `rest/v1/${table}?select=id&id=in.(${ids.join(",")})`,
      );

      expect(response.status, `${who} reading ${table}`).toBe(200);

      const rows: unknown = await fx.body(response);

      if (!Array.isArray(rows)) {
        throw new TypeError("Expected a PostgREST result array");
      }

      return rows.map(readRowId).sort();
    };

    const sorted = (...ids: string[]) => [...ids].sort();

    const commentsFor = async (who: Person) => {
      const response = await fx.as(
        who,
        "rest/v1/rpc/post_comments_for_reader",
        {
          body: { p_post_id: fx.ids.postW },
        },
      );

      expect(response.status, `${who} reading comments`).toBe(200);

      return await fx.body(response);
    };

    it.each(["donor", "missionary", "admin"] as const)(
      "the %s in tenant A reads approved posts and comments without login ids through post_comments_for_reader, only staff read the comment table and only the donor and staff see the donor's reactions to another worker's update (AL-2671)",
      async (who) => {
        await expect(
          visible(who, "posts", [
            readText(fx.ids.postW),
            readText(fx.ids.postX),
          ]),
        ).resolves.toEqual(
          sorted(readText(fx.ids.postW), readText(fx.ids.postX)),
        );

        const comments = await commentsFor(who);
        expect(comments).toEqual([
          expect.objectContaining({ id: seeded.comment, content: "A comment" }),
        ]);
        expect(comments).not.toHaveProperty("0.user_id");
        await expect(
          visible(who, "post_comments", [seeded.comment]),
        ).resolves.toEqual(who === "admin" ? [seeded.comment] : []);

        for (const [table, id] of [
          ["post_likes", seeded.like],
          ["post_prayers", seeded.prayer],
          ["post_fires", seeded.fire],
        ] as const) {
          await expect(visible(who, table, [id]), table).resolves.toEqual(
            who === "missionary" ? [] : [id],
          );
        }
      },
    );

    const allLocations = () => [
      seeded.locationA,
      seeded.draftA,
      seeded.locationB,
    ];

    it.each(["donor", "missionary"] as const)(
      "the %s of tenant A reads no locations row through the data API, though rows of both tenants stand",
      async (who) => {
        await expect(
          visible(who, "locations", allLocations()),
        ).resolves.toEqual([]);
      },
    );

    it("the admin of tenant A reads its tenant's locations, published and draft, and none of tenant B's", async () => {
      await expect(
        visible("admin", "locations", allLocations()),
      ).resolves.toEqual(sorted(seeded.locationA, seeded.draftA));
    });

    it("staff of tenant B read only tenant B's locations", async () => {
      await expect(
        visible("staffB", "locations", allLocations()),
      ).resolves.toEqual([seeded.locationB]);
    });

    it("staff of tenant B read none of tenant A's posts or their children, including through post_comments_for_reader (AL-2671)", async () => {
      await expect(commentsFor("staffB")).resolves.toEqual([]);
      await expect(
        visible("staffB", "posts", [
          readText(fx.ids.postW),
          readText(fx.ids.postX),
        ]),
      ).resolves.toEqual([]);

      for (const [table, id] of [
        ["post_comments", seeded.comment],
        ["post_likes", seeded.like],
        ["post_prayers", seeded.prayer],
        ["post_fires", seeded.fire],
      ] as const) {
        await expect(visible("staffB", table, [id]), table).resolves.toEqual(
          [],
        );
      }
    });

    it("anon still reads currency_metadata's six columns through the data API", async () => {
      const response = await fx.api(
        "rest/v1/currency_metadata?select=code,exponent,stripe_charge_exponent,stripe_payout_exponent,stripe_charge_multiple,stripe_payout_multiple&code=eq.usd",
      );

      expect(response.status).toBe(200);
      await expect(fx.body(response)).resolves.toEqual([
        expect.objectContaining({ code: "usd", exponent: 2 }),
      ]);
    });
  },
);
