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
  fixtureIds,
  fixtureSql,
  keepAs,
  waitsOn,
} from "../issue-2678/harness";
import {
  readBoolean,
  readColumn,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NAMED = `'{"defaultAnonymousToRecipient": false}'::jsonb`;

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
    const id = fixtureIds();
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
      donor: "dA" | "dC" | "d2" | "dAB";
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
    ) {
      await db.query(
        `insert into public.posted_gift_entries (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
         values ($1, $2, $3, $1, 'usd', 'refund_reversal', $4, gen_random_uuid()::text)`,
        [tenant, gift, line, -cents],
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
      donor: "dA" | "dC",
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

    async function followRows(donor = id.dA) {
      const { rows } = await db.query<{ status: string; approved: boolean }>(
        `select status, approved_at is not null as approved from public.follows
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
            approved ? [{ status: "approved", approved: true }] : [],
          );
        }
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

    describe("what the missionary sees", () => {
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
  "AL-3534 two sessions of one missionary change the same partner at one moment",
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
    };

    const missionary = {
      sub: "user",
      headers: {
        "x-asym-tenant": id.tenant,
        "x-asym-assignment": id.assignment,
      },
    };

    async function set(client: Client, removed: boolean) {
      await client.query("begin");

      const answer = await keepAs(client, id)(
        "authenticated",
        missionary,
        `select public.set_partner_update_access('${id.tenant}', '${id.donor}', ${removed}) as v`,
      );

      return answer.code ?? readColumn(answer.rows[0], "v");
    }

    async function atOnce(one: boolean, two: boolean) {
      const waiter = await backendPid(second);
      const holder = await backendPid(first);
      const earlier = await set(first, one);
      const pending = set(second, two);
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
         insert into public.parties (id, tenant_id, display_name) values ('${id.worker}', '${id.tenant}', 'Worker'), ('${id.donor}', '${id.tenant}', 'Giver');
         insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ('${id.worker}', '${id.tenant}', '${id.worker}', '${id.tenant}');
         insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ('${id.tenant}', '${id.user}', '${id.worker}', 'account_claim');
         insert into public.donors (id, tenant_id, party_id, name, ministry_assignment_id, giving_preferences) values ('${id.donor}', '${id.tenant}', '${id.donor}', 'Giver', '${id.worker}', ${NAMED});`,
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

      await admin.query("delete from auth.users where id = $1", [id.user]);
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

    it("a removal and a return end with the later of the two", async () => {
      await expect(atOnce(true, false)).resolves.toEqual([true, true]);
      await expect(standing()).resolves.toEqual({
        follows: [],
        entries: ["removed", "restored"],
      });
    });
  },
);
