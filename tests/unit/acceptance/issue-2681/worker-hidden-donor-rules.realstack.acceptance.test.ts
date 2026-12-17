import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  requiredFixture,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest1-harness";
import type { Row, Side, Staff } from "./wp8a-rest1-harness";
import {
  readPostedLines,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

const MIGRATION =
  "supabase/migrations/20270200010000_al2681_worker_hidden_donor_rules.sql";

const FIGURES_HELPER = "private.worker_visible_donor_figures(uuid,uuid,uuid[])";
const VISIBLE_HELPER = "private.worker_visible_donor_ids(uuid,uuid[])";
const FOLLOWERS = "public.missionary_own_follower_requests()";
const PARTNERS = "public.missionary_own_partners(uuid[],integer,integer)";

const PAGE =
  "public.missionary_posted_lines_page(date,date,uuid,integer,integer)";

const READER = "public.missionary_posted_effective_lines(date)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const OWNER_AND_AUTHENTICATED =
  "{postgres=X/postgres,authenticated=X/postgres}";

const FOLLOWER_RESULT =
  "TABLE(id uuid, donor_id uuid, status text, access_level text, created_at timestamp with time zone, updated_at timestamp with time zone, donor_name text, donor_avatar_url text, donor_total_given bigint, donor_giving_preferences jsonb, donor_is_restricted_party boolean, donor_named_to_worker boolean)";

const FIGURES_RESULT =
  "TABLE(donor_id uuid, given_cents bigint, first_date date, last_date date, last_cents bigint)";

const READER_COLUMNS = [
  "tenant_id",
  "posted_gift_id",
  "donation_id",
  "fund_id",
  "missionary_id",
  "legal_entity_id",
  "donor_id",
  "is_anonymous",
  "gift_date",
  "currency",
  "effective_amount_cents",
  "fee_cover_amount_cents",
  "recorded_outside_asym",
  "posted_at",
];

const READER_DIGEST = "65a9c755ffc3b4b40a9c4bd2c9e7ebab";

const BASE_CATALOG = [
  {
    signature: "missionary_own_follower_requests()",
    digest: "81be98a6cddb6189b44e20ed657fa76d",
    owner: "postgres",
    config: ['search_path=""'],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
  {
    signature: "missionary_own_partners(uuid[],integer,integer)",
    digest: "da1064a0c10e75ef6d09171ce06f3e0a",
    owner: "postgres",
    config: ['search_path=""'],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
  {
    signature: "missionary_posted_lines_page(date,date,uuid,integer,integer)",
    digest: "43f3b0785f6f0b7124853bae08f94efa",
    owner: "postgres",
    config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
];

const migration = () => readFileSync(MIGRATION, "utf-8");

const upBody = () => {
  const sql = migration();

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downBody = () =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migration())?.[1]
    ?.replaceAll(/^-- ?/gm, "");

type Allocation = {
  fund?: string;
  worker?: string;
  fee?: boolean;
  amount: number;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 worker hidden-donor rules: page labels, partner rows by id and the follower figure",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function readAs(who: Staff, sql: string, params: unknown[] = []) {
      const res = await asCaller(db, who, sql, params);
      expect(res.ok, res.message).toBe(true);

      return res.rows;
    }

    async function member(side: Side, kind: "donor" | "missionary") {
      const actor = await person(db, side, {
        link: true,
        donor: kind === "donor",
        worker: kind === "missionary",
      });

      const { rows } = await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
        [side.tenant, actor.user, kind],
      );

      return {
        ...actor,
        tenant: side.tenant,
        assignment: readRowId(rows[0]),
        worker: actor.worker ?? "",
      };
    }

    async function partner(
      side: Side,
      options: {
        worker?: string | null;
        named?: boolean;
        restricted?: boolean;
        name?: string;
      } = {},
    ) {
      const giver = await person(db, side, {
        donor: true,
        donorName: options.name ?? "Partner",
      });

      await role(db, null);
      await db.query(
        `UPDATE public.donors
            SET ministry_assignment_id = $2,
                giving_preferences = $3::jsonb,
                avatar_url = $4
          WHERE id = $1`,
        [
          giver.donor,
          options.worker ?? null,
          JSON.stringify(
            options.named === false
              ? {}
              : { defaultAnonymousToRecipient: false },
          ),
          `https://avatars.test/${giver.donor}.png`,
        ],
      );

      if (options.restricted) {
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted',
                  security_level_source = 'manual',
                  public_alias = 'Protected Supporter'
            WHERE id = $1`,
          [giver.party],
        );
      }

      return readText(giver.donor);
    }

    async function workerForUser(
      side: Side,
      userId: Staff["user"],
      label: string,
    ): Promise<Staff & { worker: string }> {
      await role(db, null);
      const partyId = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [partyId, side.tenant, label],
      );
      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
        [side.tenant, userId, partyId],
      );

      const workerId = readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id, profile_id)
           VALUES ($1, $2, $3, NULL) RETURNING id`,
            [side.tenant, partyId, side.entity],
          )
        ).rows[0],
      );

      const assignmentId = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
           VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [side.tenant, userId],
          )
        ).rows[0],
      );

      return {
        user: userId,
        tenant: side.tenant,
        assignment: assignmentId,
        worker: workerId,
      };
    }

    async function crew(A: Side, B: Side) {
      const first = await member(A, "missionary");
      const second = await member(A, "missionary");
      const login = randomUUID();
      await role(db, null);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [login, uniqueEmail("two-org-worker")],
      );

      const inA = await workerForUser(A, login, "Worker in A");
      const inB = await workerForUser(B, login, "Worker in B");

      return { first, second, inA, inB };
    }

    async function createFund(side: Side, name: string, worker: string | null) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds(tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, name, worker],
          )
        ).rows[0],
      );
    }

    async function post(
      side: Side,
      donor: string,
      allocations: Allocation[],
      options: { day: number; anonymous?: boolean },
    ) {
      const id = randomUUID();
      const amount = allocations.reduce((sum, a) => sum + a.amount, 0);

      const fee = allocations
        .filter((a) => a.fee)
        .reduce((sum, a) => sum + a.amount, 0);

      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,
           posted_by_mode,is_anonymous)
         VALUES($1,$2,$1::uuid::text,'manual',$3,$4,$5,$6,'usd',current_date-$7::int,
           'issuer_tax_id_missing','issuer_tax_id_missing','human',$8)`,
        [
          id,
          side.tenant,
          donor,
          side.entity,
          amount,
          fee,
          options.day,
          options.anonymous ?? false,
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,missionary_id,amount,is_fee_cover)
         SELECT $1,$2,$3,'usd',a.n,a.fund,a.worker,a.amount,a.fee
           FROM jsonb_to_recordset($4::jsonb) AS a(n integer,fund uuid,worker uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          side.entity,
          JSON.stringify(
            allocations.map((a, i) => ({
              n: i + 1,
              fund: a.worker ? null : (a.fund ?? side.fund),
              worker: a.worker ?? null,
              amount: a.amount,
              fee: a.fee ?? false,
            })),
          ),
        ],
      );

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return {
        id,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id),
      };
    }

    async function entry(
      side: Side,
      gift: string,
      line: string,
      cents: number,
    ) {
      clock += 1;
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,'usd',$5,$6,gen_random_uuid()::text,
           now()+make_interval(secs=>$7),now()+make_interval(secs=>$7))`,
        [
          side.tenant,
          gift,
          line,
          side.entity,
          cents < 0 ? "refund_reversal" : "refund_reinstatement",
          cents,
          clock,
        ],
      );
    }

    async function successor(
      side: Side,
      gift: string,
      line: string,
      actor: Staff,
      change:
        | { action: "fund_correction"; from: string; to: string }
        | { action: "designation_correction"; designation: string },
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,designation,reason,actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('03',32),'hex'),$3,$4::uuid,$5::uuid,$6::uuid,$7,
           'Worker hidden-donor rules test fixture',$8::uuid,$9::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [
          side.tenant,
          gift,
          change.action,
          line,
          change.action === "fund_correction" ? change.from : null,
          change.action === "fund_correction" ? change.to : null,
          change.action === "designation_correction"
            ? change.designation
            : null,
          actor.user,
          actor.assignment,
        ],
      );
    }

    async function legacyGift(
      side: Side,
      donor: string,
      worker: string,
      options: { amount?: number; anonymous?: boolean } = {},
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, is_anonymous, gift_date)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'usd', 'completed', 'legacy_header', $6, current_date - 3)`,
        [
          side.tenant,
          donor,
          worker,
          side.fund,
          options.amount ?? 5000,
          options.anonymous ?? null,
        ],
      );
    }

    async function pledge(side: Side, donor: string, worker: string) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.donor_pledges (id, tenant_id, donor_id, missionary_id, fund_id, amount, frequency, status, currency)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 2500, 'monthly', 'active', 'usd')`,
        [side.tenant, donor, worker, side.fund],
      );
    }

    async function request(
      side: Side,
      donor: string,
      worker: string,
      createdAt: string,
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.follower_requests (tenant_id, donor_id, ministry_assignment_id, status, access_level, created_at, updated_at)
           VALUES ($1, $2, $3, 'pending', 'view', $4::timestamptz, $4::timestamptz + interval '1 hour')
           RETURNING id`,
            [side.tenant, donor, worker, createdAt],
          )
        ).rows[0],
      );
    }

    async function day(n: number) {
      return readText(
        readRow(
          (await db.query("SELECT (current_date - $1::int)::text AS d", [n]))
            .rows[0],
        ).d,
      );
    }

    async function followers(who: Staff) {
      const rows = await readAs(
        who,
        `SELECT id, donor_id, status, access_level, created_at::text AS created_at, updated_at::text AS updated_at,
                donor_name, donor_avatar_url, donor_total_given::text AS donor_total_given,
                donor_giving_preferences, donor_is_restricted_party, donor_named_to_worker
           FROM public.missionary_own_follower_requests()`,
      );

      return rows;
    }

    async function totals(who: Staff) {
      return new Map(
        (await followers(who)).map((row) => [
          readRowId(row),
          readText(row.donor_total_given),
        ]),
      );
    }

    async function byId(who: Staff, donorIds: string[]) {
      const rows = await readAs(
        who,
        "SELECT * FROM public.missionary_own_partners($1::uuid[])",
        [donorIds],
      );

      return new Map(rows.map((row) => [readRowId(row), row]));
    }

    async function page(who: Staff) {
      return await readAs(
        who,
        "SELECT * FROM public.missionary_posted_lines_page(NULL,NULL,NULL,NULL,1000)",
      );
    }

    async function columnsOf(who: Staff, sql: string) {
      const rows = await readAs(
        who,
        `SELECT t.* FROM (VALUES (1)) AS v(x) LEFT JOIN LATERAL (${sql} LIMIT 0) AS t ON TRUE`,
      );

      return Object.keys(readRow(rows[0]));
    }

    const without = (row: Row | undefined, keys: string[]) =>
      Object.fromEntries(
        Object.entries(row ?? {}).filter(([key]) => !keys.includes(key)),
      );

    const shell = (id: string, tenant: string) => ({
      id,
      tenant_id: tenant,
      named_to_worker: false,
    });

    const nonNull = (row: Row | undefined) =>
      Object.fromEntries(
        Object.entries(row ?? {}).filter(([, value]) => value !== null),
      );

    async function downToBase() {
      await role(db, null);
      await db.query(requiredFixture(downBody()));
    }

    it("registers the figure helper owner-only with one overload, keeps every replaced function's signature, shape, marks, settings and grants, and leaves the line reader as it was", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature,
                  pg_get_userbyid(p.proowner) AS owner,
                  l.lanname,
                  p.provolatile AS volatility,
                  p.proparallel AS parallel,
                  p.prosecdef AS definer,
                  p.proconfig AS config,
                  p.proacl::text AS acl,
                  pg_get_function_arguments(p.oid) AS args,
                  pg_get_function_result(p.oid) AS result
             FROM pg_proc AS p
             JOIN pg_language AS l ON l.oid = p.prolang
            WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2)])
            ORDER BY 1`,
          [FIGURES_HELPER, FOLLOWERS],
        );

        expect(rows).toEqual([
          {
            signature: "missionary_own_follower_requests()",
            owner: "postgres",
            lanname: "plpgsql",
            volatility: "s",
            parallel: "u",
            definer: true,
            config: ['search_path=""'],
            acl: OWNER_AND_AUTHENTICATED,
            args: "",
            result: FOLLOWER_RESULT,
          },
          {
            signature: "private.worker_visible_donor_figures(uuid,uuid,uuid[])",
            owner: "postgres",
            lanname: "sql",
            volatility: "s",
            parallel: "u",
            definer: false,
            config: ['search_path=""'],
            acl: "{postgres=X/postgres}",
            args: "p_tenant_id uuid, p_worker_id uuid, p_donor_ids uuid[]",
            result: FIGURES_RESULT,
          },
        ]);

        const marks = await db.query(
          `SELECT p.oid::regprocedure::text AS signature,
                  pg_get_userbyid(p.proowner) AS owner,
                  p.provolatile AS volatility,
                  p.proparallel AS parallel,
                  p.prosecdef AS definer,
                  p.proconfig AS config,
                  p.proacl::text AS acl
             FROM pg_proc AS p
            WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2)])
            ORDER BY 1`,
          [PARTNERS, PAGE],
        );

        expect(marks.rows).toEqual(
          BASE_CATALOG.slice(1).map(({ digest: _digest, ...rest }) => rest),
        );

        const reader = await db.query(
          `SELECT md5(pg_get_functiondef(p.oid)) AS digest FROM pg_proc AS p WHERE p.oid = to_regprocedure($1)`,
          [READER],
        );

        expect(reader.rows).toEqual([{ digest: READER_DIGEST }]);

        for (const [schema, name] of [
          ["public", "missionary_own_follower_requests"],
          ["public", "missionary_own_partners"],
          ["public", "missionary_posted_lines_page"],
          ["private", "worker_visible_donor_figures"],
          ["private", "worker_visible_donor_ids"],
        ] as const) {
          const { rows: counted } = await db.query(
            "SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = $1::regnamespace AND proname = $2",
            [schema, name],
          );

          expect(
            readRow(counted[0]).n,
            `${schema}.${name} has one overload`,
          ).toBe(1);
        }

        expect(
          readRow(
            (
              await db.query("SELECT to_regprocedure($1) IS NOT NULL AS ok", [
                VISIBLE_HELPER,
              ])
            ).rows[0],
          ).ok,
        ).toBe(true);

        const { A } = await seedTwoTenants(db);
        const field = await member(A, "missionary");

        await expect(
          columnsOf(
            field,
            "SELECT * FROM public.missionary_own_follower_requests()",
          ),
        ).resolves.toEqual(
          FOLLOWER_RESULT.slice("TABLE(".length, -1)
            .split(", ")
            .map((column) => column.split(" ")[0]),
        );
        await expect(
          columnsOf(
            field,
            "SELECT * FROM public.missionary_posted_effective_lines()",
          ),
        ).resolves.toEqual(READER_COLUMNS);

        for (const dbRole of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, dbRole);

          const refused = await attempt(
            db,
            "SELECT * FROM private.worker_visible_donor_figures($1::uuid, $2::uuid, $3::uuid[])",
            [A.tenant, field.worker, [randomUUID()]],
          );

          await role(db, null);
          expect(refused, dbRole).toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("gives the staff-written designation label on the worker page only where the donor id is given: a visible donor's corrected line keeps it, an anonymous gift's and a restricted donor's corrected lines and an uncorrected line give NULL, for two workers in one organization and one login in two", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const { first, second, inA, inB } = await crew(A, B);
        const shown = await partner(A, { name: "Shown" });
        const restricted = await partner(A, { restricted: true });

        const visible = await post(
          A,
          shown,
          [{ worker: first.worker, amount: 1000 }],
          { day: 1 },
        );

        const anonymous = await post(
          A,
          shown,
          [{ worker: first.worker, amount: 900 }],
          { day: 2, anonymous: true },
        );

        const hidden = await post(
          A,
          restricted,
          [{ worker: first.worker, amount: 800 }],
          { day: 3 },
        );

        const plain = await post(
          A,
          shown,
          [{ worker: first.worker, amount: 700 }],
          { day: 4 },
        );

        const secondGift = await post(
          A,
          shown,
          [{ worker: second.worker, amount: 600 }],
          { day: 1 },
        );

        for (const [gift, label] of [
          [visible, "Visible label"],
          [anonymous, "Anonymous gift label"],
          [hidden, "Restricted donor label"],
          [secondGift, "Second worker label"],
        ] as const) {
          await successor(A, gift.id, requiredFixture(gift.lines[0]), finance, {
            action: "designation_correction",
            designation: label,
          });
        }

        const labels = (rows: Row[]) =>
          new Map(
            rows.map((row) => [
              readText(row.posted_gift_id),
              [row.donor_id, row.designation],
            ]),
          );

        const firstPage = await page(first);
        expect(labels(firstPage)).toEqual(
          new Map([
            [visible.id, [shown, "Visible label"]],
            [anonymous.id, [null, null]],
            [hidden.id, [null, null]],
            [plain.id, [shown, null]],
          ]),
        );
        expect(labels(await page(second))).toEqual(
          new Map([[secondGift.id, [shown, "Second worker label"]]]),
        );

        const lines = await readAs(
          first,
          "SELECT * FROM public.missionary_posted_effective_lines()",
        );

        expect(lines).toHaveLength(4);
        expect(Object.keys(readRow(lines[0]))).toEqual(READER_COLUMNS);
        expect(
          new Map(
            lines.map((row) => [readText(row.posted_gift_id), row.donor_id]),
          ),
        ).toEqual(
          new Map(
            firstPage.map((row) => [
              readText(row.posted_gift_id),
              row.donor_id,
            ]),
          ),
        );

        await db.query("SAVEPOINT base_page");
        await downToBase();

        const basePage = await page(first);

        const baseLines = await readAs(
          first,
          "SELECT * FROM public.missionary_posted_effective_lines()",
        );

        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT base_page");
        await db.query("RELEASE SAVEPOINT base_page");

        expect(lines).toEqual(baseLines);
        expect(labels(basePage).get(anonymous.id)).toEqual([
          null,
          "Anonymous gift label",
        ]);
        expect(firstPage.map((row) => without(row, ["designation"]))).toEqual(
          basePage.map((row) => without(row, ["designation"])),
        );

        const partnerA = await partner(A, { name: "In A" });
        const partnerB = await partner(B, { name: "In B" });

        const giftA = await post(
          A,
          partnerA,
          [{ worker: inA.worker, amount: 2100 }],
          { day: 1 },
        );

        const giftB = await post(
          B,
          partnerB,
          [{ worker: inB.worker, amount: 4300 }],
          { day: 1 },
        );

        await successor(A, giftA.id, requiredFixture(giftA.lines[0]), finance, {
          action: "designation_correction",
          designation: "Label in A",
        });
        await successor(
          B,
          giftB.id,
          requiredFixture(giftB.lines[0]),
          financeB,
          {
            action: "designation_correction",
            designation: "Label in B",
          },
        );

        expect(labels(await page(inA))).toEqual(
          new Map([[giftA.id, [partnerA, "Label in A"]]]),
        );
        expect(labels(await page(inB))).toEqual(
          new Map([[giftB.id, [partnerB, "Label in B"]]]),
        );
      }));

    it("returns a donor outside the worker's ministry by id through an old gift or a pledge only when the donor is visible and the old gift is not anonymous; an own partner keeps its row", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { first, second, inA, inB } = await crew(A, B);
        const w = first.worker;

        const restrictedLegacy = await partner(A, { restricted: true });
        const restrictedPledge = await partner(A, { restricted: true });
        const restrictedPosted = await partner(A, { restricted: true });
        const anonymousLegacy = await partner(A, { name: "Anon legacy" });
        const anonymousPosted = await partner(A, { name: "Anon posted" });
        const visibleLegacy = await partner(A, { name: "Legacy" });
        const visiblePledge = await partner(A, { name: "Pledge" });
        const visiblePosted = await partner(A, { name: "Posted" });

        const ownRestricted = await partner(A, {
          worker: w,
          restricted: true,
        });

        await legacyGift(A, restrictedLegacy, w);
        await pledge(A, restrictedPledge, w);
        await post(A, restrictedPosted, [{ worker: w, amount: 800 }], {
          day: 1,
        });
        await post(A, anonymousPosted, [{ worker: w, amount: 900 }], {
          day: 1,
          anonymous: true,
        });
        await legacyGift(A, visibleLegacy, w);
        await pledge(A, visiblePledge, w);
        await post(A, visiblePosted, [{ worker: w, amount: 1100 }], {
          day: 1,
        });
        await legacyGift(A, ownRestricted, w);

        const asked = [
          restrictedLegacy,
          restrictedPledge,
          restrictedPosted,
          anonymousLegacy,
          anonymousPosted,
          visibleLegacy,
          visiblePledge,
          visiblePosted,
          ownRestricted,
        ];

        const kept = [
          visibleLegacy,
          visiblePledge,
          visiblePosted,
          ownRestricted,
        ];

        const rows = await byId(first, asked);
        expect([...rows.keys()].sort()).toEqual([...kept].sort());

        for (const masked of [visibleLegacy, visiblePledge, visiblePosted]) {
          expect(
            nonNull(rows.get(masked)),
            "a visible donor outside the ministry keeps a masked row: id, organization and named_to_worker false, every other column NULL",
          ).toEqual(shell(masked, A.tenant));
        }

        expect(rows.get(ownRestricted)).toMatchObject({
          name: null,
          total_given: "0",
          named_to_worker: false,
          donor_is_restricted_party: null,
        });

        await db.query("SAVEPOINT anonymous_legacy");
        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );
        await legacyGift(A, anonymousLegacy, w, { anonymous: true });

        const withAnonymousLegacy = await byId(first, asked);
        await downToBase();

        const base = await byId(first, asked);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT anonymous_legacy");
        await db.query("RELEASE SAVEPOINT anonymous_legacy");

        expect(
          withAnonymousLegacy.has(anonymousLegacy),
          "an old donation marked anonymous gives its donor no row by id",
        ).toBe(false);
        expect([...withAnonymousLegacy.keys()].sort()).toEqual(
          [...kept].sort(),
        );
        expect(
          [...base.keys()].sort(),
          "the base returned a shell for the restricted donors with an old gift or a pledge and for the anonymous old gift",
        ).toEqual(
          [...kept, restrictedLegacy, restrictedPledge, anonymousLegacy].sort(),
        );

        for (const shown of kept) {
          expect(rows.get(shown), shown).toEqual(base.get(shown));
        }

        expect((await byId(second, asked)).size).toBe(0);

        const partnerB = await partner(B, { name: "In B" });
        const restrictedB = await partner(B, { restricted: true });
        await legacyGift(B, partnerB, inB.worker);
        await legacyGift(B, restrictedB, inB.worker);
        await legacyGift(A, visibleLegacy, inA.worker);

        const fromB = await byId(inB, [partnerB, restrictedB, visibleLegacy]);
        expect([...fromB.keys()]).toEqual([partnerB]);
        expect(nonNull(fromB.get(partnerB))).toEqual(shell(partnerB, B.tenant));

        const fromA = await byId(inA, [partnerB, restrictedB, visibleLegacy]);
        expect([...fromA.keys()]).toEqual([visibleLegacy]);
        expect(nonNull(fromA.get(visibleLegacy))).toEqual(
          shell(visibleLegacy, A.tenant),
        );
      }));

    it("the figure helper returns figures only for a visible donor of the given organization and worker, and no row for a null organization, worker or list, a missing, restricted or other organization's donor, or an anonymous-only giver", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { first, second } = await crew(A, B);
        const fee = await feeFund(db, A);
        const shown = await partner(A, { name: "Shown" });
        const restricted = await partner(A, { restricted: true });
        const anonymousOnly = await partner(A, { name: "Anon" });
        const otherOrg = await partner(B, { name: "Other organization" });
        const missing = randomUUID();

        await post(
          A,
          shown,
          [
            { worker: first.worker, amount: 10_000 },
            { fund: fee, fee: true, amount: 300 },
          ],
          { day: 2 },
        );
        await post(A, shown, [{ worker: second.worker, amount: 4400 }], {
          day: 1,
        });
        await post(A, restricted, [{ worker: first.worker, amount: 6500 }], {
          day: 1,
        });
        await post(A, anonymousOnly, [{ worker: first.worker, amount: 900 }], {
          day: 1,
          anonymous: true,
        });

        const call = async (
          tenant: string | null,
          worker: string | null,
          ids: (string | null)[] | null,
        ) => {
          await role(db, null);

          return readRows(
            (
              await db.query(
                `SELECT donor_id, given_cents::text AS given_cents, first_date::text AS first_date,
                      last_date::text AS last_date, last_cents::text AS last_cents
                 FROM private.worker_visible_donor_figures($1::uuid, $2::uuid, $3::uuid[])
                ORDER BY donor_id`,
                [tenant, worker, ids],
              )
            ).rows,
          );
        };

        const everyone = [
          shown,
          restricted,
          anonymousOnly,
          otherOrg,
          missing,
          null,
          shown,
        ];

        const two = await day(2);
        await expect(call(A.tenant, first.worker, everyone)).resolves.toEqual([
          {
            donor_id: shown,
            given_cents: "10000",
            first_date: two,
            last_date: two,
            last_cents: "10000",
          },
        ]);
        await expect(
          call(A.tenant, second.worker, everyone),
        ).resolves.toMatchObject([{ donor_id: shown, given_cents: "4400" }]);
        await expect(call(null, first.worker, everyone)).resolves.toEqual([]);
        await expect(
          call(A.tenant, null, everyone),
          "a null worker never widens to the organization's lines",
        ).resolves.toEqual([]);
        await expect(call(A.tenant, first.worker, null)).resolves.toEqual([]);
        await expect(call(A.tenant, first.worker, [])).resolves.toEqual([]);
        await expect(
          call(A.tenant, first.worker, [
            restricted,
            anonymousOnly,
            otherOrg,
            missing,
          ]),
        ).resolves.toEqual([]);
        await expect(call(B.tenant, first.worker, everyone)).resolves.toEqual(
          [],
        );
      }));

    it("gives a visible requester's designated posted figure to this worker, own partner or not: 100.00 with a 3.00 fee gives 10000, a zero-fee control, partial reversal of each part, full reversal and reinstatement; no gift gives 0", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { first } = await crew(A, B);
        const fee = await feeFund(db, A);
        const own = await partner(A, { worker: first.worker, name: "Own" });
        const outside = await partner(A, { name: "Outside" });
        const zero = await partner(A, { name: "Zero" });
        const none = await partner(A, { name: "None" });

        const gifts = [];

        for (const giver of [own, outside]) {
          gifts.push(
            await post(
              A,
              giver,
              [
                { worker: first.worker, amount: 10_000 },
                { fund: fee, fee: true, amount: 300 },
              ],
              { day: 1 },
            ),
          );
        }

        const zeroGift = await post(
          A,
          zero,
          [{ worker: first.worker, amount: 10_000 }],
          { day: 2 },
        );

        const requests = {
          own: await request(A, own, first.worker, "2026-12-01T00:00:00Z"),
          outside: await request(
            A,
            outside,
            first.worker,
            "2026-12-02T00:00:00Z",
          ),
          zero: await request(A, zero, first.worker, "2026-12-03T00:00:00Z"),
          none: await request(A, none, first.worker, "2026-12-04T00:00:00Z"),
        };

        const pick = async () => {
          const t = await totals(first);

          return [
            t.get(requests.own),
            t.get(requests.outside),
            t.get(requests.zero),
            t.get(requests.none),
          ];
        };

        await expect(pick()).resolves.toEqual(["10000", "10000", "10000", "0"]);

        for (const gift of gifts) {
          await entry(A, gift.id, requiredFixture(gift.lines[1]), -100);
        }

        await expect(
          pick(),
          "a reversal of the donor-paid fee leaves the designated figure",
        ).resolves.toEqual(["10000", "10000", "10000", "0"]);

        for (const gift of gifts) {
          await entry(A, gift.id, requiredFixture(gift.lines[0]), -2500);
        }

        await expect(pick()).resolves.toEqual(["7500", "7500", "10000", "0"]);

        for (const gift of gifts) {
          await entry(A, gift.id, requiredFixture(gift.lines[0]), -7500);
          await entry(A, gift.id, requiredFixture(gift.lines[1]), -200);
        }

        await entry(
          A,
          zeroGift.id,
          requiredFixture(zeroGift.lines[0]),
          -10_000,
        );
        await expect(pick()).resolves.toEqual(["0", "0", "0", "0"]);

        for (const gift of gifts) {
          await entry(A, gift.id, requiredFixture(gift.lines[0]), 10_000);
          await entry(A, gift.id, requiredFixture(gift.lines[1]), 300);
        }

        await expect(pick()).resolves.toEqual(["10000", "10000", "0", "0"]);
      }));

    it("counts a requester's line only while its current target is this worker: corrected out it leaves, corrected back it returns, corrected in it counts", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const { first } = await crew(A, B);
        const workerFund = await createFund(A, "Worker fund", first.worker);
        const otherFund = await createFund(A, "Other fund", null);
        const own = await partner(A, { worker: first.worker, name: "Own" });
        const outside = await partner(A, { name: "Outside" });
        const moves = [];
        const comesIn = [];

        for (const giver of [own, outside]) {
          await post(A, giver, [{ fund: workerFund, amount: 1500 }], {
            day: 5,
          });
          moves.push(
            await post(A, giver, [{ fund: workerFund, amount: 2200 }], {
              day: 2,
            }),
          );
          comesIn.push(
            await post(A, giver, [{ fund: otherFund, amount: 700 }], {
              day: 1,
            }),
          );
        }

        const asked = [
          await request(A, own, first.worker, "2026-12-01T00:00:00Z"),
          await request(A, outside, first.worker, "2026-12-02T00:00:00Z"),
        ];

        const pick = async () => {
          const t = await totals(first);

          return asked.map((id) => t.get(id));
        };

        await expect(pick()).resolves.toEqual(["3700", "3700"]);

        for (const gift of moves) {
          await successor(A, gift.id, requiredFixture(gift.lines[0]), finance, {
            action: "fund_correction",
            from: workerFund,
            to: otherFund,
          });
        }

        await expect(pick()).resolves.toEqual(["1500", "1500"]);

        for (const gift of moves) {
          await successor(A, gift.id, requiredFixture(gift.lines[0]), finance, {
            action: "fund_correction",
            from: otherFund,
            to: workerFund,
          });
        }

        await expect(pick()).resolves.toEqual(["3700", "3700"]);

        for (const gift of comesIn) {
          await successor(A, gift.id, requiredFixture(gift.lines[0]), finance, {
            action: "fund_correction",
            from: otherFund,
            to: workerFund,
          });
        }

        await expect(pick()).resolves.toEqual(["4400", "4400"]);
      }));

    it("gives a hidden requester the figure of one with no gift: a restricted requester's row equals a non-giving withheld requester's, an anonymous-only giver reads like a non-giver of the same naming, a preference-withheld giver keeps the figure, and old donations no longer count", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { first } = await crew(A, B);
        const w = first.worker;
        const restrictedGiver = await partner(A, { restricted: true });
        const withheldNone = await partner(A, { named: false });
        const withheldAnonymous = await partner(A, { named: false });
        const withheldGiver = await partner(A, { named: false });
        const namedNone = await partner(A, { name: "Named none" });
        const namedAnonymous = await partner(A, { name: "Named anon" });
        const legacyOnly = await partner(A, { name: "Legacy only" });

        await post(A, restrictedGiver, [{ worker: w, amount: 6500 }], {
          day: 1,
        });
        await legacyGift(A, restrictedGiver, w);
        await post(A, withheldAnonymous, [{ worker: w, amount: 900 }], {
          day: 1,
          anonymous: true,
        });
        await post(A, namedAnonymous, [{ worker: w, amount: 800 }], {
          day: 1,
          anonymous: true,
        });
        await post(A, withheldGiver, [{ worker: w, amount: 2500 }], {
          day: 1,
        });
        await legacyGift(A, legacyOnly, w, { amount: 5000 });

        const at = "2026-12-05T00:00:00Z";

        const id = {
          restrictedGiver: await request(A, restrictedGiver, w, at),
          withheldNone: await request(A, withheldNone, w, at),
          withheldAnonymous: await request(A, withheldAnonymous, w, at),
          withheldGiver: await request(
            A,
            withheldGiver,
            w,
            "2026-12-06T00:00:00Z",
          ),
          namedNone: await request(A, namedNone, w, "2026-12-04T00:00:00Z"),
          namedAnonymous: await request(
            A,
            namedAnonymous,
            w,
            "2026-12-03T00:00:00Z",
          ),
          legacyOnly: await request(A, legacyOnly, w, "2026-12-07T00:00:00Z"),
        };

        const rows = await followers(first);

        const get = (requestId: string) =>
          rows.find((row) => row.id === requestId);

        const stamps = ["id", "created_at", "updated_at"];

        const identity = [
          ...stamps,
          "donor_id",
          "donor_name",
          "donor_avatar_url",
        ];

        expect(
          get(id.restrictedGiver),
          "a restricted requester gets 0: the figure counts only gift lines the worker may read with the donor id",
        ).toMatchObject({
          donor_total_given: "0",
          donor_named_to_worker: false,
        });
        expect(without(get(id.restrictedGiver), stamps)).toEqual(
          without(get(id.withheldNone), stamps),
        );
        expect(without(get(id.withheldAnonymous), stamps)).toEqual(
          without(get(id.withheldNone), stamps),
        );
        expect(without(get(id.namedAnonymous), identity)).toEqual(
          without(get(id.namedNone), identity),
        );
        expect(get(id.namedAnonymous)).toMatchObject({
          donor_id: namedAnonymous,
          donor_total_given: "0",
          donor_named_to_worker: true,
        });
        expect(
          get(id.withheldGiver),
          "a requester who is not restricted and withholds their name by preference keeps the figure of their non-anonymous posted gift, as the partner reader does, while the name stays withheld",
        ).toMatchObject({
          donor_id: null,
          donor_name: null,
          donor_total_given: "2500",
          donor_named_to_worker: false,
        });
        expect(
          get(id.legacyOnly),
          "the follower figure reads the posted ledger only: a requester whose only gift is an old donation row gives 0",
        ).toMatchObject({
          donor_id: legacyOnly,
          donor_total_given: "0",
          donor_named_to_worker: true,
        });

        const expectedOrder = [...rows]
          .map((row) => [readText(row.created_at), readRowId(row)] as const)
          .sort(([a, x], [b, y]) => {
            if (a === b) {
              return x < y ? -1 : 1;
            }

            return a < b ? 1 : -1;
          })
          .map(([, requestId]) => requestId);

        expect(rows.map((row) => row.id)).toEqual(expectedOrder);
        expect(rows).toHaveLength(7);

        await db.query("SAVEPOINT base_followers");
        await downToBase();

        const base = await followers(first);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT base_followers");
        await db.query("RELEASE SAVEPOINT base_followers");

        expect(
          base.find((row) => row.id === id.legacyOnly)?.donor_total_given,
          "the base counted the old donation",
        ).toBe("5000");
        expect(base.map((row) => without(row, ["donor_total_given"]))).toEqual(
          rows.map((row) => without(row, ["donor_total_given"])),
        );
      }));

    it("scopes the follower figure to the caller's worker and organization and refuses anon, service_role, a donor, staff with no worker and a revoked worker with 42501", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const { first, second, inA, inB } = await crew(A, B);
        const shared = await partner(A, { name: "Shared" });

        await post(A, shared, [{ worker: first.worker, amount: 1200 }], {
          day: 1,
        });
        await post(A, shared, [{ worker: second.worker, amount: 3400 }], {
          day: 2,
        });

        const toFirst = await request(
          A,
          shared,
          first.worker,
          "2026-12-01T00:00:00Z",
        );

        const toSecond = await request(
          A,
          shared,
          second.worker,
          "2026-12-01T00:00:00Z",
        );

        expect([...(await totals(first)).entries()]).toEqual([
          [toFirst, "1200"],
        ]);
        expect([...(await totals(second)).entries()]).toEqual([
          [toSecond, "3400"],
        ]);

        const partnerA = await partner(A, { name: "In A" });
        const partnerB = await partner(B, { name: "In B" });
        await post(A, partnerA, [{ worker: inA.worker, amount: 2100 }], {
          day: 1,
        });
        await post(B, partnerB, [{ worker: inB.worker, amount: 4300 }], {
          day: 1,
        });

        const requestA = await request(
          A,
          partnerA,
          inA.worker,
          "2026-12-02T00:00:00Z",
        );

        const requestB = await request(
          B,
          partnerB,
          inB.worker,
          "2026-12-02T00:00:00Z",
        );

        expect([...(await totals(inA)).entries()]).toEqual([
          [requestA, "2100"],
        ]);
        expect([...(await totals(inB)).entries()]).toEqual([
          [requestB, "4300"],
        ]);

        const giver = await member(A, "donor");
        const finance = await staff(db, A, "finance");
        const revoked = await member(A, "missionary");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [revoked.assignment],
        );

        for (const [label, who] of [
          ["donor", giver],
          ["staff with no worker", finance],
          ["revoked worker", revoked],
        ] as const) {
          const refused = await asCaller(
            db,
            who,
            "SELECT * FROM public.missionary_own_follower_requests()",
          );

          expect(refused, label).toMatchObject({ ok: false, code: "42501" });
        }

        for (const dbRole of ["anon", "service_role"]) {
          await role(db, dbRole);

          const refused = await attempt(
            db,
            "SELECT * FROM public.missionary_own_follower_requests()",
          );

          await role(db, null);
          expect(refused, dbRole).toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("Down restores the base definitions, owners, settings and grants of all three functions and drops the figure helper; Up applies again", () =>
      inTx(db, async () => {
        const state = async () => {
          const { rows } = await db.query(
            `SELECT p.oid::regprocedure::text AS signature,
                    md5(pg_get_functiondef(p.oid)) AS digest,
                    pg_get_userbyid(p.proowner) AS owner,
                    p.proconfig AS config,
                    p.proacl::text AS acl,
                    p.provolatile AS volatility,
                    p.proparallel AS parallel,
                    p.prosecdef AS definer
               FROM pg_proc AS p
              WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2), to_regprocedure($3)])
              ORDER BY 1`,
            [FOLLOWERS, PARTNERS, PAGE],
          );

          const helpers = readRow(
            (
              await db.query(
                "SELECT to_regprocedure($1) IS NOT NULL AS figures, to_regprocedure($2) IS NOT NULL AS visible",
                [FIGURES_HELPER, VISIBLE_HELPER],
              )
            ).rows[0],
          );

          return { functions: readRows(rows), helpers };
        };

        await role(db, null);
        const live = await state();
        expect(live.helpers).toEqual({ figures: true, visible: true });

        await downToBase();
        await expect(state()).resolves.toEqual({
          functions: BASE_CATALOG,
          helpers: { figures: false, visible: true },
        });

        await db.query(upBody());
        await expect(state()).resolves.toEqual(live);
      }));
  },
);
