import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  migration,
  readPgFailure,
} from "./harness";
import { expectSecondDonorRefused } from "../shared/donor-party";
import {
  readColumn,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const WRITER = "public.donor_party_for_insert(uuid,uuid,text,text)";
const NBSP = "\u00A0";

async function tx<T>(db: Client, fn: () => Promise<T>) {
  await db.query("begin");

  try {
    return await fn();
  } finally {
    await db.query("rollback");
  }
}

async function failure(db: Client, sql: string, args: unknown[] = []) {
  await db.query("savepoint failure");

  try {
    await db.query(sql, args);
    await db.query("release savepoint failure");

    return null;
  } catch (error) {
    await db.query("rollback to savepoint failure");

    return readPgFailure(error).code ?? "?";
  }
}

function catchUp() {
  const text = readFileSync(migration("_wp5_rest_party_writer"), "utf-8");
  const start = text.indexOf("-- catch-up: begin\n");
  const end = text.indexOf("-- catch-up: end\n");

  if (start === -1 || end < start) {
    throw new Error("the migration has no catch-up between its markers");
  }

  return text.slice(start, end);
}

function donorInsertColumns(body: string) {
  return [
    ...body.matchAll(
      /insert\s+into\s+(?:public\s*\.\s*)?donors\s*\(([^)]*)\)/gi,
    ),
  ].map((m) =>
    readText(m[1])
      .split(",")
      .map((c) => c.trim().toLowerCase()),
  );
}

test("the external-identifier checks carry private.normalize_safety_text's removal and whitespace classes exactly, as 20261126010000 writes them (red: no migration)", () => {
  const classes = (file: string) => {
    const text = readFileSync(migration(file), "utf-8");

    return {
      removal: [...text.matchAll(/\$re\$\[(.*?)\]\$re\$/gs)].map((m) => m[1]),
      space: [...text.matchAll(/\$ws\$\[(.*?)\]\+\$ws\$/gs)].map((m) => m[1]),
    };
  };

  const r1 = classes("_wp5_2r1_worker_names");
  const mine = classes("_wp5_rest_party_writer");
  expect(r1.removal).toHaveLength(2);
  expect(mine.removal).toEqual([r1.removal[0], r1.removal[0]]);
  expect(mine.space).toEqual([r1.space[0], r1.space[0]]);
});

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest (brief invariants 1-4, 8 and 11; rulings WP5 part 2 Q8, Q15, Q-C, Q1 (b)): one Party writer for every donor writer, the saga's legacy-only lookups, the one catch-up of account links, and blank as the safety normalizer means it",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const newPerson = async (display: string | null, full: string | null) => {
      const user = randomUUID();
      await db.query(
        "insert into auth.users (id, email) values ($1::uuid, 'wp5rest-' || $1::text || '@example.test')",
        [user],
      );
      await db.query(
        "insert into public.profiles (id, user_id) values ($1, $1) on conflict (id) do nothing",
        [user],
      );
      await db.query(
        "update public.profiles set display_name = $2, full_name = $3 where id = $1",
        [user, display, full],
      );

      return user;
    };

    const count = async (table: string, tenant: string) =>
      Number(
        readColumn(
          (
            await db.query(
              `select count(*) n from public.${table} where tenant_id = $1`,
              [tenant],
            )
          ).rows[0],
          "n",
        ),
      );

    const gift = (tenant: string, profile: string) =>
      db.query(
        `insert into public.donors (tenant_id, party_id, profile_id, giving_preferences, total_given)
         select $1, public.donor_party_for_insert($1, $2, null, null), $2, '{}'::jsonb, 0
          where not exists (select 1 from public.donors where tenant_id = $1 and profile_id = $2)`,
        [tenant, profile],
      );

    const legacyWriters = [
      "begin_donation_saga",
      "atomic_create_donation_with_audit",
    ] as const;

    const legacyCall = (
      writer: (typeof legacyWriters)[number],
      tenant: string,
      profile: string | null,
    ) =>
      writer === "begin_donation_saga"
        ? failure(
            db,
            "select public.begin_donation_saga(p_tenant_id => $1, p_profile_id => $2, p_actor_user_id => $2, p_amount => 500, p_idempotency_key => $3)",
            [tenant, profile, randomUUID()],
          )
        : failure(
            db,
            "select public.atomic_create_donation_with_audit(p_tenant_id => $1, p_donor_profile_id => $2, p_actor_user_id => $2, p_missionary_id => null, p_amount => 500)",
            [tenant, profile],
          );

    const written = async (tenant: string) => ({
      donors: await count("donors", tenant),
      parties: await count("parties", tenant),
      links: await count("account_links", tenant),
      donations: await count("donations", tenant),
    });

    const droppedFor = async (tenant: string, profile: string | null) => {
      const before = await written(tenant);
      const codes: string[] = [];

      for (const writer of legacyWriters) {
        codes.push(`${writer} ${await legacyCall(writer, tenant, profile)}`);
      }

      expect(codes).toEqual(legacyWriters.map((w) => `${w} 42883`));
      await expect(written(tenant)).resolves.toEqual(before);
    };

    const donorParty = async (tenant: string, profile: string) =>
      (
        await db.query<{ party_id: string; display_name: string | null }>(
          "select d.party_id, p.display_name from public.donors d left join public.parties p on p.id = d.party_id where d.tenant_id = $1 and d.profile_id = $2",
          [tenant, profile],
        )
      ).rows;

    it("even the owner cannot add a second donor for a Party in one organization. Other Parties can have donors and party_id is already NOT NULL", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        await expectSecondDonorRefused(db, id.TA, id.pDA);

        const key = await db.query(
          `SELECT pg_get_constraintdef(oid) AS definition,
                  to_regclass('public.donors_tenant_party_idx') AS old_index
             FROM pg_constraint
            WHERE conrelid = 'public.donors'::regclass
              AND conname = 'donors_tenant_id_party_id_key'`,
        );

        expect(key.rows).toEqual([
          { definition: "UNIQUE (tenant_id, party_id)", old_index: null },
        ]);
      }));

    it("the writer is a postgres-owned definer with an empty search path, EXECUTE for tenant_guard and service_role only, reading nothing from auth (red: 42883, no writer)", async () => {
      const r = await db.query(
        `select p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig, p.prosrc,
                (select coalesce(string_agg(distinct case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, '+' order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '-')
                   from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) grantees
           from pg_proc p where p.oid = $1::regprocedure`,
        [WRITER],
      );

      expect(r.rows).toHaveLength(1);
      const w = readRow(r.rows[0]);
      expect(w.prosecdef).toBe(true);
      expect(w.owner).toBe("postgres");
      expect(w.proconfig).toEqual(['search_path=""']);
      expect(w.grantees).toBe("service_role+tenant_guard");
      expect(w.prosrc).not.toMatch(/\bauth\s*\./i);
    });

    it("no function inserts into donors without naming party_id (catalog sweep; red: begin_donation_saga and atomic_create_donation_with_audit omit it) (D-18, AL-2681 WP8b: both are dropped, so neither is among the writers)", async () => {
      const r = await db.query(
        `select p.oid::regprocedure::text fn, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname not in ('pg_catalog', 'information_schema') and p.prosrc ~* 'insert\\s+into\\s+(public\\s*\\.\\s*)?donors'`,
      );

      const writers = r.rows
        .map((row) => readText(readColumn(row, "fn")))
        .sort();

      expect(
        writers.filter((w) =>
          /^(atomic_create_donation_with_audit|begin_donation_saga)\(/.test(w),
        ),
      ).toEqual([]);
      expect(writers.length).toBeGreaterThan(0);

      const omitting = r.rows
        .filter((row) =>
          donorInsertColumns(readText(readColumn(row, "prosrc"))).some(
            (columns) => !columns.includes("party_id"),
          ),
        )
        .map((row) => readColumn(row, "fn"));

      expect(omitting).toEqual([]);
    });

    it("a signed-in person's donor names the Party the Party writer gives it: the linked Party, else the worker row's, else one new Party named from the profile, and a second donor insert for the person makes no second Party (D-18, AL-2681 WP8b: begin_donation_saga, which reached the writer for a first gift at the base, is dropped; its call is 42883 and writes nothing) (D-18, AL-2678 WP5-Expand: the worker row's login is its account link to the row's Party, here the one WP8b's catch-up gave it, never missionaries.profile_id; that link is the only one written)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        const parties = await count("parties", id.TA);
        const links = await count("account_links", id.TA);

        await gift(id.TA, id.UM2);
        await expect(donorParty(id.TA, id.UM2)).resolves.toEqual([
          { party_id: id.pM2, display_name: "Second missionary" },
        ]);

        const worker = await newPerson("Unlinked Worker", null);
        const workerParty = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Worker party')",
          [workerParty, id.TA],
        );
        await db.query(
          "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
          [id.TA, workerParty],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'profile_backfill')",
          [id.TA, worker, workerParty],
        );
        await gift(id.TA, worker);
        await expect(donorParty(id.TA, worker)).resolves.toEqual([
          { party_id: workerParty, display_name: "Worker party" },
        ]);

        const fresh = await newPerson(`${NBSP}${NBSP}`, "Gift Full");
        await gift(id.TA, fresh);
        const partyId: unknown = expect.any(String);

        await expect(donorParty(id.TA, fresh)).resolves.toEqual([
          { party_id: partyId, display_name: "Gift Full" },
        ]);
        await gift(id.TA, fresh);
        await expect(count("parties", id.TA)).resolves.toBe(parties + 2);
        await expect(count("account_links", id.TA)).resolves.toBe(links + 1);

        await droppedFor(id.TA, fresh);
      }));

    it("both legacy gift writers are gone (D-18, AL-2681 WP8b; at the base each named the Party at insert without the dropped fill trigger)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));

        const grants = await db.query(
          "select p.oid::regprocedure::text fn from pg_proc p where p.proname in ('begin_donation_saga', 'atomic_create_donation_with_audit')",
        );

        expect(grants.rows).toEqual([]);
        await droppedFor(id.TA, await newPerson("Atomic Giver", null));
        await droppedFor(id.TA, id.UM2);
      }));

    it("a guest call (no profile) gets its own new Party each time, joined to no login, worker or other donor; a name blank after the safety normalizer falls through, no-break spaces included (red: 42883)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));

        const call = async (name: string | null, email: string | null) => {
          const made = await db.query(
            "select public.donor_party_for_insert($1, null, $2, $3) id",
            [id.TA, name, email],
          );

          return readRow(
            (
              await db.query(
                "select id, display_name from public.parties where id = $1",
                [readRowId(made.rows[0])],
              )
            ).rows[0],
          );
        };

        const first = await call("  Jo   Guest ", "jo@example.test");
        const second = await call("Jo Guest", "jo@example.test");
        expect(first.display_name).toBe("Jo Guest");
        expect(second.id).not.toBe(first.id);
        expect(
          (await call(`${NBSP}\u200B${NBSP}`, ` ${NBSP}mail@example.test`))
            .display_name,
        ).toBe("mail@example.test");
        expect((await call(`${NBSP}\t`, `\u3000`)).display_name).toBe(
          "Unnamed supporter",
        );

        const joined = await db.query(
          `select count(*) n from public.parties p where p.id in ($1, $2) and (
             exists (select 1 from public.account_links al where al.party_id = p.id)
             or exists (select 1 from public.missionaries m where m.party_id = p.id)
             or exists (select 1 from public.donors d where d.party_id = p.id))`,
          [first.id, second.id],
        );

        expect(joined.rows).toEqual([{ n: "0" }]);
      }));

    it("the writer writes only in the tenant the guard entered, and for the guard reads its links and worker rows (red: 42883)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        await db.query("set local role tenant_guard");
        await db.query("select tenant_guard.enter($1)", [id.TA]);
        expect(
          (
            await db.query(
              "select public.donor_party_for_insert($1, $2, null, null) p",
              [id.TA, id.UM2],
            )
          ).rows,
        ).toEqual([{ p: id.pM2 }]);
        await expect(
          failure(
            db,
            "select public.donor_party_for_insert($1, null, 'Elsewhere', null)",
            [id.TB],
          ),
        ).resolves.toBe("42501");
        await db.query("reset role");
        await expect(
          failure(
            db,
            "select public.donor_party_for_insert(null, null, 'No tenant', null)",
          ),
        ).resolves.toBe("22004");
        await db.query("set local role authenticated");
        await expect(
          failure(
            db,
            "select public.donor_party_for_insert($1, null, 'Signed in', null)",
            [id.TA],
          ),
        ).resolves.toBe("42501");
        await db.query("reset role");
      }));

    it("external_identifiers refuses a source or external id that the safety normalizer leaves empty, the checks validated, and the service key still writes a real one (red: a no-break-space source is accepted)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));

        const insert = (source: string, external: string) =>
          failure(
            db,
            "insert into public.external_identifiers (tenant_id, source, external_id, target_type, target_id, party_id) values ($1, $2, $3, 'party', $4, $4)",
            [id.TA, source, external, id.pDA],
          );

        for (const blank of [
          NBSP,
          `${NBSP} ${NBSP}`,
          "\u200B",
          "\u3000\t",
          "",
        ]) {
          expect([blank, await insert(blank, "x-1")]).toEqual([blank, "23514"]);
        }

        for (const blank of [NBSP, "\u2028", "\uFEFF"]) {
          expect([blank, await insert("crm", blank)]).toEqual([blank, "23514"]);
        }

        await db.query("set local role service_role");
        await expect(insert(" legacy crm ", " A-1 ")).resolves.toBeNull();
        await db.query("reset role");

        const checks = await db.query(
          `select conname, convalidated from pg_constraint
            where conrelid = 'public.external_identifiers'::regclass
              and conname in ('external_identifiers_source_check', 'external_identifiers_external_id_check') order by 1`,
        );

        expect(checks.rows).toEqual([
          {
            conname: "external_identifiers_external_id_check",
            convalidated: true,
          },
          { conname: "external_identifiers_source_check", convalidated: true },
        ]);
      }));

    it("the catch-up links, once, a login to the one Party its donor and worker rows name in a tenant; never one linked elsewhere there, never an ambiguous one; a gift after it links nothing (red: no migration)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        const giver = await newPerson("After Part One", null);
        await gift(id.TA, giver);

        const giverParty = readColumn(
          (await donorParty(id.TA, giver))[0],
          "party_id",
        );

        const both = await newPerson("Two Parties", null);
        await gift(id.TA, both);
        const otherParty = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Worker elsewhere')",
          [otherParty, id.TA],
        );
        await db.query(
          "insert into public.missionaries (tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, $1)",
          [id.TA, otherParty, both],
        );

        const relinked = await newPerson("Claimed elsewhere", null);
        await gift(id.TA, relinked);
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, relinked, id.pD2],
        );
        const linksBefore = await count("account_links", id.TA);

        await db.query(catchUp());

        const linkOf = async (user: string) =>
          (
            await db.query<{ party_id: string; linked_via: string }>(
              "select party_id, linked_via from public.account_links where tenant_id = $1 and user_id = $2",
              [id.TA, user],
            )
          ).rows;

        await expect(linkOf(giver)).resolves.toEqual([
          { party_id: giverParty, linked_via: "profile_backfill" },
        ]);
        await expect(linkOf(both)).resolves.toEqual([]);
        await expect(linkOf(relinked)).resolves.toEqual([
          { party_id: id.pD2, linked_via: "account_claim" },
        ]);
        await expect(count("account_links", id.TA)).resolves.toBe(
          linksBefore + 1,
        );

        const later = await newPerson("After the catch-up", null);
        await gift(id.TA, later);
        await expect(linkOf(later)).resolves.toEqual([]);
        await expect(count("account_links", id.TA)).resolves.toBe(
          linksBefore + 1,
        );
      }));

    it("F2: a guest, then the same person signed in after claiming the guest's gift, gives through either legacy writer: each call is 42883 and nothing is written (D-18, AL-2681 WP8b: both writers are dropped; at the base the signed-in gift found the claimed donor through the account link and wrote no twin)", () =>
      tx(db, async () => {
        expect.hasAssertions();
        await db.query(fixtureSql(id));
        await droppedFor(id.TA, null);
        const person = await newPerson("Claimer", null);
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, person, id.pD2],
        );
        await droppedFor(id.TA, person);
      }));

    it("F2: after the key refuses a second donor, both retired gift writers still return 42883 and write nothing for the linked login", () =>
      tx(db, async () => {
        expect.hasAssertions();
        await db.query(fixtureSql(id));
        const party = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Twin party')",
          [party, id.TA],
        );
        await db.query(
          "insert into public.donors (tenant_id, party_id, name) values ($1, $2, 'First donor')",
          [id.TA, party],
        );
        await expectSecondDonorRefused(db, id.TA, party);
        const person = await newPerson("Twin login", null);
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [id.TA, person, party],
        );
        await droppedFor(id.TA, person);
      }));

    it("F5: the catch-up links no soft-deleted login; deleted_at is added inside this rolled-back case where the plain image's auth.users lacks it (red: it links one)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        await db.query(
          "alter table auth.users add column if not exists deleted_at timestamptz",
        );
        const deleted = await newPerson("Deleted login", null);
        await gift(id.TA, deleted);
        await db.query(
          "update auth.users set deleted_at = now() where id = $1",
          [deleted],
        );
        await db.query(catchUp());
        expect(
          (
            await db.query(
              "select count(*)::int n from public.account_links where user_id = $1",
              [deleted],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
      }));

    it("a login with an account link cannot be deleted (23503), so the demo clean-up's delete of a linked demo login is refused and recorded, its link and Party kept (Q7 guard, passes on the base; the loop going on is tests/unit/packages/api/cleanup-demo-users)", () =>
      tx(db, async () => {
        await db.query(fixtureSql(id));
        await expect(
          failure(db, "delete from auth.users where id = $1", [id.UDC]),
        ).resolves.toBe("23503");
        expect(
          (
            await db.query(
              "select party_id from public.account_links where tenant_id = $1 and user_id = $2",
              [id.TA, id.UDC],
            )
          ).rows,
        ).toEqual([{ party_id: id.pDC }]);
      }));

    it("two first gifts of one signed-in person through the dropped begin_donation_saga, one after the other, are each 42883 and write nothing (D-18, AL-2681 WP8b; the two-session race of the Party writer's lock is now wp8a-rest1-sessions' 'two first gifts of one unlinked login at once', through the line-based intake)", () =>
      tx(db, async () => {
        expect.hasAssertions();
        await db.query(fixtureSql(id));
        const person = await newPerson("Racing giver", null);
        await droppedFor(id.TA, person);
        await droppedFor(id.TA, person);
      }));
  },
);
