import type { Caller } from "./harness";
import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  readPgFailure,
  waitsOn,
} from "./harness";
import { PROTECTED_NAME_JOINERS, undoing } from "../issue-1133/field-files";
import { afterDonorMoves, migrationBody } from "../issue-2674/harness";
import {
  GUARD_TEST_REVOKES,
  asCaller,
  giftIntake,
  giftOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Fixture, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readStagedGift } from "../issue-2681/postgres-result";
import {
  readColumn,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FORWARD =
  "supabase/migrations/20270326010000_al2671_worker_safety_alias_rule.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270326010000_al2671_worker_safety_alias_rule.sql";

const LATER_FORWARD =
  "supabase/migrations/20270357348200_al2671_restriction_pages.sql";

const LATER_ROLLBACK =
  "supabase/migrations/rollback_20270357348200_al2671_restriction_pages.sql";

const WRITER_FORWARD =
  "supabase/migrations/20270357366000_al2671_worker_identity_writer.sql";

const WRITER_ROLLBACK =
  "supabase/migrations/rollback_20270357366000_al2671_worker_identity_writer.sql";

const JOINERS_FORWARD =
  "supabase/migrations/20270357366597_al620_name_joiners.sql";

const JOINERS_ROLLBACK =
  "supabase/migrations/rollback_20270357366597_al620_name_joiners.sql";

const LOGINS_FORWARD =
  "supabase/migrations/20270357366801_al2671_donor_account_move.sql";

const LOGINS_ROLLBACK =
  "supabase/migrations/rollback_20270357366801_al2671_donor_account_move.sql";

const LOGINS_VALID_FORWARD =
  "supabase/migrations/20270357366802_al2671_validate_donor_moves.sql";

const LOGINS_VALID_ROLLBACK =
  "supabase/migrations/rollback_20270357366802_al2671_validate_donor_moves.sql";

const PUBLISH_NAMES =
  "supabase/migrations/20270143010000_wp5_expand_repoint_legacy_columns.sql";

const ALIAS_NEEDED = "a restricted or high-risk worker needs a public alias";

const ALIAS_DIFFERS =
  "a restricted or high-risk worker's public alias must differ from the legal name";

const KNOWN_NAME = "alias_repeats_known_name";
const NOT_CONFIRMABLE = "alias_confirmation_refused";

const KNOWN = {
  code: "23514",
  message:
    "a name Core already holds for a restricted or high-risk worker is not an alias; the worker needs a public alias",
  hint: KNOWN_NAME,
};

const MISSING = { code: "23514", message: ALIAS_NEEDED, hint: undefined };

const LEGAL = { code: "23514", message: ALIAS_DIFFERS, hint: undefined };

const REFUSED_PSEUDONYM = {
  code: "23514",
  message:
    "this alias cannot be confirmed as a pseudonym; a restricted or high-risk worker needs a public alias",
  hint: NOT_CONFIRMABLE,
};

const DONE = { code: null };

type Level = "standard" | "sensitive" | "restricted" | "high_risk";

type Known = {
  display?: string;
  legal?: string;
  alias?: string;
  level?: Level;
  doNotPublish?: boolean;
  profile?: { full?: string; display?: string; first?: string; last?: string };
  revision?: string;
  fund?: string;
};

type Change = {
  level?: Level;
  alias?: string;
  doNotPublish?: true;
};

const BODY_BEFORE = {
  "private.withheld_folded_names_for_parties(uuid,uuid[])":
    "716c715f7c646835f8be31f72bbafade",
  "private.parties_alias_check()": "68147074a74f0a9170d6644fdbba19ab",
  "private.party_restricted_alias_check()": "b6da583406ec962eb805eea66ad4670e",
  "private.import_create_person_or_fund(uuid,uuid,bigint)":
    "85a58ab25751ecc772f364d3eae44380",
  "tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)":
    "72994c75c326aaa795141ba8bf1df403",
  "tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)":
    "cfc68c836a893033927cf6d55c23e81b",
  "tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text)":
    "99187227f1325e1558d7f09f9adaa0d8",
  "public.restrict_worker_publication(uuid,uuid,text,text,boolean,text)":
    "0226a150a0ce9eded780b741e2ed3d0b",
  "public.create_worker(uuid,text,text,text,text,text,text,uuid,text)":
    "386071b07b96bbe2e040d8e36e172ea8",
} satisfies Record<string, string>;

const REPLACED = Object.keys(BODY_BEFORE);

const ADDED = [
  "private.alias_repeats_name(text,text)",
  "private.alias_is_confirmable(text,text)",
  "private.worker_known_names(uuid,uuid[])",
  "private.worker_alias_conflicts(uuid,uuid[])",
  "private.require_distinct_worker_alias(uuid,uuid)",
  "private.require_confirmable_pseudonym(text,text)",
  "tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)",
  "tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)",
  "public.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)",
  "public.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)",
  "public.worker_alias_warnings()",
];

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the public alias of a restricted or high-risk worker differs from every name the publish check withholds for that worker",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id = {
      ...fixtureIds(),
      UFI: randomUUID(),
      mFI: randomUUID(),
      UMO: randomUUID(),
      mMO: randomUUID(),
    };

    const admin = caller(id, "US", "mS", "TA");
    const adminB = caller(id, "UBS", "mBS", "TB");

    const withoutTheCapability = {
      finance: {
        sub: "UFI",
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mFI },
      },
      mobilizer: {
        sub: "UMO",
        headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mMO },
      },
      missionary: caller(id, "UM", "mM", "TA"),
      donor: caller(id, "UDA", "mDA", "TA"),
    } satisfies Record<string, Caller>;

    const users = new Map(Object.entries(id));

    const loginOf = (who: Caller) =>
      who.sub ? (users.get(who.sub) ?? null) : null;

    async function act(who: Caller, sql: string, params: unknown[] = []) {
      await db.query("savepoint act");

      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          loginOf(who),
          who.headers?.["x-asym-tenant"],
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: loginOf(who) ?? "",
              role: "authenticated",
            }),
            who.headers ? JSON.stringify(who.headers) : "",
          ],
        );
        const result = await db.query(sql, params);
        await db.query("reset role");
        await db.query(
          "select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
        );
        await db.query("release savepoint act");

        return { code: null, rows: readRows(result.rows) };
      } catch (error) {
        await db.query("rollback to savepoint act");
        const { code, message, hint } = readPgFailure(error);

        return { code: code ?? "?", message, hint, rows: [] };
      }
    }

    async function inSavepoint(body: () => Promise<void>) {
      await db.query("savepoint one_test");

      try {
        await body();
      } finally {
        await db.query("rollback to savepoint one_test");
        await db.query("release savepoint one_test");
      }
    }

    async function addWorker(known: Known, tenant: "TA" | "TB" = "TA") {
      const party = randomUUID();
      const worker = randomUUID();
      const login = randomUUID();
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias, do_not_publish)
         values ($1, $2, $3, $4, 'manual', $5, $6)`,
        [
          party,
          id[tenant],
          known.display ?? `Staff label ${party.slice(0, 8)}`,
          known.level ?? "standard",
          known.alias ?? null,
          known.doNotPublish ?? false,
        ],
      );
      await db.query(
        "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $2)",
        [worker, id[tenant], party],
      );

      if (known.legal !== undefined) {
        await db.query(
          "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, $3)",
          [party, id[tenant], known.legal],
        );
      }

      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'alias-rule-' || $1::text || '@example.test', now())",
        [login],
      );
      await db.query(
        "update public.profiles set full_name = $2, display_name = $3, first_name = $4, last_name = $5 where user_id = $1",
        [
          login,
          known.profile?.full ?? null,
          known.profile?.display ?? null,
          known.profile?.first ?? null,
          known.profile?.last ?? null,
        ],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
        [id[tenant], login, party],
      );

      if (known.revision !== undefined) {
        await db.query(
          "insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state) values ($1, $2, $3, 'An earlier story', $4, 'withdrawn')",
          [id[tenant], worker, login, known.revision],
        );
      }

      if (known.fund !== undefined) {
        await db.query(
          "insert into public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility, is_active) values ($1, $1, $2, 'missionary', $3, 'listed', true)",
          [id[tenant], known.fund, worker],
        );
      }

      return { party, worker, login };
    }

    const runningBuild = (party: string, change: Change, who: Caller = admin) =>
      act(
        who,
        "select public.restrict_worker_publication($1, $2, $3, $4, $5, 'Safety review') as r",
        [
          id.TA,
          party,
          change.level ?? null,
          change.alias ?? null,
          change.doNotPublish ?? null,
        ],
      );

    const newBuild = (
      party: string,
      change: Change,
      pseudonym: boolean | null = false,
      who: Caller = admin,
    ) =>
      act(
        who,
        "select public.restrict_worker_publication($1, $2, $3, $4, $5, 'Safety review', $6) as r",
        [
          id.TA,
          party,
          change.level ?? null,
          change.alias ?? null,
          change.doNotPublish ?? null,
          pseudonym,
        ],
      );

    const lift = (party: string, level: Level) =>
      act(
        admin,
        "select public.lift_worker_restriction($1, $2, $3, true, 'Returned home') as r",
        [id.TA, party, level],
      );

    async function partyRow(party: string) {
      return readRow(
        (await db.query("select * from public.parties where id = $1", [party]))
          .rows[0],
      );
    }

    async function confirmations(party: string) {
      return readRows(
        (
          await db.query(
            "select alias_folded, source, confirmed_by, assignment_id from private.worker_pseudonym_confirmations where party_id = $1",
            [party],
          )
        ).rows,
      );
    }

    async function audits(party: string, action: string) {
      return readRows(
        (
          await db.query(
            "select details from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = $3 order by created_at, id",
            [id.TA, party, action],
          )
        ).rows,
      ).map((row) => readRow(row.details));
    }

    async function warnings(who: Caller = admin) {
      const read = await act(
        who,
        "select assignment_id, sources from public.worker_alias_warnings()",
      );

      expect(read).toMatchObject(DONE);

      return Object.fromEntries(
        read.rows.map((row) => [readText(row.assignment_id), row.sources]),
      );
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "update authz.memberships set is_tenant_admin = true where id = any($1::uuid[])",
        [[id.mS, id.mBS]],
      );
      await db.query("insert into auth.users (id) values ($1), ($2)", [
        id.UFI,
        id.UMO,
      ]);
      await db.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [[id.UFI, id.UMO]],
      );
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active)
         values ($1, $2, $5, 'staff', 'finance', true), ($3, $4, $5, 'staff', 'mobilizer', true)`,
        [id.mFI, id.UFI, id.mMO, id.UMO, id.TA],
      );
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    describe("raising a worker's level", () => {
      it("the running build: raising the level with an empty alias is refused when the stored alias is the worker's own known name, and nothing changes", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "Ines Duarte",
            alias: "Ines Duarte",
            legal: "Unrelated Person",
          });

          const before = await partyRow(party);

          await expect(
            runningBuild(party, { level: "restricted" }),
          ).resolves.toMatchObject(KNOWN);
          await expect(partyRow(party)).resolves.toEqual(before);
          await expect(
            audits(party, "worker_publication_restricted"),
          ).resolves.toEqual([]);
        }));

      it("the running build: the same call goes through when the stored alias repeats no known name", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "Ines Duarte",
            alias: "The Radio Worker",
            legal: "Ines Maria Duarte Santos",
          });

          await expect(
            runningBuild(party, { level: "restricted" }),
          ).resolves.toMatchObject(DONE);
          await expect(partyRow(party)).resolves.toMatchObject({
            security_level: "restricted",
            public_alias: "The Radio Worker",
          });
        }));

      it("the new command never keeps a stored alias silently: a rise with no alias is refused even when the stored one is distinct, for standard to restricted and for restricted to high risk", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "Ines Duarte",
            alias: "The Radio Worker",
          });

          for (const pseudonym of [false, true]) {
            await expect(
              newBuild(party, { level: "restricted" }, pseudonym),
            ).resolves.toMatchObject(MISSING);
          }

          await expect(
            newBuild(party, { level: "restricted", alias: "The Radio Worker" }),
          ).resolves.toMatchObject(DONE);
          await expect(
            newBuild(party, { level: "high_risk" }),
          ).resolves.toMatchObject(MISSING);
          await expect(
            newBuild(party, { level: "high_risk", alias: "The Radio Worker" }),
          ).resolves.toMatchObject(DONE);
        }));

      it("the new command accepts an empty alias when the level does not rise into restricted or high risk: do-not-publish alone, the same level again, and sensitive", () =>
        inSavepoint(async () => {
          const plain = await addWorker({ display: "Ines Duarte" });
          await expect(
            newBuild(plain.party, { level: "sensitive" }),
          ).resolves.toMatchObject(DONE);

          const held = await addWorker({
            display: "Omar Khalid",
            alias: "The Boat Builder",
            level: "restricted",
          });

          await expect(
            newBuild(held.party, { doNotPublish: true }),
          ).resolves.toMatchObject(DONE);
          await expect(
            newBuild(held.party, { level: "restricted" }),
          ).resolves.toMatchObject(DONE);
        }));

      const SOURCES: { source: string; known: Known; alias: string }[] = [
        {
          source: "the name staff see",
          known: { display: "Ines Duarte" },
          alias: "Ines Duarte",
        },
        {
          source: "the login's full name",
          known: { profile: { full: "Ines Duarte" } },
          alias: "INÉS  duarte",
        },
        {
          source: "the login's display name",
          known: { profile: { display: "Ines Duarte" } },
          alias: "Ines Duarte",
        },
        {
          source: "the login's first and last names",
          known: { profile: { first: "Ines", last: "Duarte" } },
          alias: "Ines Duarte",
        },
        {
          source: "an old profile revision",
          known: { revision: "Ines Duarte" },
          alias: "Ines Duarte",
        },
        {
          source: "the worker's own fund",
          known: { fund: "Ines Duarte Support Fund" },
          alias: "Ines Duarte",
        },
      ];

      it.each(SOURCES)(
        "an alias that repeats only $source is refused by both builds, stored or typed, and a distinct one is accepted",
        ({ known, alias }) =>
          inSavepoint(async () => {
            const { party } = await addWorker({
              ...known,
              alias,
              legal: "Unrelated Person",
            });

            for (const attempt of [
              () => runningBuild(party, { level: "restricted" }),
              () => runningBuild(party, { level: "restricted", alias }),
              () => newBuild(party, { level: "high_risk", alias }),
              () => newBuild(party, { level: "high_risk", alias }, null),
            ]) {
              await expect(attempt()).resolves.toMatchObject(KNOWN);
            }

            await expect(
              newBuild(party, { level: "restricted", alias: "Radio Worker" }),
            ).resolves.toMatchObject(DONE);
          }),
      );

      it("an alias made of the legal name's own words is refused as the legal name, before any other name is considered and whether or not the box is ticked", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "Ines Duarte",
            legal: "Ines Maria Duarte Santos",
          });

          for (const attempt of [
            () =>
              runningBuild(party, {
                level: "restricted",
                alias: "Ines Duarte",
              }),
            () =>
              newBuild(party, { level: "restricted", alias: "Ines Duarte" }),
            () =>
              newBuild(
                party,
                { level: "restricted", alias: "Ines Duarte" },
                true,
              ),
          ]) {
            await expect(attempt()).resolves.toMatchObject(LEGAL);
          }
        }));
    });

    describe("a worker who is already restricted", () => {
      it("restricted to high risk with a colliding stored alias is refused, and so is changing a distinct alias to a known name with no change of level", () =>
        inSavepoint(async () => {
          const colliding = await addWorker({
            display: "Ines Duarte",
            alias: "Ines Duarte",
            level: "restricted",
          });

          await expect(
            runningBuild(colliding.party, { level: "high_risk" }),
          ).resolves.toMatchObject(KNOWN);

          const distinct = await addWorker({
            display: "Omar Khalid",
            alias: "The Boat Builder",
            level: "restricted",
          });

          await expect(
            runningBuild(distinct.party, { alias: "Omar Khalid" }),
          ).resolves.toMatchObject(KNOWN);
          await expect(
            newBuild(distinct.party, { alias: "Khalid, Omar" }),
          ).resolves.toMatchObject(KNOWN);
          await expect(partyRow(distinct.party)).resolves.toMatchObject({
            public_alias: "The Boat Builder",
          });
        }));

      it("narrowing is always possible for a colliding worker: do-not-publish alone passes, at the standard level and when already restricted", () =>
        inSavepoint(async () => {
          for (const level of ["standard", "restricted"] as const) {
            const { party } = await addWorker({
              display: "Ines Duarte",
              alias: "Ines Duarte",
              level,
            });

            await expect(
              runningBuild(party, { doNotPublish: true }),
            ).resolves.toMatchObject(DONE);

            const again = await addWorker({
              display: "Ines Duarte",
              alias: "Ines Duarte",
              level,
            });

            await expect(
              newBuild(again.party, { doNotPublish: true }),
            ).resolves.toMatchObject(DONE);
          }
        }));

      it("typing the same colliding alias again is answered as a known name, so staff can choose another or confirm it", () =>
        inSavepoint(async () => {
          const { party, worker } = await addWorker({
            display: "The Radio Worker",
            alias: "The Radio Worker",
            legal: "Ines Duarte",
            level: "restricted",
          });

          await expect(warnings()).resolves.toEqual({
            [worker]: ["display_name"],
          });
          await expect(
            newBuild(party, { alias: "The Radio Worker" }),
          ).resolves.toMatchObject(KNOWN);
          await expect(
            newBuild(party, { alias: "The Radio Worker" }, true),
          ).resolves.toMatchObject(DONE);
          await expect(warnings()).resolves.toEqual({});
          await expect(
            newBuild(party, { alias: "The Radio Worker" }),
          ).resolves.toMatchObject(DONE);
        }));
    });

    describe("private.alias_repeats_name", () => {
      const CASES: [string, string | null, string | null, boolean][] = [
        ["the same text", "Ines Duarte", "Ines Duarte", true],
        ["another case", "INES DUARTE", "ines duarte", true],
        ["accents", "Inés Duarté", "Ines Duarte", true],
        ["a zero-width space", "Ines\u200B Duarte", "Ines Duarte", true],
        ["punctuation and spacing", "Ines  Duarte.", "Ines-Duarte", true],
        ["reversed order", "Duarte, Ines", "Ines Duarte", true],
        [
          "some of a longer name's words",
          "Ines Duarte",
          "Ines Maria Duarte Santos",
          true,
        ],
        [
          "all of a shorter name's words",
          "Ines Duarte of Porto",
          "Ines Duarte",
          true,
        ],
        [
          "a fund named after the worker",
          "Ines Duarte",
          "Ines Duarte Fund",
          true,
        ],
        ["one word, equal", "Ines", "ines", true],
        ["one word of a longer name", "Ines", "Ines Duarte", false],
        [
          "a longer alias holding a one-word name",
          "Ines Duarte",
          "Ines",
          false,
        ],
        ["one shared word", "Ines Santos", "Ines Duarte", false],
        ["a near miss", "Ines Duart", "Ines Duarte", false],
        ["joined words", "InesDuarte", "Ines Duarte", false],
        ["a name without spaces, equal", "陈明", "陈明", true],
        ["a name without spaces, different", "陈明", "陈亮", false],
        ["another alphabet", "Инес Дуарте", "ИНЕС ДУАРТЕ", true],
        ["an empty alias", "", "Ines Duarte", false],
        ["an empty name", "Ines Duarte", "", false],
        ["two empty texts", "", "", false],
        ["marks that fold to nothing", "★★", "★★", false],
        ["no alias", null, "Ines Duarte", false],
        ["no name", "Ines Duarte", null, false],
        ["neither", null, null, false],
      ];

      it.each(CASES)("%s: %s against %s is %s", (_, alias, name, same) =>
        inSavepoint(async () => {
          const read = await db.query(
            "select private.alias_repeats_name($1, $2) as same",
            [alias, name],
          );

          expect(read.rows).toEqual([{ same }]);
        }),
      );

      it("a confirmable pseudonym shares no word with a legal name that is on file", () =>
        inSavepoint(async () => {
          const read = await db.query(
            `select private.alias_is_confirmable('The Radio Worker', 'Ines Duarte') as unrelated,
                  private.alias_is_confirmable('Team Duarte', 'Ines Duarte') as one_word,
                  private.alias_is_confirmable('Team DUARTÉ', 'Ines Duarte') as one_folded_word,
                  private.alias_is_confirmable('The Radio Worker', null) as no_legal_name,
                  private.alias_is_confirmable('The Radio Worker', '★') as legal_name_folds_to_nothing,
                  private.alias_is_confirmable('★', 'Ines Duarte') as alias_folds_to_nothing,
                  private.alias_is_confirmable(null, 'Ines Duarte') as no_alias`,
          );

          expect(read.rows).toEqual([
            {
              unrelated: true,
              one_word: false,
              one_folded_word: false,
              no_legal_name: false,
              legal_name_folds_to_nothing: false,
              alias_folds_to_nothing: false,
              no_alias: false,
            },
          ]);
        }));
    });

    describe("a name that is already a pseudonym", () => {
      it("confirmed against an unrelated legal name it is accepted, stored once with who confirmed it, and audited without a name", () =>
        inSavepoint(async () => {
          const { party, worker } = await addWorker({
            display: "The Radio Worker",
            alias: "The Radio Worker",
            legal: "Ines Duarte",
          });

          await expect(
            newBuild(
              party,
              { level: "restricted", alias: "The Radio Worker" },
              true,
            ),
          ).resolves.toMatchObject(DONE);
          await expect(confirmations(party)).resolves.toEqual([
            {
              alias_folded: "the radio worker",
              source: "staff",
              confirmed_by: id.US,
              assignment_id: id.mS,
            },
          ]);

          const [audit, ...others] = await audits(
            party,
            "worker_publication_restricted",
          );

          expect(others).toEqual([]);
          expect(audit).toMatchObject({
            alias_confirmed_as_pseudonym: true,
            reason: "Safety review",
          });
          expect(JSON.stringify(audit)).not.toMatch(/radio|ines|duarte/i);
          await expect(warnings()).resolves.not.toHaveProperty(worker);
        }));

      it("the audit row says nothing about a pseudonym when none was confirmed", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({ display: "Ines Duarte" });
          await expect(
            newBuild(party, { level: "restricted", alias: "The Radio Worker" }),
          ).resolves.toMatchObject(DONE);

          const [audit] = await audits(party, "worker_publication_restricted");
          expect(audit).not.toHaveProperty("alias_confirmed_as_pseudonym");
          await expect(confirmations(party)).resolves.toEqual([]);
        }));

      it("the confirmation is refused with no legal name on file and with one shared word, and leaves nothing behind", () =>
        inSavepoint(async () => {
          for (const legal of [undefined, "Samira Worker"]) {
            const { party } = await addWorker({
              display: "The Radio Worker",
              alias: "The Radio Worker",
              legal,
            });

            await expect(
              newBuild(
                party,
                { level: "restricted", alias: "The Radio Worker" },
                true,
              ),
            ).resolves.toMatchObject(REFUSED_PSEUDONYM);
            await expect(confirmations(party)).resolves.toEqual([]);
            await expect(partyRow(party)).resolves.toMatchObject({
              security_level: "standard",
            });
          }
        }));

      it("a confirmation is taken only for a worker who is, or becomes, restricted or high risk", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "The Radio Worker",
            legal: "Ines Duarte",
          });

          await expect(
            newBuild(
              party,
              { level: "sensitive", alias: "The Radio Worker" },
              true,
            ),
          ).resolves.toMatchObject({ code: "22023" });
          await expect(confirmations(party)).resolves.toEqual([]);
        }));

      it("a second rise after a lift asks again: the earlier confirmation does not carry over, and an unticked box removes it", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "The Radio Worker",
            legal: "Ines Duarte",
          });

          const rise = (pseudonym: boolean, alias = "The Radio Worker") =>
            newBuild(party, { level: "restricted", alias }, pseudonym);

          await expect(rise(true)).resolves.toMatchObject(DONE);
          await expect(lift(party, "standard")).resolves.toMatchObject(DONE);
          await expect(rise(false)).resolves.toMatchObject(KNOWN);
          await expect(rise(true)).resolves.toMatchObject(DONE);
          await expect(confirmations(party)).resolves.toHaveLength(1);
          await expect(lift(party, "standard")).resolves.toMatchObject(DONE);
          await expect(rise(false, "The Boat Builder")).resolves.toMatchObject(
            DONE,
          );
          await expect(confirmations(party)).resolves.toEqual([]);
        }));

      it("a rise from restricted to high risk asks again too", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "The Radio Worker",
            legal: "Ines Duarte",
          });

          const alias = "The Radio Worker";
          await expect(
            newBuild(party, { level: "restricted", alias }, true),
          ).resolves.toMatchObject(DONE);
          await expect(
            newBuild(party, { level: "high_risk", alias }, false),
          ).resolves.toMatchObject(KNOWN);
          await expect(
            newBuild(party, { level: "high_risk", alias }, true),
          ).resolves.toMatchObject(DONE);
        }));

      it("a confirmation counts for the alias it was given for: after a change of alias the earlier one is refused again, by either build", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "The Radio Worker",
            legal: "Ines Duarte",
          });

          await expect(
            newBuild(
              party,
              { level: "restricted", alias: "The Radio Worker" },
              true,
            ),
          ).resolves.toMatchObject(DONE);
          await expect(
            newBuild(party, { alias: "The Boat Builder" }),
          ).resolves.toMatchObject(DONE);
          await expect(confirmations(party)).resolves.toEqual([]);

          for (const attempt of [
            () => runningBuild(party, { alias: "The Radio Worker" }),
            () => newBuild(party, { alias: "The Radio Worker" }),
          ]) {
            await expect(attempt()).resolves.toMatchObject(KNOWN);
          }

          await db.query(
            "insert into private.worker_pseudonym_confirmations (party_id, tenant_id, alias_folded, source) values ($1, $2, 'the boat builder', 'import')",
            [party, id.TA],
          );
          await expect(
            runningBuild(party, { alias: "The Radio Worker" }),
          ).resolves.toMatchObject(KNOWN);
        }));

      it("a legal name recorded later is refused when it repeats the alias, or shares a word with an alias that was confirmed, and an unrelated edit of the identity passes", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "The Radio Worker",
            legal: "Ines Duarte",
          });

          await expect(
            newBuild(
              party,
              { level: "restricted", alias: "The Radio Worker" },
              true,
            ),
          ).resolves.toMatchObject(DONE);

          const record = (legal: string, country: string) =>
            act(
              admin,
              "select public.set_worker_identity($1, $2, $3, $4, null, null, null, null, 'Papers seen') as r",
              [id.TA, party, legal, country],
            );

          await expect(
            record("Samira Radio", "Portugal"),
          ).resolves.toMatchObject(LEGAL);
          await expect(
            record("Radio Worker", "Portugal"),
          ).resolves.toMatchObject(LEGAL);
          await expect(
            record("Ines Duarte", "Portugal"),
          ).resolves.toMatchObject(DONE);
          await expect(
            record("Ines Duarte Santos", "Portugal"),
          ).resolves.toMatchObject(DONE);

          const unconfirmed = await addWorker({
            display: "Staff label",
            alias: "Team Haddad",
            level: "restricted",
            legal: "Ines Duarte",
          });

          const recordOther = (legal: string) =>
            act(
              admin,
              "select public.set_worker_identity($1, $2, $3, null, null, null, null, null, 'Papers seen') as r",
              [id.TA, unconfirmed.party, legal],
            );

          await expect(recordOther("Samira Haddad")).resolves.toMatchObject(
            DONE,
          );
          await expect(
            recordOther("Haddad Team Leader"),
          ).resolves.toMatchObject(LEGAL);
        }));

      it("a stored confirmation stops counting once a legal name on file shares a word with the alias", () =>
        inSavepoint(async () => {
          const { party, worker } = await addWorker({
            display: "The Radio Worker",
            alias: "The Radio Worker",
            legal: "Samira Worker",
            level: "restricted",
          });

          await db.query(
            "insert into private.worker_pseudonym_confirmations (party_id, tenant_id, alias_folded, source) values ($1, $2, 'the radio worker', 'import')",
            [party, id.TA],
          );
          await expect(warnings()).resolves.toEqual({
            [worker]: ["display_name"],
          });
        }));
    });

    describe("workers restricted before the rule", () => {
      it("the migration changes no worker, and every write that leaves the level and the alias alone still passes: a name edit, an unrelated update, do-not-publish and a lift; the worker is listed until the alias is changed or confirmed", () =>
        inSavepoint(async () => {
          for (const name of undoing(PROTECTED_NAME_JOINERS)) {
            await db.query(migrationBody(`supabase/migrations/${name}`));
          }

          await db.query(migrationBody(JOINERS_ROLLBACK));
          await db.query(migrationBody(WRITER_ROLLBACK));
          await db.query(migrationBody(LATER_ROLLBACK));
          await db.query(migrationBody(ROLLBACK));

          const known = {
            display: "The Radio Worker",
            alias: "The Radio Worker",
            legal: "Ines Duarte",
          };

          const edited = await addWorker(known);
          const changed = await addWorker(known);
          const confirmed = await addWorker(known);

          const legalWords = await addWorker({
            ...known,
            legal: "The Radio Worker Santos",
          });

          const seeded = [edited, changed, confirmed, legalWords];

          for (const { party } of seeded) {
            await expect(
              runningBuild(party, { level: "restricted" }),
            ).resolves.toMatchObject(DONE);
          }

          const before = await Promise.all(
            seeded.map(({ party }) => partyRow(party)),
          );

          await db.query(migrationBody(FORWARD));
          await db.query(migrationBody(LATER_FORWARD));
          await db.query(migrationBody(WRITER_FORWARD));
          await db.query(migrationBody(JOINERS_FORWARD));

          for (const name of PROTECTED_NAME_JOINERS) {
            await db.query(migrationBody(`supabase/migrations/${name}`));
          }

          await expect(
            Promise.all(seeded.map(({ party }) => partyRow(party))),
          ).resolves.toEqual(before);
          await expect(
            db.query("select 1 from private.worker_pseudonym_confirmations"),
          ).resolves.toMatchObject({ rowCount: 0 });
          await expect(warnings()).resolves.toEqual({
            [edited.worker]: ["display_name"],
            [changed.worker]: ["display_name"],
            [confirmed.worker]: ["display_name"],
            [legalWords.worker]: ["display_name", "legal_name"],
          });

          await db.query(
            "update public.parties set updated_at = now() where id = $1",
            [edited.party],
          );
          await expect(
            act(
              admin,
              "select public.set_worker_identity($1, $2, 'Ines Duarte', null, null, 'Radio Worker', null, null, 'Name edit') as r",
              [id.TA, edited.party],
            ),
          ).resolves.toMatchObject(DONE);
          await expect(
            runningBuild(edited.party, { doNotPublish: true }),
          ).resolves.toMatchObject(DONE);
          await expect(warnings()).resolves.toHaveProperty([edited.worker]);
          await expect(lift(edited.party, "standard")).resolves.toMatchObject(
            DONE,
          );
          await expect(
            act(
              admin,
              "select public.confirm_worker_security_level($1, $2, 'restricted', 'manual', 'Reviewed') as r",
              [id.TA, changed.party],
            ),
          ).resolves.toMatchObject(DONE);
          await expect(
            act(
              admin,
              "select public.set_worker_identity($1, $2, 'The Radio Worker Santos', 'Portugal', null, null, null, null, 'Country recorded') as r",
              [id.TA, legalWords.party],
            ),
          ).resolves.toMatchObject(DONE);

          await expect(
            newBuild(changed.party, { alias: "The Boat Builder" }),
          ).resolves.toMatchObject(DONE);
          await expect(
            newBuild(confirmed.party, { alias: "The Radio Worker" }, true),
          ).resolves.toMatchObject(DONE);
          await expect(warnings()).resolves.toEqual({
            [legalWords.worker]: ["display_name", "legal_name"],
          });
        }));

      it("each kind of source is listed by its own name, never by the text, and a worker who may not be published is listed too", () =>
        inSavepoint(async () => {
          const alias = "Ines Duarte";

          const expected = {
            display_name: { display: alias },
            legal_name: { legal: "Ines Duarte Santos" },
            profile: { profile: { full: alias, display: alias } },
            profile_revision: { revision: alias },
            fund: { fund: "Ines Duarte Fund" },
          } satisfies Record<string, Known>;

          const listed: Record<string, string[]> = {};

          for (const [source, known] of Object.entries<Known>(expected)) {
            const { worker, party } = await addWorker({
              ...known,
              level: "restricted",
              alias: "Placeholder alias",
              doNotPublish: source === "fund",
            });

            await db.query("set local session_replication_role = replica");
            await db.query(
              "update public.parties set public_alias = $2 where id = $1",
              [party, alias],
            );
            await db.query("set local session_replication_role = origin");
            listed[worker] = [source];
          }

          const all = await addWorker({
            display: alias,
            legal: "Unrelated Person",
            profile: { full: alias },
            revision: alias,
            fund: alias,
            level: "high_risk",
            alias,
          });

          listed[all.worker] = [
            "display_name",
            "fund",
            "profile",
            "profile_revision",
          ];
          await expect(warnings()).resolves.toEqual(listed);

          const read = await act(
            admin,
            "select * from public.worker_alias_warnings()",
          );

          for (const row of read.rows) {
            expect(Object.keys(row).sort()).toEqual([
              "assignment_id",
              "sources",
            ]);
          }

          expect(JSON.stringify(read.rows)).not.toMatch(/ines|duarte/i);
        }));

      it("a worker archived by an import reversal is not listed", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({
            display: "Ines Duarte",
            alias: "Ines Duarte",
            level: "restricted",
          });

          await db.query(
            "update public.parties set import_archived_at = now() where id = $1",
            [party],
          );
          await expect(warnings()).resolves.toEqual({});
        }));
    });

    describe("creating a worker", () => {
      type NewWorker = { display: string; legal: string; alias?: string };

      const create = (
        worker: NewWorker,
        level: Level | null,
        pseudonym?: boolean | null,
        who: Caller = admin,
      ) =>
        act(
          who,
          `select public.create_worker($1, $2, $3, null, null, $4, $5, null, 'New worker'${pseudonym === undefined ? "" : ", $6"}) as r`,
          [
            id.TA,
            worker.display,
            worker.legal,
            level,
            worker.alias ?? null,
            ...(pseudonym === undefined ? [] : [pseudonym]),
          ],
        );

      async function counts() {
        return readRow(
          (
            await db.query(
              `select (select count(*)::int from public.parties where tenant_id = $1) as parties,
                      (select count(*)::int from public.missionaries where tenant_id = $1) as workers,
                      (select count(*)::int from public.audit_logs where tenant_id = $1) as audits`,
              [id.TA],
            )
          ).rows[0],
        );
      }

      const REPEATS = {
        display: "Ines Duarte",
        legal: "Unrelated Person",
        alias: "Ines Duarte",
      };

      const PSEUDONYM = {
        display: "The Radio Worker",
        legal: "Ines Duarte",
        alias: "The Radio Worker",
      };

      const LEGAL_WORDS = {
        display: "Staff label",
        legal: "Ines Maria Duarte Santos",
        alias: "Ines Duarte",
      };

      const LEGAL_AND_DISPLAY = {
        display: "Ines Duarte",
        legal: "Ines Duarte",
        alias: "Ines Duarte",
      };

      it("a refused worker leaves no Party, worker or audit row: the known name, the legal name, a missing alias and a confirmation that cannot be checked, through either function", () =>
        inSavepoint(async () => {
          const before = await counts();

          const refusals: [string, () => ReturnType<typeof create>, object][] =
            [
              [
                "running, known name",
                () => create(REPEATS, "restricted"),
                KNOWN,
              ],
              [
                "no answer, known name",
                () => create(REPEATS, "restricted", null),
                KNOWN,
              ],
              [
                "unticked, known name",
                () => create(REPEATS, "high_risk", false),
                KNOWN,
              ],
              [
                "unticked, reversed name",
                () =>
                  create(
                    { ...REPEATS, alias: "Duarte, Ines" },
                    "restricted",
                    false,
                  ),
                KNOWN,
              ],
              [
                "running, legal words",
                () => create(LEGAL_WORDS, "restricted"),
                LEGAL,
              ],
              [
                "unticked, legal words",
                () => create(LEGAL_WORDS, "restricted", false),
                LEGAL,
              ],
              [
                "ticked, legal words",
                () => create(LEGAL_WORDS, "restricted", true),
                LEGAL,
              ],
              [
                "running, legal and staff name",
                () => create(LEGAL_AND_DISPLAY, "restricted"),
                LEGAL,
              ],
              [
                "ticked, legal and staff name",
                () => create(LEGAL_AND_DISPLAY, "restricted", true),
                LEGAL,
              ],
              [
                "ticked, one shared word",
                () =>
                  create(
                    { ...PSEUDONYM, legal: "Samira Worker" },
                    "restricted",
                    true,
                  ),
                REFUSED_PSEUDONYM,
              ],
              [
                "ticked, no alias",
                () =>
                  create(
                    { display: "The Radio Worker", legal: "Ines Duarte" },
                    "restricted",
                    true,
                  ),
                MISSING,
              ],
              [
                "unticked, no alias",
                () =>
                  create(
                    { display: "The Radio Worker", legal: "Ines Duarte" },
                    "restricted",
                    false,
                  ),
                MISSING,
              ],
            ];

          for (const [title, attempt, refusal] of refusals) {
            const answer = await attempt();
            expect(answer, title).toMatchObject(refusal);
          }

          await expect(
            create(PSEUDONYM, "standard", true),
          ).resolves.toMatchObject({ code: "22023" });
          await expect(counts()).resolves.toEqual(before);
        }));

      it("a distinct alias is accepted through either function, and a confirmed pseudonym is stored and audited", () =>
        inSavepoint(async () => {
          const distinct = { ...REPEATS, alias: "The Boat Builder" };

          for (const attempt of [
            () => create(distinct, "restricted"),
            () => create(distinct, "high_risk", false),
            () => create(REPEATS, "standard"),
            () => create(REPEATS, "sensitive", false),
            () => create(REPEATS, null, null),
          ]) {
            await expect(attempt()).resolves.toMatchObject(DONE);
          }

          const created = await create(PSEUDONYM, "restricted", true);
          expect(created).toMatchObject(DONE);
          const party = readText(readColumn(created.rows[0], "r", "party_id"));
          await expect(confirmations(party)).resolves.toEqual([
            {
              alias_folded: "the radio worker",
              source: "staff",
              confirmed_by: id.US,
              assignment_id: id.mS,
            },
          ]);

          const [audit] = await audits(party, "worker_created");
          expect(audit).toMatchObject({ alias_confirmed_as_pseudonym: true });
          expect(JSON.stringify(audit)).not.toMatch(/radio|ines|duarte/i);
          await expect(warnings()).resolves.toEqual({});
        }));
    });

    describe("importing a worker", () => {
      type ImportedWorker = {
        legal_name: string;
        alias: string | null;
        security_level: Level;
      };

      async function validatingBatch() {
        const batchId = randomUUID();
        await db.query(
          `insert into private.import_batches (tenant_id, id, source, request_id, object_key, created_by, actor_id, assignment_id, state, phase)
           values ($1::uuid, $2::uuid, 'legacy-crm', $3, $1::text || '/' || $2::text || '/input.ndjson', $4, $4, $5, 'validating', 'validate')`,
          [id.TA, batchId, randomUUID(), id.US, id.mS],
        );
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          id.TA,
        ]);

        return batchId;
      }

      const row = (worker: ImportedWorker) => ({
        kind: "worker",
        source: "legacy-crm",
        external_id: `W-${randomUUID().slice(0, 8)}`,
        ...worker,
      });

      async function validated(worker: ImportedWorker) {
        const batchId = await validatingBatch();

        return readRow(
          readColumn(
            (
              await db.query(
                "select tenant_guard.validate_import_row($1, $2, 1, $3::jsonb) as r",
                [id.TA, batchId, JSON.stringify(row(worker))],
              )
            ).rows[0],
            "r",
          ),
        ).code;
      }

      async function committed(worker: ImportedWorker) {
        const batchId = await validatingBatch();
        const staged = row(worker);
        const target = randomUUID();
        await db.query(
          "insert into private.import_rows (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash, code) values ($1, $2, 1, 'worker', $3, $4::jsonb, $5, null)",
          [
            id.TA,
            batchId,
            staged.external_id,
            JSON.stringify({ ...staged, id: target }),
            "0".repeat(64),
          ],
        );
        await db.query(
          "update private.import_batches set state = 'committing', phase = 'apply', digest = $2, expected = $3::jsonb where id = $1",
          [
            batchId,
            "0".repeat(64),
            JSON.stringify({
              counts: { worker: 1, fund: 0, donor: 0, gift: 0 },
              totals: {},
              created: 1,
              unchanged: 0,
            }),
          ],
        );

        return readRow(
          readColumn(
            (
              await db.query(
                "select private.import_create_person_or_fund($1, $2, 1) as r",
                [id.TA, batchId],
              )
            ).rows[0],
            "r",
          ),
        );
      }

      it("a pseudonym that shares no word with the legal name is imported and confirmed by the import, and is not listed", () =>
        inSavepoint(async () => {
          const worker = {
            legal_name: "Samira Haddad",
            alias: "Team Cedar",
            security_level: "restricted",
          } as const;

          await expect(validated(worker)).resolves.toBeNull();
          const answer = await committed(worker);
          await expect(
            confirmations(readText(answer.party_id)),
          ).resolves.toEqual([
            {
              alias_folded: "team cedar",
              source: "import",
              confirmed_by: null,
              assignment_id: null,
            },
          ]);
          await expect(warnings()).resolves.toEqual({});
        }));

      it("an alias made of the legal name's words is a problem in the row at validation and at commit, never an error, and imports nothing", () =>
        inSavepoint(async () => {
          for (const [legal_name, alias] of [
            ["Samira Nour Haddad", "Samira Haddad"],
            ["Samira Haddad", "Haddad, Samira"],
            ["Samira Haddad", "SAMIRA HADDAD"],
            ["★★", "★★"],
          ] as const) {
            const worker = {
              legal_name,
              alias,
              security_level: "high_risk",
            } as const;

            await expect(validated(worker)).resolves.toBe(
              "distinct_alias_required",
            );
            await inSavepoint(async () => {
              await expect(committed(worker)).resolves.toEqual({
                problem: "worker_alias_invalid",
              });
            });
          }

          await expect(
            validated({
              legal_name: "Samira Haddad",
              alias: null,
              security_level: "restricted",
            }),
          ).resolves.toBe("distinct_alias_required");
        }));

      it("an alias that shares one word with the legal name is imported as before, unconfirmed and listed", () =>
        inSavepoint(async () => {
          const worker = {
            legal_name: "Samira Haddad",
            alias: "Team Haddad",
            security_level: "restricted",
          } as const;

          await expect(validated(worker)).resolves.toBeNull();
          const answer = await committed(worker);
          await expect(
            confirmations(readText(answer.party_id)),
          ).resolves.toEqual([]);
          await expect(warnings()).resolves.toEqual({
            [readText(answer.target_id)]: ["display_name"],
          });
        }));

      it("a standard worker is imported with any alias and no confirmation", () =>
        inSavepoint(async () => {
          const worker = {
            legal_name: "Samira Haddad",
            alias: "Samira Haddad",
            security_level: "standard",
          } as const;

          await expect(validated(worker)).resolves.toBeNull();
          const answer = await committed(worker);
          await expect(
            confirmations(readText(answer.party_id)),
          ).resolves.toEqual([]);
        }));

      it("the seeded restricted worker is confirmed and not listed", () =>
        inSavepoint(async () => {
          const seeded = await db.query(
            `select p.public_alias, p.display_name, c.alias_folded,
                  (select sources from private.worker_alias_conflicts(p.tenant_id, array[p.id])) as conflicts
             from public.parties p
             left join private.worker_pseudonym_confirmations c on c.party_id = p.id
            where p.id = '22000000-0000-0000-0000-000000000004'`,
          );

          expect(seeded.rows).toEqual([
            {
              public_alias: "Field Team 4",
              display_name: "Field Team 4",
              alias_folded: "field team 4",
              conflicts: null,
            },
          ]);
        }));
    });

    describe("organizations and access", () => {
      it("another organization's names neither refuse nor allow an alias: its same-named worker, that worker's login, revision and fund are not read", () =>
        inSavepoint(async () => {
          const everywhere = {
            display: "Ines Duarte",
            profile: { full: "Ines Duarte" },
            revision: "Ines Duarte",
            fund: "Ines Duarte",
            legal: "Ines Duarte Santos",
          };

          const other = await addWorker(
            { ...everywhere, level: "restricted", alias: "The Boat Builder" },
            "TB",
          );

          const { party, worker } = await addWorker({ display: "Omar Khalid" });

          await expect(
            newBuild(party, { level: "restricted", alias: "Ines Duarte" }),
          ).resolves.toMatchObject(DONE);
          await expect(warnings()).resolves.toEqual({});

          const read = await db.query(
            "select distinct party_id from private.worker_known_names($1, $2::uuid[])",
            [id.TA, [party, other.party]],
          );

          expect(read.rows).toEqual([{ party_id: party }]);

          await db.query(
            "update public.parties set display_name = 'Ines Duarte' where id = $1",
            [party],
          );
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.parties set public_alias = 'Ines Duarte' where id = $1",
            [other.party],
          );
          await db.query("set local session_replication_role = origin");
          await expect(warnings()).resolves.toEqual({
            [worker]: ["display_name"],
          });
          await expect(warnings(adminB)).resolves.toEqual({
            [other.worker]: [
              "display_name",
              "fund",
              "legal_name",
              "profile",
              "profile_revision",
            ],
          });
        }));

      it("a person who works for two organizations: the login's names count in both, the other organization's staff name in neither", () =>
        inSavepoint(async () => {
          const here = await addWorker({ display: "Field label" });

          const there = await addWorker(
            { display: "Omar Khalid", profile: { full: "Ines Duarte" } },
            "TB",
          );

          await db.query(
            "update public.account_links set user_id = $2 where party_id = $1",
            [here.party, there.login],
          );
          await expect(
            newBuild(here.party, { level: "restricted", alias: "Ines Duarte" }),
          ).resolves.toMatchObject(KNOWN);
          await expect(
            newBuild(here.party, { level: "restricted", alias: "Omar Khalid" }),
          ).resolves.toMatchObject(DONE);
        }));

      it("another organization's administrator is told there is no such Party, and staff, missionaries and donors without the capability are refused by the commands and the list", () =>
        inSavepoint(async () => {
          const { party } = await addWorker({ display: "Ines Duarte" });

          await expect(
            act(
              adminB,
              "select public.restrict_worker_publication($1, $2, 'restricted', 'The Radio Worker', null, 'Safety review', false) as r",
              [id.TB, party],
            ),
          ).resolves.toMatchObject({ code: "P0002" });

          for (const [title, who] of Object.entries(withoutTheCapability)) {
            for (const [name, attempt] of [
              [
                "restrict",
                () =>
                  newBuild(
                    party,
                    { level: "restricted", alias: "The Radio Worker" },
                    false,
                    who,
                  ),
              ],
              [
                "create",
                () =>
                  act(
                    who,
                    "select public.create_worker($1, 'A', 'B', null, null, 'restricted', 'C', null, 'New worker', false) as r",
                    [id.TA],
                  ),
              ],
              [
                "list",
                () => act(who, "select * from public.worker_alias_warnings()"),
              ],
            ] as const) {
              const answer = await attempt();
              expect(answer.code, `${title}: ${name}`).toBe("42501");
            }
          }

          const elsewhere = await act(
            {
              sub: "UBS",
              headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mBS },
            },
            "select * from public.worker_alias_warnings()",
          );

          expect(
            elsewhere.code,
            "an administrator of B whose request names A",
          ).toBe("42501");
        }));

      it("the confirmations are private: row security is on and forced, no request role holds a privilege on them or on the private functions, and only signed-in callers may run the public ones", () =>
        inSavepoint(async () => {
          const table = await db.query(
            `select c.relrowsecurity, c.relforcerowsecurity,
                  array(select r from unnest(array['anon', 'authenticated', 'service_role']) r
                         where has_table_privilege(r, c.oid, 'select, insert, update, delete, truncate, references, trigger')) as held
             from pg_catalog.pg_class c
            where c.oid = 'private.worker_pseudonym_confirmations'::regclass`,
          );

          expect(table.rows).toEqual([
            { relrowsecurity: true, relforcerowsecurity: true, held: [] },
          ]);

          const functions = await db.query(
            `select f as fn,
                  array(select r from unnest(array['public', 'anon', 'authenticated', 'service_role']) r
                         where has_function_privilege(r, f::regprocedure, 'execute')) as roles
             from unnest($1::text[]) f`,
            [ADDED],
          );

          for (const { fn, roles } of readRows(functions.rows)) {
            expect({ fn, roles }).toEqual({
              fn,
              roles: readText(fn).startsWith("private.")
                ? []
                : ["authenticated"],
            });
          }
        }));
    });

    describe("the publish check", () => {
      it("withholds exactly the names it withheld before its sources moved into one function, for every organization at once and for one worker", () =>
        inSavepoint(async () => {
          const earlier =
            /CREATE OR REPLACE FUNCTION private\.withheld_folded_names_for_parties[\s\S]*?\nAS (\$\w*\$)[\s\S]*?\1;/.exec(
              readFileSync(PUBLISH_NAMES, "utf-8").replaceAll("\r\n", "\n"),
            )?.[0];

          if (earlier === undefined) {
            throw new Error("Expected the earlier function text");
          }

          await db.query(
            earlier.replace(
              "private.withheld_folded_names_for_parties",
              "private.withheld_before_the_move",
            ),
          );

          const names = {
            display: "Inés Duarte",
            legal: "Ines Maria Duarte Santos",
            profile: {
              full: "Ines M. Duarte",
              display: "Nessa Duarte",
              first: "Ines",
              last: "O'Duarte",
            },
            revision: "Ines of Porto",
            fund: "Ines Duarte Support Fund",
          };

          const parties: string[] = [];

          for (const known of [
            names,
            { ...names, level: "sensitive", alias: "The Radio Worker" },
            { ...names, level: "restricted", alias: "The Radio Worker" },
            {
              ...names,
              level: "high_risk",
              alias: "Inés Duarte",
              legal: "Unrelated Person",
            },
            {
              ...names,
              level: "restricted",
              alias: "Ines O'Duarte",
              legal: "Another Person",
            },
            {
              ...names,
              level: "standard",
              alias: "The Boat Builder",
              doNotPublish: true,
            },
            { ...names, level: "standard", doNotPublish: true },
            { display: "Mononym", level: "restricted", alias: "Two Words" },
          ] satisfies Known[]) {
            parties.push((await addWorker(known)).party);
            await addWorker(known, "TB");
          }

          const read = async (tenant: string, only: string[] | null) =>
            readRow(
              (
                await db.query(
                  `select private.withheld_before_the_move($1, $2::uuid[]) as earlier,
                          private.withheld_folded_names_for_parties($1, $2::uuid[]) as now`,
                  [tenant, only],
                )
              ).rows[0],
            );

          for (const tenant of [id.TA, id.TB]) {
            const { earlier: before, now } = await read(tenant, null);
            expect(now).toEqual(before);
            expect(now).not.toEqual([]);
          }

          for (const party of parties) {
            const { earlier: before, now } = await read(id.TA, [party]);
            expect(now).toEqual(before);
          }

          const none = await read(id.TA, []);
          expect(none.now).toEqual(none.earlier);
          expect(none.now).toEqual([]);
        }));

      it("the alias rule, the publish check and the fund names read the same list of names", () =>
        inSavepoint(async () => {
          const read = await db.query(
            `select p.oid::regprocedure::text as fn
             from pg_catalog.pg_proc p
            where p.prosrc like '%private.worker_known_names(%'
            order by p.oid::regprocedure::text collate "C"`,
          );

          expect(read.rows).toEqual([
            {
              fn: "private.withheld_folded_names_as_if(uuid,uuid[],uuid,text,text,boolean)",
            },
            { fn: "private.withheld_worker_names(uuid)" },
            { fn: "private.worker_alias_conflicts(uuid,uuid[])" },
          ]);
        }));
    });

    describe("the migration", () => {
      async function catalog(signatures: string[]) {
        return readRows(
          (
            await db.query(
              `select s as signature,
                      pg_catalog.pg_get_functiondef(to_regprocedure(s)) as definition,
                      pg_catalog.md5(p.prosrc) as body,
                      pg_catalog.pg_get_userbyid(p.proowner)::text as owner,
                      p.proacl::text as acl,
                      pg_catalog.obj_description(p.oid, 'pg_proc') as comment
                 from unnest($1::text[]) with ordinality as u(s, n)
                 left join pg_catalog.pg_proc p on p.oid = to_regprocedure(s)
                order by n`,
              [signatures],
            )
          ).rows,
        );
      }

      const committedCheck = () => {
        const text = readFileSync(FORWARD, "utf-8").replaceAll("\r\n", "\n");

        const lines =
          /^-- Recovery\.[\s\S]*?\n((?:-- {3}.*\n)+)/m.exec(text)?.[1] ?? "";

        return lines.replaceAll(/^-- {3}/gm, "");
      };

      it("down removes what it added and restores each replaced function byte for byte with its owner, grants and comment, up again gives the same functions, and the recovery check is true only while it is in force", () =>
        inSavepoint(async () => {
          const committed = async () =>
            readColumn((await db.query(committedCheck())).rows[0], "committed");

          const replaced = await catalog(REPLACED);
          const added = await catalog(ADDED);
          await expect(committed()).resolves.toBe(true);
          expect(replaced.map((row) => row.definition)).not.toContain(null);
          expect(added.map((row) => row.definition)).not.toContain(null);

          await db.query(afterDonorMoves.back);
          await db.query(migrationBody(LOGINS_VALID_ROLLBACK));
          await db.query(migrationBody(LOGINS_ROLLBACK));
          await db.query(migrationBody(JOINERS_ROLLBACK));
          await db.query(migrationBody(WRITER_ROLLBACK));
          await db.query(migrationBody(LATER_ROLLBACK));
          await db.query(migrationBody(ROLLBACK));
          await expect(committed()).resolves.toBe(false);

          const gone = await catalog(ADDED);
          expect(gone.map((row) => row.definition)).toEqual(
            ADDED.map(() => null),
          );
          await expect(
            db.query(
              "select to_regclass('private.worker_pseudonym_confirmations') as t",
            ),
          ).resolves.toMatchObject({ rows: [{ t: null }] });

          const restored = await catalog(REPLACED);

          expect(
            restored.map(({ signature, owner, acl, comment }) => ({
              signature,
              owner,
              acl,
              comment,
            })),
          ).toEqual(
            replaced.map(({ signature, owner, acl, comment }) => ({
              signature,
              owner,
              acl,
              comment,
            })),
          );
          expect(
            Object.fromEntries(
              restored.map((row) => [readText(row.signature), row.body]),
            ),
          ).toEqual(BODY_BEFORE);

          await db.query(migrationBody(FORWARD));
          await db.query(migrationBody(LATER_FORWARD));
          await db.query(migrationBody(WRITER_FORWARD));
          await db.query(migrationBody(JOINERS_FORWARD));
          await db.query(migrationBody(LOGINS_FORWARD));
          await db.query(migrationBody(LOGINS_VALID_FORWARD));
          await db.query(afterDonorMoves.forward);
          await expect(committed()).resolves.toBe(true);
          await expect(catalog(REPLACED)).resolves.toEqual(replaced);
          await expect(catalog(ADDED)).resolves.toEqual(added);
        }));

      it("a second run stops at its first statement when the restrict command is no longer the text it was written against", () =>
        inSavepoint(async () => {
          await expect(db.query(migrationBody(FORWARD))).rejects.toThrow(
            /unexpected definition/i,
          );
        }));
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: restricting a worker with an open gift keeps the order gift, then Party, then confirmation",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture | undefined;
    let admin: Staff;

    async function workerWithOpenGift() {
      if (!fx) {
        throw new Error("Expected the two-organization fixture");
      }

      const party = randomUUID();
      await db.query("BEGIN");
      await db.query(
        "insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source) values ($1, $2, 'The Radio Worker', 'The Radio Worker', 'standard', 'manual')",
        [party, fx.A.tenant],
      );
      await db.query(
        "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, 'Ines Duarte')",
        [party, fx.A.tenant],
      );

      const worker = readRowId(
        (
          await db.query(
            "insert into public.missionaries (tenant_id, legal_entity_id, party_id) values ($1, $2, $3) returning id",
            [fx.A.tenant, fx.A.entity, party],
          )
        ).rows[0],
      );

      const intake = await giftIntake(db, fx.A, {
        lines: [{ missionary: worker, amount: 2500 }],
      });

      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId)).id;
      await role(db, null);
      await db.query("COMMIT");

      return { party, worker, gift };
    }

    const confirmIn = (client: Client, party: string, level: string) =>
      asCaller(
        client,
        admin,
        "select public.restrict_worker_publication($1, $2, $3, 'The Radio Worker', null, 'Safety review', true) as r",
        [admin.tenant, party, level],
      );

    async function sessions(body: (a: Client, b: Client) => Promise<void>) {
      const a = new Client({ connectionString: ADMIN_URL });
      const b = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([a.connect(), b.connect()]);
        await body(a, b);
      } finally {
        await Promise.allSettled([a.end(), b.end()]);
      }
    }

    beforeAll(async () => {
      await db.connect();
      fx = await seedTwoTenants(db);
      admin = await staff(db, fx.A, "admin");
      await db.query("BEGIN");

      for (const statement of GUARD_TEST_REVOKES) {
        await db.query(statement);
      }

      await db.query("COMMIT");
    });

    afterAll(async () => {
      await db.query("ROLLBACK").catch(() => undefined);

      if (fx) {
        for (const table of [
          "private.worker_pseudonym_confirmations",
          "private.party_restricted",
        ]) {
          await db.query(`delete from ${table} where tenant_id = $1`, [
            fx.A.tenant,
          ]);
        }

        await removeTwoTenants(db, fx);
      }

      await db.end();
    });

    it("while another session holds the gift, a confirmed restriction waits for the gift without holding the Party, so that session can still take the Party", async () => {
      const { party, gift } = await workerWithOpenGift();

      await sessions(async (holder, restrictor) => {
        const waiting = await pidOf(restrictor);
        const holding = await pidOf(holder);
        await holder.query("BEGIN");
        await holder.query(
          "select id from public.staged_gifts where id = $1 for update",
          [gift],
        );
        await restrictor.query("BEGIN");
        const answer = confirmIn(restrictor, party, "restricted");

        await waitsOn(db, waiting, holding, 10_000);
        await expect(
          holder.query(
            "select id from public.parties where id = $1 for update nowait",
            [party],
          ),
        ).resolves.toMatchObject({ rowCount: 1 });
        await holder.query("COMMIT");
        await expect(answer).resolves.toMatchObject({ ok: true });
        await restrictor.query("COMMIT");
      });
    });

    it("two restrictions of one worker with an open gift finish one after the other, and the gift is held once", async () => {
      const { party, gift } = await workerWithOpenGift();

      await sessions(async (a, b) => {
        const run = async (client: Client, level: string) => {
          await client.query("BEGIN");
          const answer = await confirmIn(client, party, level);
          await client.query(answer.ok ? "COMMIT" : "ROLLBACK");

          return answer;
        };

        const answers = await Promise.all([
          run(a, "restricted"),
          run(b, "high_risk"),
        ]);

        const refusals = answers.filter((answer) => !answer.ok);
        expect(refusals.length).toBeLessThanOrEqual(1);

        for (const refusal of refusals) {
          expect(refusal).toMatchObject({
            code: "22023",
            message: "Lowering a level is lift_worker_restriction's",
          });
        }
      });

      const state = await db.query(
        `select p.security_level,
                (select count(*)::int from private.worker_pseudonym_confirmations c where c.party_id = p.id) as confirmations,
                (select count(*)::int from public.staged_gift_holds h where h.staged_gift_id = $2 and h.reason = 'restricted_worker' and h.resolved_at is null) as holds
           from public.parties p where p.id = $1`,
        [party, gift],
      );

      expect(state.rows).toEqual([
        { security_level: "high_risk", confirmations: 1, holds: 1 },
      ]);
    });
  },
);
