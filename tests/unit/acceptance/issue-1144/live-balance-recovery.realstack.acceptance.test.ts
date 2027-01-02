import { exceptions } from "../issue-2251/harness";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRequiredRow } from "../../../fixtures/pg-results";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  seeded,
} from "../issue-2681/wp8a-rest2a-harness";
import { inside, liveBalanceKit, migration } from "./live-balance-harness";
import {
  committed,
  setDirectly,
  settingArguments,
  source,
} from "./support-sources-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

const PUBLICATION = "20270357366789_al1153_support_publication.sql";

const LATE_REFUND = "20270357366807_al3702_late_refund_excess.sql";

describe.skipIf(!ADMIN_URL)(
  "AL-1144 live support from Giving — recovery and guards",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      activity,
      dueGifts,
      expectExactEntries,
      figures,
      flush,
      kinds,
      kit,
      onLine,
      retry,
      roundTrip,
      setup,
      start,
      work,
    } = liveBalanceKit(db);

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("counts only the first link's missing history after contention and a refused retry", async () => {
      const tenants = seeded.tenants.length;
      const users = seeded.users.length;
      const finance = new Client({ connectionString: ADMIN_URL });

      const { rows } = await db.query<{ body: string }>(
        "SELECT pg_get_functiondef('private.field_accounts_started_at(uuid,uuid,text)'::regprocedure) AS body",
      );

      const original = readRequiredRow(rows[0]).body;
      await finance.connect();

      try {
        const {
          A,
          admin,
          x,
          y,
          target,
          gift,
          line,
          day,
          outbound,
          back,
          early,
        } = await committed(db, async () => {
          const trip = await roundTrip(true);
          await db.query(original);

          return trip;
        });

        await committed(finance, async () => {
          const saved = await setDirectly(
            finance,
            admin,
            settingArguments(A, x, [source("fund", target)]),
          );

          expect(saved.data).toMatchObject({ outcome: "applied" });
          await committed(db, async () => {
            await start();
            await expect(retry(gift)).resolves.toEqual({
              result: { outcome: "link_busy" },
            });
            await db.query(original);
          });
        });

        await inTx(db, async () => {
          await start();

          const pending = [
            { support_assignment_id: x, cents: "0", pending: 1 },
            { support_assignment_id: y, cents: "9000", pending: 0 },
          ];

          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining(pending),
          );
          const prior = await activity(gift);
          expect(prior).toHaveLength(3);
          await db.query(
            "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT refuse_recovery CHECK(kind<>'gift_reversal') NOT VALID",
          );
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "error" },
          });
          await expect(work(gift)).resolves.toEqual([
            { reason: "error", last_error_code: "23514" },
          ]);
          await db.query(
            "ALTER TABLE private.field_account_occurrences DROP CONSTRAINT refuse_recovery",
          );
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining(pending),
          );
          await expect(activity(gift)).resolves.toEqual(prior);
          await db.query(
            "UPDATE private.field_account_gift_work SET next_attempt=clock_timestamp() WHERE posted_gift_id=$1",
            [gift],
          );
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "settled" },
          });
          await expect(retry(gift)).resolves.toEqual({ result: null });
          await expect(work(gift)).resolves.toEqual([]);
          const held = onLine(x, line);
          await expect(activity(gift)).resolves.toEqual([
            ...prior,
            held(
              day,
              "gift_moved",
              10_000,
              -10_000,
              `${outbound}:to`,
              `successor:${outbound}`,
            ),
            held(day, "gift_reversal", -1000, 1000, `${early}/${line}`),
            held(day, "gift_moved", -9000, 9000, `${back}:from`),
          ]);
          await expectExactEntries(gift);
          await expect(figures(A.tenant)).resolves.toEqual(
            expect.arrayContaining([
              { support_assignment_id: x, cents: "0", pending: 0 },
              { support_assignment_id: y, cents: "9000", pending: 0 },
            ]),
          );
        });
      } finally {
        await finance.end();
        await removeTenantsAndLogins(db, {
          tenants: seeded.tenants.slice(tenants),
          users: seeded.users.slice(users),
        });
      }
    });

    it("never waits for a link writer, and pins a target until Giving commits", () =>
      inTx(db, async () => {
        const { A, x, link, post } = await setup();
        const target = await addFund(db, A, "Concurrent");
        const next = await addFund(db, A, "Gift first");
        const rival = new Client({ connectionString: ADMIN_URL });

        await start();
        await rival.connect();

        try {
          await rival.query("BEGIN");
          await rival.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('field_support_source:' || $1,0))",
            [target],
          );
          const { gift } = await post(1000, target);

          await expect(work(gift)).resolves.toEqual([
            { reason: "link_busy", last_error_code: null },
          ]);
          await rival.query("COMMIT");
          await link(x, source("fund", target));
          await retry(gift);
          await expect(kinds(gift)).resolves.toEqual(["gift"]);
          await post(1000, next);

          const locked = await rival.query(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('field_support_source:' || $1,0)) AS won",
            [next],
          );

          expect(locked.rows).toEqual([{ won: false }]);
        } finally {
          await rival.end();
        }
      }));

    it("refuses to mark a gift settled when the recorded lines disagree with Giving", () =>
      inTx(db, async () => {
        const { A, post, y } = await setup();
        await start();
        await db.query(`CREATE OR REPLACE FUNCTION private.field_account_line_changes(p_tenant_id uuid, p_gift_id uuid)
        RETURNS TABLE (ordinal bigint, kind text, happened timestamptz, line_id uuid,
          account_id uuid, minor bigint, coverage jsonb, provider_kind text, provider_source text)
        LANGUAGE plpgsql STABLE SET search_path='' AS $$ BEGIN RETURN; END $$`);
        const { gift } = await post();
        await expect(work(gift)).resolves.toEqual([
          { reason: "error", last_error_code: "23514" },
        ]);
        await expect(kinds(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "0",
          pending: 1,
        });
        await expect(
          attempt(db, "SELECT private.settle_field_account_gift($1,$2)", [
            A.tenant,
            gift,
          ]),
        ).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: "inconsistent_field_account_line",
        });
      }));

    it("takes due gifts in turns per organization so one backlog cannot starve another", () =>
      inTx(db, async () => {
        const first = await setup();
        const second = await setup();
        const fundA = await addFund(db, first.A, "Backlog A");
        const fundB = await addFund(db, second.A, "Backlog B");
        await start();

        const a = [
          (await first.post(1000, fundA)).gift,
          (await first.post(1000, fundA)).gift,
          (await first.post(1000, fundA)).gift,
          (await first.post(1000, fundA)).gift,
        ];

        const b = [
          (await second.post(1000, fundB)).gift,
          (await second.post(1000, fundB)).gift,
        ];

        for (const [index, gift] of a.entries()) {
          await db.query(
            `UPDATE private.field_account_gift_work
              SET reason='error', last_error_code='23514',
                  next_attempt=clock_timestamp() - make_interval(mins => $2)
            WHERE posted_gift_id=$1`,
            [gift, 20 - index],
          );
        }

        for (const [index, gift] of b.entries()) {
          await db.query(
            `UPDATE private.field_account_gift_work
              SET reason='error', last_error_code='23514',
                  next_attempt=clock_timestamp() - make_interval(mins => $2)
            WHERE posted_gift_id=$1`,
            [gift, 5 - index],
          );
        }

        const ours = new Set([...a, ...b]);
        const ordered = (await dueGifts()).filter((gift) => ours.has(gift));

        expect(ordered).toEqual([a[0], b[0], a[1], b[1], a[2], a[3]]);

        await role(db, "service_role");

        const topTwo = (
          await db.query<{ gift_id: string }>(
            "SELECT gift_id FROM public.due_field_account_gifts(2)",
          )
        ).rows.map((row) => row.gift_id);

        await role(db, null);
        expect(topTwo).toEqual([a[0], b[0]]);
      }));

    it("returns null without waiting on the work row when another session holds the gift lock", async () => {
      const tenants = seeded.tenants.length;
      const users = seeded.users.length;
      const worker = new Client({ connectionString: ADMIN_URL });

      const { rows } = await db.query<{ body: string }>(
        "SELECT pg_get_functiondef('private.field_accounts_started_at(uuid,uuid,text)'::regprocedure) AS body",
      );

      const original = readRequiredRow(rows[0]).body;
      await worker.connect();

      try {
        const { gift } = await committed(db, async () => {
          const { A, post } = await setup();
          const unlinked = await addFund(db, A, "Locked gift fund");
          await start();
          const posted = await post(1000, unlinked);
          await db.query(original);

          return posted;
        });

        await inTx(db, async () => {
          await db.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1, 2681))",
            [gift],
          );
          await db.query(
            "SELECT 1 FROM private.field_account_gift_work WHERE posted_gift_id=$1 FOR UPDATE",
            [gift],
          );

          await inTx(worker, async () => {
            await worker.query("SET LOCAL lock_timeout = '250ms'");
            await role(worker, "service_role");

            const result = await worker.query(
              "SELECT public.settle_due_field_account_gift($1) AS result",
              [gift],
            );

            expect(readRow(result.rows[0])).toEqual({ result: null });
          });
        });
      } finally {
        await worker.end();
        await removeTenantsAndLogins(db, {
          tenants: seeded.tenants.slice(tenants),
          users: seeded.users.slice(users),
        });
      }
    });

    it("counts failed retry attempts and backs off exponentially up to one day", () =>
      inTx(db, async () => {
        const { post } = await setup();
        await start();
        await db.query(
          "ALTER TABLE private.field_account_occurrences ADD CONSTRAINT forced_backoff CHECK(false) NOT VALID",
        );
        const { gift } = await post();

        const state = async () => {
          const { rows } = await db.query<{
            attempts: number;
            delay_seconds: number;
          }>(
            `SELECT attempts::int AS attempts,
                  round(extract(epoch FROM next_attempt - attempted_at))::int AS delay_seconds
             FROM private.field_account_gift_work WHERE posted_gift_id=$1`,
            [gift],
          );

          return readRequiredRow(rows[0]);
        };

        await expect(state()).resolves.toEqual({
          attempts: 0,
          delay_seconds: 0,
        });

        for (const [expectedAttempts, expectedSeconds] of [
          [1, 300],
          [2, 600],
          [3, 1200],
        ] as const) {
          await expect(retry(gift)).resolves.toEqual({
            result: { outcome: "error" },
          });
          await expect(state()).resolves.toEqual({
            attempts: expectedAttempts,
            delay_seconds: expectedSeconds,
          });
          await db.query(
            "UPDATE private.field_account_gift_work SET next_attempt=clock_timestamp() WHERE posted_gift_id=$1",
            [gift],
          );
        }

        await db.query(
          "UPDATE private.field_account_gift_work SET attempts=10, next_attempt=clock_timestamp() WHERE posted_gift_id=$1",
          [gift],
        );
        await expect(retry(gift)).resolves.toEqual({
          result: { outcome: "error" },
        });
        await expect(state()).resolves.toEqual({
          attempts: 11,
          delay_seconds: 86_400,
        });
      }));

    it("caps the due list at 100 gifts and handles negative limits cleanly", () =>
      inTx(db, async () => {
        const { A, admin } = await setup();
        const donor = await kit.giver(A);
        const unlinked = await addFund(db, A, "Cap fund");

        await db.query(
          `WITH g AS (
           INSERT INTO public.posted_gifts
             (tenant_id, legal_entity_id, donor_id, amount, currency, gift_date, posting_kind,
              posted_by_mode, posted_by_user_id, posted_by_assignment_id, receipt_eligibility,
              source_occurrence_key, posted_at)
           SELECT $1, $2, $3, 100, 'usd', current_date, 'manual', 'human', $4, $5, 'eligible',
                  'cap:' || i::text, clock_timestamp()
             FROM generate_series(1, 105) AS i
           RETURNING id
         ), l AS (
           INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, amount, fund_id, is_fee_cover)
           SELECT $1, g.id, $2, 'usd', 1, 100, $6, false FROM g
           RETURNING posted_gift_id
         )
         INSERT INTO private.field_account_gift_work
           (tenant_id, posted_gift_id, reason, attempted_at, next_attempt)
         SELECT $1, l.posted_gift_id, 'link_busy', clock_timestamp(), clock_timestamp() FROM l`,
          [
            A.tenant,
            A.entity,
            donor.id,
            admin.user,
            admin.assignment,
            unlinked,
          ],
        );

        await role(db, "service_role");
        expect(
          (
            await db.query(
              "SELECT gift_id FROM public.due_field_account_gifts(200)",
            )
          ).rowCount,
        ).toBe(100);
        expect(
          (
            await db.query(
              "SELECT gift_id FROM public.due_field_account_gifts(-5)",
            )
          ).rowCount,
        ).toBe(0);
        await role(db, null);
      }));

    it("refuses private.retry_field_account_gift when the entered tenant differs", () =>
      inTx(db, async () => {
        const first = await setup();
        const second = await setup();
        const unlinked = await addFund(db, second.A, "Other org fund");
        await start();
        const { gift } = await second.post(1000, unlinked);

        await role(db, "tenant_guard");
        await db.query("SELECT tenant_guard.enter($1)", [first.A.tenant]);
        await expect(
          attempt(db, "SELECT private.retry_field_account_gift($1,$2)", [
            second.A.tenant,
            gift,
          ]),
        ).resolves.toMatchObject({
          ok: false,
          code: "42501",
          message: "wrong_field_account_tenant",
        });
        await role(db, null);
      }));

    it("takes the gift advisory lock inside private.settle_field_account_gift", async () => {
      const tenants = seeded.tenants.length;
      const users = seeded.users.length;
      const rival = new Client({ connectionString: ADMIN_URL });

      await rival.connect();

      try {
        const { A, gift } = await committed(db, async () => {
          const org = await setup();
          const posted = await org.post();

          return { A: org.A, gift: posted.gift };
        });

        const rivalWins = async () => {
          const { rows } = await rival.query(
            "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 2681)) AS won",
            [gift],
          );

          return readRow(rows[0]).won;
        };

        await inTx(db, async () => {
          await start();
          await expect(rivalWins()).resolves.toBe(true);

          await db.query("SELECT private.settle_field_account_gift($1,$2)", [
            A.tenant,
            gift,
          ]);
          await expect(kinds(gift)).resolves.toEqual(["gift"]);
          await expect(rivalWins()).resolves.toBe(false);
        });
      } finally {
        await rival.end();
        await removeTenantsAndLogins(db, {
          tenants: seeded.tenants.slice(tenants),
          users: seeded.users.slice(users),
        });
      }
    });

    it("settles a 100-line gift once per transaction state, and settles again when a later statement adds an entry or line", () =>
      inTx(db, async () => {
        const { A, admin, y } = await setup();
        await start();

        const { rows: origRows } = await db.query<{ body: string }>(
          "SELECT pg_get_functiondef('private.process_field_account_gift(uuid,uuid,boolean,uuid)'::regprocedure) AS body",
        );

        const originalBody = readRequiredRow(origRows[0]).body;

        await db.query(
          originalBody.replace(
            "BEGIN\n  SELECT g.legal_entity_id",
            `BEGIN
  PERFORM pg_catalog.set_config(
    'asym.test_process_calls',
    (COALESCE(NULLIF(pg_catalog.current_setting('asym.test_process_calls', true), ''), '0')::INTEGER + 1)::TEXT,
    true
  );
  SELECT g.legal_entity_id`,
          ),
        );

        const callCount = async () =>
          Number(
            (
              await db.query<{ n: string }>(
                "SELECT COALESCE(NULLIF(current_setting('asym.test_process_calls', true), ''), '0') AS n",
              )
            ).rows[0]?.n,
          );

        const lines = Array.from({ length: 100 }, () => ({
          amount: 100,
          fund: A.fund,
        }));

        const staged = await kit.stage(A, admin, { lines });
        const gift = (await kit.approve(staged)).posted_gift_id;
        await flush();

        await expect(callCount()).resolves.toBe(1);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "10000",
          pending: 0,
        });

        await kit.event(staged, "refund", "succeeded", 500);
        await flush();

        await expect(callCount()).resolves.toBe(2);
        await expect(work(gift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "9500",
          pending: 0,
        });

        const donor = await kit.giver(A);
        const splitGift = randomUUID();

        await db.query(
          `INSERT INTO public.posted_gifts
          (id, tenant_id, legal_entity_id, donor_id, amount, currency, gift_date, posting_kind,
           posted_by_mode, posted_by_user_id, posted_by_assignment_id, receipt_eligibility,
           source_occurrence_key, posted_at)
         VALUES ($1,$2,$3,$4,300,'usd',current_date,'manual','human',$5,$6,'eligible',$7,clock_timestamp())`,
          [
            splitGift,
            A.tenant,
            A.entity,
            donor.id,
            admin.user,
            admin.assignment,
            `split:${splitGift}`,
          ],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines
          (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, amount, fund_id, is_fee_cover)
         VALUES ($1,$2,$3,'usd',1,100,$4,false)`,
          [A.tenant, splitGift, A.entity, A.fund],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines
          (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, amount, fund_id, is_fee_cover)
         VALUES ($1,$2,$3,'usd',2,200,$4,false)`,
          [A.tenant, splitGift, A.entity, A.fund],
        );
        await flush();

        await expect(callCount()).resolves.toBe(3);
        await expect(work(splitGift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "9800",
          pending: 0,
        });

        const combined = await kit.stage(A, admin, {
          lines: Array.from({ length: 10 }, () => ({
            amount: 100,
            fund: A.fund,
          })),
        });

        const combinedGift = (await kit.approve(combined)).posted_gift_id;

        await kit.correct(admin, combinedGift, "amount_correction", {
          amountCents: 700,
        });
        await flush();

        await expect(callCount()).resolves.toBe(4);
        await expect(work(combinedGift)).resolves.toEqual([]);
        await expect(figures(A.tenant)).resolves.toContainEqual({
          support_assignment_id: y,
          cents: "10500",
          pending: 0,
        });
      }));

    it("refuses its down file while a later migration still needs it", () =>
      inTx(db, async () => {
        const refused = async (first: string) => {
          await db.query("SAVEPOINT early");
          await expect(
            db.query(inside(`rollback_${migration}`)),
          ).rejects.toMatchObject({
            code: "55000",
            message: `al1144: roll back ${first} first`,
          });
          await db.query("ROLLBACK TO SAVEPOINT early");
        };

        const withTheRefund = undoing(filesFrom(LATE_REFUND));

        for (const name of withTheRefund) {
          await refused("20270357366807");
          await db.query(inside(name));
        }

        const later = undoing(filesFrom(PUBLICATION)).filter(
          (name) => !withTheRefund.includes(name),
        );

        for (const name of later) {
          await refused("20270357366789");
          await db.query(inside(name));
        }

        await db.query(inside(`rollback_${migration}`));
      }));

    it("lists the private readers and writers that settle gifts and show the balance", async () => {
      const listed = new Map(
        exceptions().map((entry) => [entry.table, entry.code_paths]),
      );

      const { rows } = await db.query<{
        relation: string;
        access_path: string;
      }>(
        `WITH records(relation) AS (
         VALUES ('private.field_account_coverage'), ('private.field_account_entries'),
                ('private.field_account_occurrences'), ('private.field_account_provider_dates')
       )
       SELECT relation, format('private.%s (SECURITY %s, owner %s)', p.proname,
                               CASE WHEN p.prosecdef THEN 'DEFINER' ELSE 'INVOKER' END,
                               pg_get_userbyid(p.proowner)) AS access_path
         FROM records CROSS JOIN pg_proc AS p
        WHERE p.pronamespace='private'::regnamespace
          AND strpos(p.prosrc, relation)>0
       UNION
       SELECT relation, format('private.%s (view, owner %s)',
                               v.relname, pg_get_userbyid(v.relowner))
         FROM records JOIN pg_depend AS d ON d.refclassid='pg_class'::regclass
                                          AND d.refobjid=relation::regclass
         JOIN pg_rewrite AS r ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
         JOIN pg_class AS v ON v.oid=r.ev_class
        WHERE v.oid='private.field_account_provider_date_conflicts'::regclass
          AND 'security_invoker=true'=ANY(v.reloptions)`,
      );

      expect(
        rows.filter((row) => row.access_path.includes("(view,")),
      ).toHaveLength(2);
      expect(
        rows.filter(
          (row) => !listed.get(row.relation)?.includes(row.access_path),
        ),
      ).toEqual([]);
    });

    it("keeps provider dates and their conflicts private even from the worker and the guard", async () => {
      const { rows } = await db.query(
        `SELECT caller, relation
         FROM unnest(ARRAY['anon','authenticated','service_role','tenant_guard']) AS roles(caller)
         CROSS JOIN unnest(ARRAY['private.field_account_provider_dates'::regclass,
                                 'private.field_account_provider_date_conflicts'::regclass]) AS tables(relation)
        WHERE has_table_privilege(caller, relation, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
           OR has_any_column_privilege(caller, relation, 'SELECT,INSERT,UPDATE,REFERENCES')`,
      );

      expect(rows).toEqual([]);
    });

    it("runs its down files on an unused installation, which leave only the marks of late facts, and can reapply them", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL search_path = ''");
        const latest = await catalogOf(db);
        const later = filesFrom(migration).slice(1);

        for (const name of undoing(later)) {
          await db.query(inside(name));
        }

        await db.query(
          "ALTER TABLE private.field_account_gift_work DROP COLUMN late_sources",
        );
        const first = await catalogOf(db);
        await db.query(inside(`rollback_${migration}`));

        expect(
          (
            await db.query(
              "SELECT to_regclass('private.field_account_gift_work') AS t",
            )
          ).rows,
        ).toEqual([{ t: null }]);

        await db.query(inside(migration));
        await expect(catalogOf(db)).resolves.toEqual(first);

        for (const name of redoing(later)) {
          await db.query(inside(name));
        }

        await expect(catalogOf(db)).resolves.toEqual(latest);
        await role(db, "authenticated");
        expect(
          (
            await attempt(
              db,
              "SELECT public.settle_due_field_account_gift($1)",
              [randomUUID()],
            )
          ).ok,
        ).toBe(false);
      }));
  },
);
