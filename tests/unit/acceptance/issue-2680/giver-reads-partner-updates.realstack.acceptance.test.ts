import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  backendPid,
  caller,
  checkSql,
  fixtureIds,
  fixtureSql,
  keepAs,
  waitsOn,
} from "../issue-2678/harness";
import { migrationBody } from "../issue-2674/harness";
import {
  readBoolean,
  readColumn,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NAMED = `'{"defaultAnonymousToRecipient": false}'::jsonb`;

const UP =
  "supabase/migrations/20270357366576_al3534_givers_read_partner_updates.sql";

const DOWN =
  "supabase/migrations/rollback_20270357366576_al3534_givers_read_partner_updates.sql";

const REACTIONS = ["post_likes", "post_prayers", "post_fires"];

const POSTS = {
  partners: {
    tenant: "TA",
    worker: "mA",
    visibility: "partners_only",
    withheld: false,
  },
  partnersOfOther: {
    tenant: "TA",
    worker: "m2",
    visibility: "partners_only",
    withheld: false,
  },
  partnersWithheld: {
    tenant: "TA",
    worker: "mA",
    visibility: "partners_only",
    withheld: true,
  },
  partnersInB: {
    tenant: "TB",
    worker: "mB",
    visibility: "partners_only",
    withheld: false,
  },
  everyone: {
    tenant: "TA",
    worker: "mA",
    visibility: "public",
    withheld: false,
  },
} as const;

type PostKey = keyof typeof POSTS;

const POST_KEYS = [
  "partners",
  "partnersOfOther",
  "partnersWithheld",
  "partnersInB",
  "everyone",
] as const satisfies readonly PostKey[];

const PLACES = ["feed", "comments", "photo", "author", "reaction"] as const;

const everywhere = (...keys: PostKey[]) =>
  Object.fromEntries(PLACES.map((place) => [place, keys]));

describe.skipIf(!ADMIN_URL)(
  "AL-3534 a person who gave to a missionary reads that missionary's partners-only updates (ADR-0242 decision 2, path 1)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id = {
      ...fixtureIds(),
      finance: randomUUID(),
      financeSeat: randomUUID(),
      administrator: randomUUID(),
      administratorSeat: randomUUID(),
      walkIn: randomUUID(),
    };

    const queryAs = asRole(db, id);
    const act = keepAs(db, id);

    const post = {
      partners: randomUUID(),
      partnersOfOther: randomUUID(),
      partnersWithheld: randomUUID(),
      partnersInB: randomUUID(),
      everyone: randomUUID(),
    } satisfies Record<PostKey, string>;

    const photo = {
      partners: randomUUID(),
      partnersOfOther: randomUUID(),
      partnersWithheld: randomUUID(),
      partnersInB: randomUUID(),
      everyone: randomUUID(),
    } satisfies Record<PostKey, string>;

    const ownFund = randomUUID();

    const who = {
      giver: caller(id, "UDA", "mDA", "TA"),
      giverInB: caller(id, "UDA", "mDAB", "TB"),
      giverForged: caller(id, "UDA", "mDAB", "TA"),
      other: caller(id, "UDC", "mDC", "TA"),
      second: caller(id, "UD2", "mD2", "TA"),
      worker: caller(id, "UM", "mM", "TA"),
      worker2: caller(id, "UM2", "mM2", "TA"),
      staff: caller(id, "US", "mS", "TA"),
      staffInB: caller(id, "UBS", "mBS", "TB"),
      staffForged: caller(id, "UBS", "mBS", "TA"),
      finance: {
        sub: "finance",
        headers: {
          "x-asym-tenant": id.TA,
          "x-asym-assignment": id.financeSeat,
        },
      },
      administrator: {
        sub: "administrator",
        headers: {
          "x-asym-tenant": id.TA,
          "x-asym-assignment": id.administratorSeat,
        },
      },
      noScope: { sub: "UDA" },
      nobody: {},
    };

    type Person = (typeof who)[keyof typeof who];

    async function readsIn(person: Person, place: string, key: PostKey) {
      const target = `'${post[key]}'::uuid`;

      const sql = {
        feed: `select exists(select 1 from public.posts where id = ${target}) as v`,
        comments: `select exists(select 1 from public.post_comments_for_reader(${target})) as v`,
        photo: `select exists(select 1 from authz.media_asset_candidates('${photo[key]}') where post_id = ${target}) as v`,
        author: `select exists(select 1 from public.feed_post_authors(array[${target}])) as v`,
        reaction: `select (public.react_to_ministry_update('${id[POSTS[key].tenant]}', ${target}, 'pray') ->> 'applied')::boolean as v`,
      }[place];

      const answer = await queryAs("authenticated", person, sql ?? "");

      return (
        answer.code === null && readBoolean(readColumn(answer.rows[0], "v"))
      );
    }

    async function reads(person: Person) {
      const seen: Record<string, PostKey[]> = {};

      for (const place of PLACES) {
        const keys: PostKey[] = [];

        for (const key of POST_KEYS) {
          if (await readsIn(person, place, key)) {
            keys.push(key);
          }
        }

        seen[place] = keys;
      }

      return seen;
    }

    type Gift = {
      donor: "dA" | "dC" | "d2" | "dAB" | "walkIn";
      worker?: "mA" | "m2" | "mB";
      fund?: string;
      cents: number;
      anonymous?: boolean;
    };

    async function postGift({ donor, worker, fund, cents, anonymous }: Gift) {
      const gift = randomUUID();
      const line = randomUUID();
      const tenant = donor === "dAB" ? id.TB : id.TA;
      await db.query(
        `insert into public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
           amount, currency, gift_date, is_anonymous, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
         values ($1, $2, $1::uuid::text, 'manual', $3, $2, $4, 'usd', '2026-03-04', $5, 'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human')`,
        [gift, tenant, id[donor], cents, anonymous ?? false],
      );
      await db.query(
        `insert into public.posted_gift_lines (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, missionary_id, fund_id, amount)
         values ($1, $2, $3, $2, 'usd', 1, $4, $5, $6)`,
        [line, tenant, gift, worker ? id[worker] : null, fund ?? null, cents],
      );

      return { gift, line, tenant };
    }

    async function returned(
      { gift, line, tenant }: { gift: string; line: string; tenant: string },
      cents: number,
      kind = "refund_reversal",
    ) {
      await db.query(
        `insert into public.posted_gift_entries (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
         values ($1, $2, $3, $1, 'usd', $5, $4, gen_random_uuid()::text)`,
        [tenant, gift, line, -cents, kind],
      );
    }

    async function olderGift(
      donor: "dA" | "dC",
      worker: "mA" | "m2",
      status: string,
      refunded = 0,
    ) {
      const gift = randomUUID();
      await db.query(
        `insert into public.donations (id, tenant_id, donor_id, missionary_id, amount, refund_amount, status)
         values ($1, $2, $3, $4, 5000, $5, $6)`,
        [gift, id.TA, id[donor], id[worker], refunded, status],
      );

      return gift;
    }

    async function follow(
      donor: "dA" | "dC" | "d2",
      worker: "mA" | "m2",
      status: string,
    ) {
      await db.query(
        `insert into public.follows (tenant_id, donor_id, ministry_assignment_id, status, approved_at)
         values ($1, $2, $3, $4, case when $4 = 'approved' then now() end)`,
        [id.TA, id[donor], id[worker], status],
      );
    }

    async function setAccess(
      person: Person,
      removed: boolean,
      donor = id.dA,
      tenant = id.TA,
    ) {
      const answer = await act(
        "authenticated",
        person,
        `select public.set_partner_update_access('${tenant}', '${donor}', ${removed}) as v`,
      );

      return answer.code ?? readColumn(answer.rows[0], "v");
    }

    async function staffSets(
      person: Person,
      removed: boolean | null,
      donor: string,
      worker = id.mA,
      tenant = id.TA,
    ) {
      const answer = await act(
        "authenticated",
        person,
        `select public.staff_set_update_reader('${tenant}', '${worker}', '${donor}', ${removed}) as v`,
      );

      return answer.code ?? readColumn(answer.rows[0], "v");
    }

    async function staffSees(
      person: Person,
      { worker = id.mA, rest = "" }: { worker?: string; rest?: string } = {},
    ) {
      const answer = await queryAs(
        "authenticated",
        person,
        `select name, state, has_sign_in from public.staff_update_readers('${worker}'${rest})`,
      );

      return (
        answer.code ??
        answer.rows.map((row) =>
          [
            readText(readColumn(row, "name")),
            readText(readColumn(row, "state")),
            ...(readBoolean(readColumn(row, "has_sign_in"))
              ? []
              : ["no sign-in"]),
          ].join(", "),
        )
      );
    }

    async function removedReaders(person: Person, donors: string[]) {
      const answer = await queryAs(
        "authenticated",
        person,
        `select donor_id from public.missionary_removed_update_readers(array[${donors.map((one) => `'${one}'`).join(", ")}]::uuid[])`,
      );

      return (
        answer.code ??
        answer.rows.map((row) => readText(readColumn(row, "donor_id")))
      );
    }

    async function followRows(donor = id.dA) {
      const { rows } = await db.query<{ status: string; before: string }>(
        `select status, status_before_removal as before from public.follows
          where donor_id = $1 and ministry_assignment_id = $2`,
        [donor, id.mA],
      );

      return rows;
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        `delete from public.follows where tenant_id = any($1::uuid[])`,
        [[id.TA, id.TB]],
      );
      await db.query(
        `delete from public.donations where tenant_id = any($1::uuid[])`,
        [[id.TA, id.TB]],
      );
      await db.query(
        `update public.donors set ministry_assignment_id = $2, giving_preferences = ${NAMED} where id = $1`,
        [id.dA, id.mA],
      );
      await db.query(
        `insert into auth.users (id, email, email_confirmed_at)
           select one, 'acc3534-' || one || '@example.test', now() from unnest(array['${id.finance}', '${id.administrator}']::uuid[]) as one;
         delete from authz.memberships where user_id in ('${id.finance}', '${id.administrator}');
         insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values
           ('${id.financeSeat}', '${id.finance}', '${id.TA}', 'staff', 'finance', false, true),
           ('${id.administratorSeat}', '${id.administrator}', '${id.TA}', 'staff', 'mobilizer', true, true);
         insert into public.parties (id, tenant_id, display_name) values ('${id.walkIn}', '${id.TA}', 'Zoë Walk-in');
         insert into public.donors (id, tenant_id, party_id, name) values ('${id.walkIn}', '${id.TA}', '${id.walkIn}', 'Zoë Walk-in');`,
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, currency, missionary_id, public_visibility)
         values ($1, $2, $2, 'Support of missionary A', 'usd', $3, 'direct_link_only')`,
        [ownFund, id.TA, id.mA],
      );
      await db.query("set local session_replication_role = replica");

      for (const key of POST_KEYS) {
        const { tenant, worker, visibility, withheld } = POSTS[key];
        const author = worker === "m2" ? id.UM2 : id.UM;
        await db.query(
          `insert into public.posts (id, tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility, review_state, worker_withheld, content_version)
           values ($1, $2, $3, $4, $5, 'Update body', 'published', $6, 'approved', $7, 1)`,
          [
            post[key],
            id[tenant],
            id[worker],
            author,
            key,
            visibility,
            withheld,
          ],
        );
        await db.query(
          `insert into public.media_assets (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height, created_by)
           values ($1::uuid, $2, 'ready', 1000, 'image/png', 'image/png', encode(sha256(convert_to($1::text, 'UTF8')), 'hex'), 'cms/' || $1::text, 1000, 10, 10, $3)`,
          [photo[key], id[tenant], author],
        );
        await db.query(
          `insert into public.media_uses (tenant_id, asset_id, post_id, content_version, created_by) values ($1, $2, $3, 1, $4)`,
          [id[tenant], photo[key], post[key], author],
        );
        await db.query(
          `insert into public.post_comments (post_id, user_id, content, tenant_id) values ($1, $2, 'Praying', $3)`,
          [post[key], author, id[tenant]],
        );
      }

      await db.query("set local session_replication_role = origin");
      await db.query("savepoint each_case");
    });

    beforeEach(async () => {
      await db.query("rollback to savepoint each_case");
    });

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    describe("who is admitted", () => {
      it("nobody reads a partners-only update without a gift or an approved follow", async () => {
        for (const person of [who.giver, who.other, who.second]) {
          await expect(reads(person)).resolves.toEqual(everywhere("everyone"));
        }
      });

      it("a confirmed gift admits the giver to that missionary's updates, with their comments, photos, author and reactions, and to nobody else's", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });

        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
        await expect(reads(who.other)).resolves.toEqual(everywhere("everyone"));
      });

      it("a gift to a fund of the missionary counts as a gift to them", async () => {
        await postGift({ donor: "dA", fund: ownFund, cents: 2500 });

        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
      });

      it("an anonymous gift admits its giver too", async () => {
        await postGift({
          donor: "dC",
          worker: "mA",
          cents: 700,
          anonymous: true,
        });

        await expect(reads(who.other)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
      });

      it("a reaction on a partners-only update names nobody: it counts, and only the person who reacted reads its row", async () => {
        await follow("dA", "mA", "approved");
        await postGift({
          donor: "dC",
          worker: "mA",
          cents: 700,
          anonymous: true,
        });

        for (const person of [who.giver, who.other]) {
          for (const kind of ["like", "pray", "fire"]) {
            for (const key of ["partners", "everyone"] as const) {
              const reaction = await act(
                "authenticated",
                person,
                `select public.react_to_ministry_update('${id.TA}', '${post[key]}', '${kind}')`,
              );

              expect(reaction.code, `${kind} ${key}`).toBeNull();
            }
          }
        }

        const reactions = async (person: Person, key: PostKey) => {
          const answer = await queryAs(
            "authenticated",
            person,
            ["post_likes", "post_prayers", "post_fires"]
              .map(
                (table) =>
                  `select user_id from public.${table} where post_id = '${post[key]}'`,
              )
              .join(" union all "),
          );

          return answer.rows
            .map((row) => readText(readColumn(row, "user_id")))
            .sort();
        };

        const own = (user: string) => [user, user, user];
        const both = [...own(id.UDA), ...own(id.UDC)].sort();

        for (const person of [
          who.worker,
          who.staff,
          who.finance,
          who.administrator,
        ]) {
          await expect(reactions(person, "partners")).resolves.toEqual([]);
          await expect(reactions(person, "everyone")).resolves.toEqual(both);
        }

        await expect(reactions(who.giver, "partners")).resolves.toEqual(
          own(id.UDA),
        );
        await expect(reactions(who.other, "partners")).resolves.toEqual(
          own(id.UDC),
        );

        const counts = await queryAs(
          "authenticated",
          who.worker,
          `select like_count, prayer_count, fires_count from public.posts where id = '${post.partners}'`,
        );

        expect(counts.rows).toEqual([
          { like_count: 2, prayer_count: 2, fires_count: 2 },
        ]);
      });

      it("a gift that was given back in full admits nobody, and one given back in part still does", async () => {
        const gift = await postGift({
          donor: "dA",
          worker: "mA",
          cents: 10_000,
        });

        await returned(gift, 6000);
        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );

        await returned(gift, 4000);
        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
      });

      it.each(["dispute_reversal", "void"])(
        "a gift stops counting once a %s takes all of it",
        async (kind) => {
          const gift = await postGift({
            donor: "dA",
            worker: "mA",
            cents: 10_000,
          });

          await expect(reads(who.giver)).resolves.toEqual(
            everywhere("partners", "everyone"),
          );

          await returned(gift, 10_000, kind);
          await expect(reads(who.giver)).resolves.toEqual(
            everywhere("everyone"),
          );
        },
      );

      it("an older-format gift counts once it is completed and while some of it is kept", async () => {
        for (const status of ["pending", "processing", "failed"]) {
          await olderGift("dA", "mA", status);
        }

        await olderGift("dA", "mA", "completed", 5000);
        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));

        await olderGift("dA", "mA", "completed", 4999);
        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
      });

      it("an older-format gift that staff moved to another missionary admits to that one's updates instead", async () => {
        const gift = await olderGift("dA", "mA", "completed");
        await db.query(
          `insert into public.contribution_adjustments (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
           values ($1, $2, 'designation', 'applied', jsonb_build_object('missionaryId', $3::text), 'Moved', 'contribution_hub')`,
          [id.TA, gift, id.m2],
        );

        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partnersOfOther", "everyone"),
        );
      });

      it("a monthly promise without a gift does not count", async () => {
        const { rows } = await db.query(
          "select 1 from public.donor_pledges where donor_id = $1 and missionary_id = $2",
          [id.dA, id.mA],
        );

        expect(rows).toHaveLength(1);
        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
      });

      it("an approved follow still admits without a gift, and a pending one does not", async () => {
        await follow("dA", "mA", "approved");
        await follow("dC", "mA", "pending");

        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
        await expect(reads(who.other)).resolves.toEqual(everywhere("everyone"));
      });

      it("belongs to the person: a second sign-in linked to the same person reads as well", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UDC],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
          [id.TA, id.UDC, id.pDA],
        );

        await expect(reads(who.other)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
      });

      it("stays inside one organization, and follows the organization the request names", async () => {
        await postGift({ donor: "dAB", worker: "mB", cents: 10_000 });

        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
        await expect(reads(who.giverInB)).resolves.toEqual(
          everywhere("partnersInB"),
        );

        for (const person of [who.giverForged, who.noScope, who.nobody]) {
          await expect(reads(person)).resolves.toEqual(everywhere());
        }
      });

      it("an older partners-only update that names no missionary opens to nobody, whoever they gave to or follow", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });
        await follow("dC", "mA", "approved");
        await db.query("set local session_replication_role = replica");
        await db.query(
          "update public.posts set ministry_assignment_id = null where id = $1",
          [post.partners],
        );
        await db.query("set local session_replication_role = origin");

        for (const person of [who.giver, who.other]) {
          await expect(reads(person)).resolves.toEqual(everywhere("everyone"));
        }
      });

      it("a missionary who gave to another one does not read that one's partners-only updates from the workspace", async () => {
        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, id.UDA],
        );
        await db.query("update public.donors set party_id = $2 where id = $1", [
          id.dA,
          id.pM2,
        ]);
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });

        await expect(reads(who.worker2)).resolves.toEqual(
          everywhere("partnersOfOther", "everyone"),
        );
      });
    });

    describe("removing a person", () => {
      it("ends a giver's access at the next request, whether or not a follow was approved, and putting them back restores it", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });

        for (const approved of [false, true]) {
          if (approved) {
            await follow("dA", "mA", "approved");
          }

          await expect(setAccess(who.worker, true)).resolves.toBe(true);
          await expect(reads(who.giver)).resolves.toEqual(
            everywhere("everyone"),
          );

          await expect(setAccess(who.worker, false)).resolves.toBe(true);
          await expect(reads(who.giver)).resolves.toEqual(
            everywhere("partners", "everyone"),
          );
          await expect(followRows()).resolves.toEqual(
            approved ? [{ status: "approved", before: null }] : [],
          );
        }
      });

      it("keeps a request that was still waiting: it waits again once the person is let back in", async () => {
        await follow("dA", "mA", "pending");
        await setAccess(who.worker, true);
        await expect(followRows()).resolves.toEqual([
          { status: "removed", before: "pending" },
        ]);

        await setAccess(who.worker, false);
        await expect(followRows()).resolves.toEqual([
          { status: "pending", before: null },
        ]);
        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
      });

      it("covers every sign-in of the person, and not a second record that is another person in Core", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });
        await postGift({ donor: "d2", worker: "mA", cents: 10_000 });
        await db.query(
          "update public.account_links set party_id = $3 where tenant_id = $1 and user_id = $2",
          [id.TA, id.UDC, id.pDA],
        );
        await expect(reads(who.other)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );

        await setAccess(who.worker, true);

        for (const person of [who.giver, who.other]) {
          await expect(reads(person)).resolves.toEqual(everywhere("everyone"));
        }

        await expect(reads(who.second)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
      });

      it("holds against a later gift", async () => {
        await expect(setAccess(who.worker, true)).resolves.toBe(true);
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });

        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
      });

      it("covers one missionary only", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 10_000 });
        await postGift({ donor: "dA", worker: "m2", cents: 10_000 });
        await setAccess(who.worker, true);

        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partnersOfOther", "everyone"),
        );
      });

      it("putting back a person who never gave and was never approved does not admit them", async () => {
        await setAccess(who.worker, true);
        await setAccess(who.worker, false);

        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));
      });

      it("a repeat changes nothing, and each change leaves one audit entry that names no person", async () => {
        for (const removed of [true, true, false, false]) {
          await expect(setAccess(who.worker, removed)).resolves.toBe(true);
        }

        const { rows } = await db.query(
          `select user_id, action, resource_type, resource_id, details from public.audit_logs
            where tenant_id = $1 and resource_id = $2 order by action`,
          [id.TA, id.dA],
        );

        const entry = {
          user_id: id.UM,
          resource_type: "donor",
          resource_id: id.dA,
          details: { assignment_id: id.mM, ministry_assignment_id: id.mA },
        };

        expect(rows).toEqual([
          { ...entry, action: "ministry_update.partner_removed" },
          { ...entry, action: "ministry_update.partner_restored" },
        ]);
      });

      it("only the missionary it concerns may do it, and only for a partner they see by name", async () => {
        await expect(setAccess(who.worker2, true)).resolves.toBeNull();
        await expect(setAccess(who.worker, true, id.d2)).resolves.toBeNull();
        await expect(setAccess(who.worker, true, id.dAB)).resolves.toBeNull();
        await expect(
          setAccess(who.worker, true, randomUUID()),
        ).resolves.toBeNull();
        await expect(setAccess(who.worker, true, id.dAB, id.TB)).resolves.toBe(
          "42501",
        );

        await db.query(
          `update public.donors set giving_preferences = '{"defaultAnonymousToRecipient": true}'::jsonb where id = $1`,
          [id.dA],
        );
        await expect(setAccess(who.worker, true)).resolves.toBeNull();

        for (const person of [who.giver, who.staff, who.noScope, who.nobody]) {
          await expect(setAccess(person, true)).resolves.toBe("42501");
        }

        await expect(followRows()).resolves.toEqual([]);
      });
    });

    describe("what staff who review updates see and do", () => {
      it("they see everybody who can read or was removed, with a website giver who is nobody's partner by name, and nobody else", async () => {
        await postGift({ donor: "dC", worker: "mA", cents: 500 });
        await postGift({ donor: "walkIn", fund: ownFund, cents: 500 });
        await follow("d2", "mA", "approved");
        await setAccess(who.worker, true);

        for (const person of [who.staff, who.finance, who.administrator]) {
          await expect(staffSees(person)).resolves.toEqual([
            "Claimed donor, reads",
            "Donor A, removed",
            "Second donor, reads",
            "Zoë Walk-in, reads, no sign-in",
          ]);
        }

        await expect(staffSees(who.staff, { worker: id.m2 })).resolves.toEqual(
          [],
        );
      });

      it("a waiting request, a gift given back in full and a gift to another missionary are not in the list", async () => {
        await follow("dA", "mA", "pending");
        await returned(
          await postGift({ donor: "dC", worker: "mA", cents: 500 }),
          500,
        );
        await postGift({ donor: "d2", worker: "m2", cents: 500 });

        await expect(staffSees(who.finance)).resolves.toEqual([]);
      });

      it("older-format gifts are in it, also one that staff moved to this missionary", async () => {
        await olderGift("dA", "mA", "completed");
        const gift = await olderGift("dC", "m2", "completed");
        await db.query(
          `insert into public.contribution_adjustments (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
           values ($1, $2, 'designation', 'applied', jsonb_build_object('missionaryId', $3::text), 'Moved', 'contribution_hub')`,
          [id.TA, gift, id.mA],
        );

        await expect(staffSees(who.staff)).resolves.toEqual([
          "Claimed donor, reads",
          "Donor A, reads",
        ]);
      });

      it("removing a website giver ends their access at the next request, and letting them back in restores it", async () => {
        await postGift({ donor: "dC", worker: "mA", cents: 500 });
        await expect(setAccess(who.worker2, true, id.dC)).resolves.toBeNull();

        for (const [removed, seen, state] of [
          [true, everywhere("everyone"), "removed"],
          [false, everywhere("partners", "everyone"), "reads"],
        ] as const) {
          await expect(staffSets(who.staff, removed, id.dC)).resolves.toBe(
            true,
          );
          await expect(reads(who.other)).resolves.toEqual(seen);
          await expect(staffSees(who.staff)).resolves.toEqual([
            `Claimed donor, ${state}`,
          ]);
        }

        await expect(followRows(id.dC)).resolves.toEqual([]);
      });

      it("writes the same rows and entries as the missionary, once for each change, and either of them can undo the other's", async () => {
        await follow("dA", "mA", "approved");
        await staffSets(who.staff, true, id.dA);
        await staffSets(who.staff, true, id.dA);
        await expect(followRows()).resolves.toEqual([
          { status: "removed", before: "approved" },
        ]);
        await setAccess(who.worker, false);
        await setAccess(who.worker, true);
        await staffSets(who.staff, false, id.dA);
        await expect(followRows()).resolves.toEqual([
          { status: "approved", before: null },
        ]);

        const { rows } = await db.query(
          `select user_id, action, details from public.audit_logs
            where tenant_id = $1 and resource_type = 'donor' and resource_id = $2
            order by user_id = $3, action`,
          [id.TA, id.dA, id.UM],
        );

        const entry = (user: string, seat: string, action: string) => ({
          user_id: user,
          action: `ministry_update.partner_${action}`,
          details: { assignment_id: seat, ministry_assignment_id: id.mA },
        });

        expect(rows).toEqual([
          entry(id.US, id.mS, "removed"),
          entry(id.US, id.mS, "restored"),
          entry(id.UM, id.mM, "removed"),
          entry(id.UM, id.mM, "restored"),
        ]);
      });

      it("a request that was still waiting waits again after a removal by staff", async () => {
        await follow("dA", "mA", "pending");
        await postGift({ donor: "dA", worker: "mA", cents: 500 });
        await staffSets(who.staff, true, id.dA);
        await staffSets(who.staff, false, id.dA);

        await expect(followRows()).resolves.toEqual([
          { status: "pending", before: null },
        ]);
      });

      it("only finance staff and administrators find and remove a person whose one tie is an anonymous gift", async () => {
        await postGift({
          donor: "dC",
          worker: "mA",
          cents: 500,
          anonymous: true,
        });
        await expect(staffSees(who.staff)).resolves.toEqual([]);
        await expect(staffSets(who.staff, true, id.dC)).resolves.toBeNull();

        for (const person of [who.finance, who.administrator]) {
          await expect(staffSees(person)).resolves.toEqual([
            "Claimed donor, reads",
          ]);
          await expect(staffSets(person, true, id.dC)).resolves.toBe(true);
          await expect(staffSees(person)).resolves.toEqual([
            "Claimed donor, removed",
          ]);
          await expect(staffSees(who.staff)).resolves.toEqual([]);
          await expect(staffSets(who.staff, false, id.dC)).resolves.toBeNull();
          await expect(staffSets(person, false, id.dC)).resolves.toBe(true);
        }
      });

      it("a removal that only an anonymous gift explains is told to finance staff and administrators alone, until a gift that names the person explains it", async () => {
        const anonymous = {
          worker: "mA",
          cents: 500,
          anonymous: true,
        } as const;

        await postGift({ ...anonymous, donor: "dA" });
        await postGift({ ...anonymous, donor: "dC" });

        for (const donor of [id.dA, id.dC]) {
          await expect(staffSets(who.finance, true, donor)).resolves.toBe(true);
          await expect(staffSets(who.staff, false, donor)).resolves.toBeNull();
        }

        await expect(staffSees(who.finance)).resolves.toEqual([
          "Claimed donor, removed",
          "Donor A, removed",
        ]);
        await expect(staffSees(who.staff)).resolves.toEqual([]);
        await expect(
          removedReaders(who.worker, [id.dA, id.dC]),
        ).resolves.toEqual([]);

        await postGift({ donor: "dA", worker: "mA", cents: 500 });
        await expect(staffSees(who.staff)).resolves.toEqual([
          "Donor A, removed",
        ]);
        await expect(
          removedReaders(who.worker, [id.dA, id.dC]),
        ).resolves.toEqual([id.dA]);
      });

      it("a missionary who can't be told of a removal doesn't end it unknowingly, and one of their own is theirs to see and to end", async () => {
        await postGift({
          donor: "dA",
          worker: "mA",
          cents: 500,
          anonymous: true,
        });
        await staffSets(who.finance, true, id.dA);

        await expect(setAccess(who.worker, false)).resolves.toBe(true);
        await expect(reads(who.giver)).resolves.toEqual(everywhere("everyone"));

        await expect(setAccess(who.worker, true)).resolves.toBe(true);
        await expect(removedReaders(who.worker, [id.dA])).resolves.toEqual([
          id.dA,
        ]);
        await expect(staffSees(who.staff)).resolves.toEqual([
          "Donor A, removed",
        ]);

        await expect(setAccess(who.worker, false)).resolves.toBe(true);
        await expect(reads(who.giver)).resolves.toEqual(
          everywhere("partners", "everyone"),
        );
        await expect(followRows()).resolves.toEqual([]);
      });

      it("whoever removed a person still finds them and lets them back in after the gift was given back", async () => {
        const gift = await postGift({ donor: "dC", worker: "mA", cents: 500 });
        await follow("dC", "mA", "pending");
        await staffSets(who.staff, true, id.dC);
        await returned(gift, 500);

        await expect(staffSees(who.staff)).resolves.toEqual([
          "Claimed donor, removed",
        ]);
        await expect(staffSets(who.staff, false, id.dC)).resolves.toBe(true);
        await expect(followRows(id.dC)).resolves.toEqual([
          { status: "pending", before: null },
        ]);
      });

      it("nobody reads a removal from the table itself", async () => {
        await follow("dA", "mA", "approved");
        await follow("dC", "mA", "approved");
        await staffSets(who.staff, true, id.dA);

        for (const [person, seen] of [
          [who.staff, [id.dC]],
          [who.finance, [id.dC]],
          [who.administrator, [id.dC]],
          [who.giver, []],
          [who.other, [id.dC]],
        ] as const) {
          const answer = await queryAs(
            "authenticated",
            person,
            "select donor_id from public.follows",
          );

          expect(
            answer.rows.map((row) => readText(readColumn(row, "donor_id"))),
          ).toEqual(seen);
        }
      });

      it("an anonymous gift changes nothing for other staff, whatever they see already", async () => {
        const anonymous = {
          worker: "mA",
          cents: 500,
          anonymous: true,
        } as const;

        await follow("dC", "mA", "approved");
        await postGift({ donor: "d2", worker: "mA", cents: 500 });
        await setAccess(who.worker, true);
        const before = await staffSees(who.staff);

        for (const donor of ["dA", "dC", "d2", "walkIn"] as const) {
          await postGift({ ...anonymous, donor });
        }

        expect(before).toHaveLength(3);
        await expect(staffSees(who.staff)).resolves.toEqual(before);
      });

      it("a restricted record is shown to nobody, and nobody changes it here", async () => {
        await postGift({ donor: "dC", worker: "mA", cents: 500 });
        await db.query("set local session_replication_role = replica");
        await db.query(
          "update public.parties set security_level = 'restricted' where id = $1",
          [id.pDC],
        );
        await db.query("set local session_replication_role = origin");

        for (const person of [who.staff, who.finance, who.administrator]) {
          await expect(staffSees(person)).resolves.toEqual([]);
          await expect(staffSets(person, true, id.dC)).resolves.toBeNull();
        }
      });

      it("finds a person by a part of the name, with or without accents, and goes on where a page ended", async () => {
        for (const donor of ["dA", "dC", "d2", "walkIn"] as const) {
          await postGift({ donor, worker: "mA", cents: 500 });
        }

        const names = async (rest: string) =>
          await staffSees(who.staff, { rest });

        await expect(names(", 'zoe'")).resolves.toEqual([
          "Zoë Walk-in, reads, no sign-in",
        ]);
        await expect(names(", '  '")).resolves.toHaveLength(4);
        await expect(names(", '%'")).resolves.toEqual([]);
        await expect(names(", null, null, null, 2")).resolves.toEqual([
          "Claimed donor, reads",
          "Donor A, reads",
        ]);
        await expect(
          names(`, null, 'Donor A', '${id.dA}', 2`),
        ).resolves.toEqual([
          "Second donor, reads",
          "Zoë Walk-in, reads, no sign-in",
        ]);

        for (const wrong of [
          ", null, null, null, 0",
          ", null, null, null, 101",
          ", null, null, null, null",
          ", null, 'Donor A', null, 2",
        ]) {
          await expect(names(wrong)).resolves.toBe("22023");
        }
      });

      it("changes only a person who is in the list", async () => {
        await postGift({ donor: "dA", worker: "mA", cents: 500 });

        for (const donor of [id.dC, id.dAB, randomUUID()]) {
          for (const removed of [true, false]) {
            await expect(
              staffSets(who.finance, removed, donor),
            ).resolves.toBeNull();
          }
        }

        await expect(followRows(id.dC)).resolves.toEqual([]);
        await expect(followRows(id.dAB)).resolves.toEqual([]);
      });

      it("is for staff who review updates", async () => {
        await postGift({ donor: "dC", worker: "mA", cents: 500 });
        await db.query(
          `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
             returns text[] language sql stable parallel safe set search_path = ''
             as $$ select array['admin.dashboard.access', 'admin.crm.manage'] $$`,
        );

        for (const person of [who.staff, who.finance, who.administrator]) {
          await expect(staffSees(person)).resolves.toBe("42501");
          await expect(staffSets(person, true, id.dC)).resolves.toBe("42501");
        }
      });

      it("is for staff of the organization the request names", async () => {
        await postGift({ donor: "dC", worker: "mA", cents: 500 });

        for (const person of [
          who.giver,
          who.worker,
          who.staffForged,
          who.noScope,
          who.nobody,
        ]) {
          await expect(staffSees(person)).resolves.toBe("42501");
          await expect(staffSets(person, true, id.dC)).resolves.toBe("42501");
        }

        await expect(staffSees(who.staffInB)).resolves.toEqual([]);
        await expect(
          staffSets(who.staffInB, true, id.dC, id.mA, id.TB),
        ).resolves.toBeNull();
        await expect(staffSets(who.staffInB, true, id.dC)).resolves.toBe(
          "42501",
        );
        await expect(staffSets(who.staff, null, id.dC)).resolves.toBe("22023");
        await expect(followRows(id.dC)).resolves.toEqual([]);
      });
    });

    describe("the way down and up again", () => {
      const committed = async () =>
        readColumn((await db.query(checkSql(UP))).rows[0], "committed");

      it("keeps each removal as it was, and meanwhile nobody reads from the tables who was removed or who reacted", async () => {
        await follow("dA", "mA", "approved");
        await follow("d2", "mA", "pending");
        await postGift({ donor: "d2", worker: "mA", cents: 700 });
        await postGift({
          donor: "dC",
          worker: "mA",
          cents: 700,
          anonymous: true,
        });

        for (const kind of ["like", "pray", "fire"]) {
          await act(
            "authenticated",
            who.other,
            `select public.react_to_ministry_update('${id.TA}', '${post.partners}', '${kind}')`,
          );
        }

        await expect(setAccess(who.worker, true)).resolves.toBe(true);
        await expect(staffSets(who.staff, true, id.d2)).resolves.toBe(true);
        await expect(staffSets(who.finance, true, id.dC)).resolves.toBe(true);

        const readers = [who.worker, who.staff, who.finance, who.administrator];

        const rowsFor = async (person: Person, sql: string) =>
          (await queryAs("authenticated", person, sql)).rows;

        const nobodyReads = async () => {
          for (const person of readers) {
            await expect(
              rowsFor(person, "select donor_id from public.follows"),
            ).resolves.toEqual([]);

            for (const table of REACTIONS) {
              await expect(
                rowsFor(
                  person,
                  `select user_id from public.${table} where post_id = '${post.partners}'`,
                ),
              ).resolves.toEqual([]);
            }
          }
        };

        await nobodyReads();
        await db.query("set constraints all immediate");
        await expect(committed()).resolves.toBe(true);
        await db.query(migrationBody(DOWN));
        await expect(committed()).resolves.toBe(false);
        await nobodyReads();

        for (const person of [who.giver, who.second, who.other]) {
          await expect(readsIn(person, "feed", "partners")).resolves.toBe(
            false,
          );
        }

        await db.query(migrationBody(UP));
        await expect(committed()).resolves.toBe(true);
        await nobodyReads();
        await expect(followRows()).resolves.toEqual([
          { status: "removed", before: "approved" },
        ]);
        await expect(followRows(id.d2)).resolves.toEqual([
          { status: "removed", before: "pending" },
        ]);
        await expect(
          removedReaders(who.worker, [id.dA, id.dC]),
        ).resolves.toEqual([id.dA]);
        await expect(staffSets(who.staff, false, id.dC)).resolves.toBeNull();
        await expect(followRows(id.dC)).resolves.toEqual([
          { status: "removed", before: null },
        ]);

        await expect(setAccess(who.worker, false)).resolves.toBe(true);
        await expect(staffSets(who.staff, false, id.d2)).resolves.toBe(true);
        await expect(followRows()).resolves.toEqual([
          { status: "approved", before: null },
        ]);
        await expect(followRows(id.d2)).resolves.toEqual([
          { status: "pending", before: null },
        ]);
        await expect(readsIn(who.giver, "feed", "partners")).resolves.toBe(
          true,
        );
      });

      it("a second run of the migration without a rollback stops before it changes anything", async () => {
        await db.query("set constraints all immediate");
        await expect(db.query(migrationBody(UP))).rejects.toMatchObject({
          code: "42723",
        });
      });
    });

    describe("what the missionary sees", () => {
      it("names the partners they removed and no others", async () => {
        const asked = [id.dA, id.dC, id.d2, id.dAB];
        await expect(removedReaders(who.worker, asked)).resolves.toEqual([]);

        await follow("dC", "mA", "removed");
        await setAccess(who.worker, true);

        await expect(removedReaders(who.worker, asked)).resolves.toEqual([
          id.dA,
        ]);
        await expect(removedReaders(who.worker2, asked)).resolves.toEqual([]);
      });

      it("says nothing about a gift: a person who gave without a name looks the same as one who did not give", async () => {
        const before = await removedReaders(who.worker, [id.dA]);
        await postGift({
          donor: "dA",
          worker: "mA",
          cents: 10_000,
          anonymous: true,
        });

        await expect(removedReaders(who.worker, [id.dA])).resolves.toEqual(
          before,
        );
      });

      it("answers missionaries only, about at most 250 partners", async () => {
        for (const person of [who.giver, who.staff, who.noScope, who.nobody]) {
          await expect(removedReaders(person, [id.dA])).resolves.toBe("42501");
        }

        await expect(
          removedReaders(
            who.worker,
            Array.from({ length: 251 }, () => randomUUID()),
          ),
        ).resolves.toBe("22023");
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-3534 two people change the same reader at one moment",
  { timeout: 120_000 },
  () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    const first = new Client({ connectionString: ADMIN_URL });
    const second = new Client({ connectionString: ADMIN_URL });

    const id = {
      tenant: randomUUID(),
      user: randomUUID(),
      assignment: randomUUID(),
      worker: randomUUID(),
      donor: randomUUID(),
      reviewer: randomUUID(),
      reviewerSeat: randomUUID(),
      finance: randomUUID(),
      financeSeat: randomUUID(),
      gift: randomUUID(),
    };

    const missionary = {
      sub: "user",
      headers: {
        "x-asym-tenant": id.tenant,
        "x-asym-assignment": id.assignment,
      },
    };

    const reviewer = {
      sub: "reviewer",
      headers: {
        "x-asym-tenant": id.tenant,
        "x-asym-assignment": id.reviewerSeat,
      },
    };

    const finance = {
      sub: "finance",
      headers: {
        "x-asym-tenant": id.tenant,
        "x-asym-assignment": id.financeSeat,
      },
    };

    async function change(
      client: Client,
      removed: boolean,
      by: typeof finance,
    ) {
      const answer = await keepAs(client, id)(
        "authenticated",
        by,
        by === missionary
          ? `select public.set_partner_update_access('${id.tenant}', '${id.donor}', ${removed}) as v`
          : `select public.staff_set_update_reader('${id.tenant}', '${id.worker}', '${id.donor}', ${removed}) as v`,
      );

      return answer.code ?? readColumn(answer.rows[0], "v");
    }

    async function set(client: Client, removed: boolean, by = missionary) {
      await client.query("begin");

      return await change(client, removed, by);
    }

    async function atOnce(one: boolean, two: boolean, by = missionary) {
      const waiter = await backendPid(second);
      const holder = await backendPid(first);
      const earlier = await set(first, one);
      const pending = set(second, two, by);
      await waitsOn(admin, waiter, holder);
      await first.query("commit");
      const later = await pending;
      await second.query("commit");

      return [earlier, later];
    }

    async function standing() {
      const follows = await admin.query(
        "select status from public.follows where tenant_id = $1",
        [id.tenant],
      );

      const entries = await admin.query(
        "select action from public.audit_logs where tenant_id = $1 order by created_at, action",
        [id.tenant],
      );

      return {
        follows: follows.rows.map((row) => readText(readColumn(row, "status"))),
        entries: entries.rows.map((row) =>
          readText(readColumn(row, "action")).replace(
            "ministry_update.partner_",
            "",
          ),
        ),
      };
    }

    beforeAll(async () => {
      await Promise.all([admin.connect(), first.connect(), second.connect()]);
      await admin.query(
        `insert into public.tenants (id, name, slug) values ('${id.tenant}', 'acc3534', 'acc3534-${id.tenant}');
         insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ('${id.tenant}', '${id.tenant}', 'K', 'US', 'usd', 'K');
         insert into auth.users (id, email, email_confirmed_at) values ('${id.user}', 'acc3534-${id.user}@example.test', now());
         delete from authz.memberships where user_id = '${id.user}';
         insert into authz.memberships (id, user_id, tenant_id, role, is_active) values ('${id.assignment}', '${id.user}', '${id.tenant}', 'missionary', true);
         insert into auth.users (id, email, email_confirmed_at) values ('${id.reviewer}', 'acc3534-${id.reviewer}@example.test', now());
         delete from authz.memberships where user_id = '${id.reviewer}';
         insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ('${id.reviewerSeat}', '${id.reviewer}', '${id.tenant}', 'staff', 'development', true);
         insert into auth.users (id, email, email_confirmed_at) values ('${id.finance}', 'acc3534-${id.finance}@example.test', now());
         delete from authz.memberships where user_id = '${id.finance}';
         insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ('${id.financeSeat}', '${id.finance}', '${id.tenant}', 'staff', 'finance', true);
         insert into public.parties (id, tenant_id, display_name) values ('${id.worker}', '${id.tenant}', 'Worker'), ('${id.donor}', '${id.tenant}', 'Giver');
         insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ('${id.worker}', '${id.tenant}', '${id.worker}', '${id.tenant}');
         insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ('${id.tenant}', '${id.user}', '${id.worker}', 'account_claim');
         insert into public.donors (id, tenant_id, party_id, name, ministry_assignment_id, giving_preferences) values ('${id.donor}', '${id.tenant}', '${id.donor}', 'Giver', '${id.worker}', ${NAMED});`,
      );
      await admin.query(
        `begin;
         set local session_replication_role = replica;
         insert into public.posted_gifts (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
           amount, currency, gift_date, is_anonymous, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
         values ('${id.gift}', '${id.tenant}', '${id.gift}', 'manual', '${id.donor}', '${id.tenant}', 5000, 'usd', '2026-03-04', true,
           'issuer_tax_id_missing', 'issuer_tax_id_missing', 'human');
         insert into public.posted_gift_lines (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, missionary_id, amount)
         values (gen_random_uuid(), '${id.tenant}', '${id.gift}', '${id.tenant}', 'usd', 1, '${id.worker}', 5000);
         commit;`,
      );
    });

    beforeEach(async () => {
      for (const table of ["follows", "audit_logs"]) {
        await admin.query(`delete from public.${table} where tenant_id = $1`, [
          id.tenant,
        ]);
      }
    });

    afterAll(async () => {
      await first.end();
      await second.end();
      await admin.query(
        `begin;
         alter table public.posted_gift_lines disable trigger posted_gift_lines_no_mutate;
         alter table public.posted_gifts disable trigger posted_gifts_no_mutate;
         set local session_replication_role = replica;
         delete from public.posted_gift_lines where posted_gift_id = '${id.gift}';
         delete from public.posted_gifts where id = '${id.gift}';
         alter table public.posted_gift_lines enable always trigger posted_gift_lines_no_mutate;
         alter table public.posted_gifts enable always trigger posted_gifts_no_mutate;
         commit;`,
      );

      for (const table of [
        "public.audit_logs",
        "public.follows",
        "public.donors",
        "public.account_links",
        "public.missionaries",
        "public.parties",
        "authz.memberships",
        "public.legal_entities",
      ]) {
        await admin.query(`delete from ${table} where tenant_id = $1`, [
          id.tenant,
        ]);
      }

      await admin.query("delete from auth.users where id = any($1::uuid[])", [
        [id.user, id.reviewer, id.finance],
      ]);
      await admin.query("delete from public.tenants where id = $1", [
        id.tenant,
      ]);
      await admin.end();
    });

    it("two removals make one row and one audit entry", async () => {
      await expect(atOnce(true, true)).resolves.toEqual([true, true]);
      await expect(standing()).resolves.toEqual({
        follows: ["removed"],
        entries: ["removed"],
      });
    });

    it("a removal by staff at the moment of the missionary's makes one row and one audit entry", async () => {
      await admin.query(
        "insert into public.follows (tenant_id, donor_id, ministry_assignment_id, status) values ($1, $2, $3, 'approved')",
        [id.tenant, id.donor, id.worker],
      );
      await expect(atOnce(true, true, reviewer)).resolves.toEqual([true, true]);
      await expect(standing()).resolves.toEqual({
        follows: ["removed"],
        entries: ["removed"],
      });
    });

    it.each([
      ["the missionary", missionary, true],
      ["staff who may not see an anonymous giver", reviewer, null],
    ])(
      "%s can't end a removal that finance staff put in place of the one they saw",
      async (_, by, answer) => {
        await admin.query(
          "insert into public.follows (tenant_id, donor_id, ministry_assignment_id, status) values ($1, $2, $3, 'pending')",
          [id.tenant, id.donor, id.worker],
        );
        await expect(set(first, true)).resolves.toBe(true);
        await first.query("commit");

        const waiter = await backendPid(second);
        const holder = await backendPid(first);
        await expect(set(first, false, finance)).resolves.toBe(true);
        await expect(change(first, true, finance)).resolves.toBe(true);
        const late = set(second, false, by);
        await waitsOn(admin, waiter, holder);
        await first.query("commit");

        await expect(late).resolves.toBe(answer);
        await second.query("commit");

        const { rows } = await admin.query(
          "select status, status_before_removal, removal_hidden from public.follows where tenant_id = $1",
          [id.tenant],
        );

        expect(rows).toEqual([
          {
            status: "removed",
            status_before_removal: "pending",
            removal_hidden: true,
          },
        ]);
      },
    );

    it("a removal and a return end with the later of the two", async () => {
      await expect(atOnce(true, false)).resolves.toEqual([true, true]);
      await expect(standing()).resolves.toEqual({
        follows: [],
        entries: ["removed", "restored"],
      });
    });
  },
);
