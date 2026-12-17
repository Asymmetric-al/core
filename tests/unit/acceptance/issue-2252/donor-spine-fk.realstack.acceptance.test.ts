/**
 * #2252 real-stack acceptance, spec r2 (approved by Samson Oct 24, 2026):
 * criteria 1-6, 8 (seed rows), 9 (idempotency), 12.2-12.3 and OQ6. Runs against
 * the migrated database named by TENANT_GUARD_IT_ADMIN_DATABASE_URL; without
 * it the block skips, except in the CI `migrate` job, where it fails.
 * Every case runs in its own transaction, which is rolled back.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  CATALOG_SQL,
  CHECK_DEF,
  FOLLOW_UPS,
  MIGRATION,
  NEW_CHECK,
  NEW_FK,
  OLD_FK,
  OTHER_COMPOSITE,
  AL2678_D18,
  AL2678_MEDIA_PURGE_2A,
  AL2681_WP8B,
  AL2671_BATCH_KEYS,
  PREFLIGHT_QUERY,
  ROLLBACK,
  SPINE,
  body,
  evaluate,
  PREFLIGHT_PHRASE,
} from "./harness";
import type { FkRow } from "./harness";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("#2252 donor spine composite FKs (R)", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  let [TA, TB, DA, DB, XA] = ["", "", "", "", ""];

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  /** One case = one transaction with the spec §4 fixture, always rolled back. */
  async function tx(fn: () => Promise<void>) {
    [TA, TB, DA, DB, XA] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    await db.query("begin");

    try {
      await db.query(
        `insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2252 A', 'acc2252-' || $1::text), ($2::uuid, 'acc2252 B', 'acc2252-' || $2::text)`,
        [TA, TB],
      );
      await db.query(
        `insert into public.donors (id, tenant_id, party_id, email) values ($1, $2, public.donor_party_for_insert($2, null, null, 'acc2252-a@example.test'), 'acc2252-a@example.test'), ($3, $4, public.donor_party_for_insert($4, null, null, 'acc2252-b@example.test'), 'acc2252-b@example.test') -- D-18, AL-2678 WP5 rest 2a. each fixture donor names its Party through the Party writer, as every donor writer must before party_id becomes NOT NULL (r5b)`,
        [DA, TA, DB, TB],
      );
      await db.query(
        "insert into public.donations (id, tenant_id, donor_id, amount) values ($1, $2, $3, 10)",
        [XA, TA, DA],
      );
      await fn();
    } finally {
      await db.query("rollback");
    }
  }

  /** Runs one statement under a savepoint; returns the error (or null). */
  async function attempt(sql: string, args: unknown[] = []) {
    await db.query("savepoint a");

    try {
      await db.query(sql, args);
      await db.query("release savepoint a");

      return null;
    } catch (error) {
      await db.query("rollback to savepoint a");

      const { code, constraint, message } = z
        .object({
          code: z.string().optional(),
          constraint: z.string().optional(),
          message: z.string().optional(),
        })
        .parse(error);

      return { code, constraint, message };
    }
  }

  const insert = (tenant: string | null, donor: string | null) =>
    attempt(
      "insert into public.donations (tenant_id, donor_id, amount) values ($1, $2, 10)",
      [tenant, donor],
    );

  async function rows(): Promise<FkRow[]> {
    const r = await db.query(CATALOG_SQL, [SPINE.map(([, n]) => n)]);

    return z
      .array(
        z.object({
          name: z.string(),
          table: z.string(),
          validated: z.boolean(),
          cols: z.array(z.string()),
          refTable: z.string(),
          refCols: z.array(z.string()),
          tenantNotNull: z.boolean(),
          checks: z.array(z.string()),
        }),
      )
      .parse(r.rows);
  }

  const donationFks = async () =>
    (await rows()).filter(
      (r) => r.table === "donations" && r.refTable === "donors",
    );

  const exists = async (name: string) =>
    (
      await db.query(
        "select 1 from pg_constraint where conrelid = 'public.donations'::regclass and conname = $1",
        [name],
      )
    ).rowCount === 1;

  async function expectCriterion3Constraints() {
    const fk = await db.query(
      `select contype, convalidated, confmatchtype, confupdtype, confdeltype,
         confrelid = 'public.donors'::regclass as to_donors,
         array(select a.attname::text from unnest(conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = conrelid and a.attnum = k.n order by k.i) as cols,
         array(select a.attname::text from unnest(confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = confrelid and a.attnum = k.n order by k.i) as ref
       from pg_constraint where conrelid = 'public.donations'::regclass and conname = $1`,
      [NEW_FK],
    );

    expect(fk.rows, NEW_FK).toEqual([
      {
        contype: "f",
        convalidated: true,
        confmatchtype: "s",
        confupdtype: "a",
        confdeltype: "a",
        to_donors: true,
        cols: ["tenant_id", "donor_id"],
        ref: ["tenant_id", "id"],
      },
    ]);

    const ck = await db.query(
      "select convalidated, pg_get_constraintdef(oid) def from pg_constraint where conrelid = 'public.donations'::regclass and conname = $1",
      [NEW_CHECK],
    );

    expect(ck.rows, NEW_CHECK).toEqual([
      { convalidated: true, def: CHECK_DEF },
    ]);

    const single = (await donationFks()).filter(
      (r) => r.cols.join(",") === "donor_id",
    );

    expect(
      single.map((r) => r.name),
      "no FK from donations on (donor_id)",
    ).toEqual([]);
  }

  async function expectOneDonationFk(name: string) {
    expect(
      (await donationFks()).map((r) => r.name),
      "12.2 exactly one donations -> donors FK",
    ).toEqual([name]);
  }

  it("C1: cross-tenant donation -> donor links are refused (23503) on INSERT and UPDATE; same-tenant and NULL donor pass", () =>
    tx(async () => {
      await expect(insert(TA, DB)).resolves.toMatchObject({
        code: "23503",
        constraint: NEW_FK,
      });
      await expect(
        attempt("update public.donations set donor_id = $1 where id = $2", [
          DB,
          XA,
        ]),
      ).resolves.toMatchObject({ code: "23503", constraint: NEW_FK });
      await expect(insert(TA, DA)).resolves.toBeNull();
      await expect(insert(TA, null)).resolves.toBeNull();
      await expect(
        insert(TA, randomUUID()),
        "donor existence still enforced",
      ).resolves.toMatchObject({
        code: "23503",
      });
    }));

  it("C2: a NULL-tenant donation is refused by NOT NULL (23502); with the column nullable again, one naming a donor is refused by the CHECK (23514) and (NULL, NULL) succeeds (D-18, AL-2681 PR 2a, W8-R16: donations.tenant_id is NOT NULL behind its count gate; before, the CHECK alone answered)", () =>
    tx(async () => {
      for (const donor of [DA, null]) {
        await expect(insert(null, donor)).resolves.toMatchObject({
          code: "23502",
        });
      }

      await db.query(
        "alter table public.donations alter column tenant_id drop not null; alter table public.donations drop constraint donations_tenant_id_present",
      );
      await expect(insert(null, DA)).resolves.toMatchObject({
        code: "23514",
        constraint: NEW_CHECK,
      });
      await expect(insert(null, randomUUID())).resolves.toMatchObject({
        code: "23514",
        constraint: NEW_CHECK,
      });
      await expect(insert(null, null)).resolves.toBeNull();
    }));

  it("C3 + 12.2: catalog shape of the new FK and CHECK; exactly one donations -> donors FK", () =>
    tx(async () => {
      expect.hasAssertions();
      await expectCriterion3Constraints();
      await expectOneDonationFk(NEW_FK);
    }));

  /** OQ6: NO ACTION on update, so a referenced donor can't change tenant or be deleted. */
  it.each([
    [
      "moving",
      "update public.donors set tenant_id = $2 where id = $1",
      () => [DA, TB],
    ],
    ["deleting", "delete from public.donors where id = $1", () => [DA]],
  ] as const)(
    "OQ6: %s a donor that donations reference is refused at statement time (23503, the composite FK)",
    (_what, sql, args) =>
      tx(async () => {
        await expect(attempt(sql, args())).resolves.toMatchObject({
          code: "23503",
          constraint: NEW_FK,
        });

        const d = await db.query(
          "select x.tenant_id, x.donor_id, dn.tenant_id donor_tenant from public.donations x join public.donors dn on dn.id = x.donor_id where x.id = $1",
          [XA],
        );

        expect(d.rows).toEqual([
          { tenant_id: TA, donor_id: DA, donor_tenant: TA },
        ]);
      }),
  );

  /** C3 + §2 In 1: NO ACTION / NO ACTION; the migration declares no DEFERRABLE. */
  const SPEC_ACTIONS = { upd: "a", del: "a", deferrable: false };

  const actions = async () =>
    z
      .array(
        z.looseObject({
          upd: z.string(),
          del: z.string(),
          deferrable: z.boolean(),
        }),
      )
      .parse(
        (
          await db.query(
            "select confupdtype upd, confdeltype del, condeferrable deferrable from pg_constraint where conrelid = 'public.donations'::regclass and conname = $1",
            [NEW_FK],
          )
        ).rows,
      );

  it("C3 actions: NO ACTION on update and delete, not deferrable; CASCADE / SET NULL / RESTRICT / DEFERRABLE rebuilds are each red", () =>
    tx(async () => {
      await expect(actions()).resolves.toEqual([SPEC_ACTIONS]);

      for (const clause of [
        "on delete cascade",
        "on update cascade",
        "on delete set null",
        "on update set null",
        "on delete restrict",
        "on update restrict",
        "deferrable initially deferred",
        "deferrable initially immediate",
      ]) {
        await db.query("savepoint m");
        await db.query(
          `alter table public.donations drop constraint ${NEW_FK}, add constraint ${NEW_FK} foreign key (tenant_id, donor_id) references public.donors (tenant_id, id) ${clause}`,
        );
        await expect(actions(), clause).resolves.not.toEqual([SPEC_ACTIONS]);
        await db.query("rollback to savepoint m");
      }
    }));

  it("C8: the operator preflight query returns no rows on the migrated, seeded database", () =>
    tx(async () => {
      expect((await db.query(PREFLIGHT_QUERY)).rows).toEqual([]);
    }));

  it.each(["cross", "null"] as const)(
    "C4: the forward body refuses a pre-existing %s-tenant row with counts only and rewrites nothing (D-18, AL-2681 PR 2a, W8-R16: the row is written with tenant_id nullable again, as before the NOT NULL rule)",
    (kind) =>
      tx(async () => {
        await db.query(body(ROLLBACK));
        await db.query(
          "alter table public.donations alter column tenant_id drop not null; alter table public.donations drop constraint donations_tenant_id_present",
        );
        const cx = randomUUID();
        const [tenant, donor] = kind === "cross" ? [TA, DB] : [null, DA];
        await db.query(
          "insert into public.donations (id, tenant_id, donor_id, amount) values ($1, $2, $3, 10)",
          [cx, tenant, donor],
        );
        await db.query("savepoint pre");

        const applying = db.query(body(MIGRATION));
        let err: unknown;

        try {
          await applying;
        } catch (error) {
          err = error;
        }

        await db.query("rollback to savepoint pre");

        const failure = z
          .object({ code: z.string(), message: z.string() })
          .nullish()
          .parse(err);

        expect(failure?.code).toBe("23503");
        expect(failure?.message).toContain(PREFLIGHT_PHRASE);

        for (const id of [cx, tenant, donor].filter(Boolean)) {
          expect(JSON.stringify(err), "no ids in the error").not.toContain(id);
        }

        const row = await db.query(
          "select tenant_id, donor_id from public.donations where id = $1",
          [cx],
        );

        expect(row.rows).toEqual([{ tenant_id: tenant, donor_id: donor }]);
        expect([
          await exists(OLD_FK),
          await exists(NEW_FK),
          await exists(NEW_CHECK),
        ]).toEqual([true, false, false]);
        const q = await db.query(PREFLIGHT_QUERY);
        expect(
          z
            .array(z.object({ donation_id: z.string(), problem: z.string() }))
            .parse(q.rows)
            .map((r) => [r.donation_id, r.problem]),
        ).toEqual([[cx, kind === "cross" ? "cross_tenant" : "null_tenant"]]);
      }),
  );

  it(`C5/C6: the evaluator passes: 7 spine FKs, 31 FKs into donors = 7 spine + 8 follow-ups + 16 other composite (#2255's 2, AL-2678's 3, AL-2681 WP8b PR 2a's posted_gifts and gift_receipt_facts 2, AL-2681 WP8b PR 1's staged_gifts and donation_saga_outbox 2, AL-2678 Media Purge PR 2a's donor_avatar_uploads, media_uses, and donor_avatar_clears 3, AL-2671's contribution audit event and follower request 2, AL-2685's donor_provider_customers and recurring_groups 2); ${AL2678_D18}; ${AL2681_WP8B}; ${AL2678_MEDIA_PURGE_2A}; ${AL2671_BATCH_KEYS}`, () =>
    tx(async () => {
      const r = await rows();
      expect(evaluate(r)).toEqual([]);

      const into = r
        .filter((x) => x.refTable === "donors")
        .map((x) => x.name)
        .sort();

      expect(into).toEqual(
        [...SPINE.map(([, n]) => n), ...FOLLOW_UPS, ...OTHER_COMPOSITE].sort(),
      );
      expect(into).toHaveLength(31);

      for (const n of OTHER_COMPOSITE) {
        const x = r.find((y) => y.name === n);
        assert.ok(x, n);
        expect([x.cols, x.refCols, x.validated], n).toEqual([
          n === "media_uses_donor_avatar_fkey"
            ? ["tenant_id", "donor_avatar_donor_id"]
            : ["tenant_id", "donor_id"],
          ["tenant_id", "id"],
          true,
        ]);
      }
    }));

  /** Each mutation runs under a savepoint and must make the evaluator name `want`. */
  async function mutant(sql: string, want: string) {
    await db.query("savepoint m");

    try {
      await db.query(sql);
      const problems = evaluate(await rows());
      expect(
        problems.some((p) => p.includes(want)),
        `${want} in ${JSON.stringify(problems)}`,
      ).toBe(true);
    } finally {
      await db.query("rollback to savepoint m");
    }
  }

  it("C5 mutations: drop / single-column / NOT VALID on each of the 7, and dropping the CHECK with tenant_id nullable, each turn the evaluator red naming the FK (D-18, AL-2681 PR 2a, W8-R16: a NOT NULL tenant is itself tenant-complete, so the CHECK mutant also makes the column nullable)", () =>
    tx(async () => {
      for (const [t, n] of SPINE) {
        const fk = (await rows()).find((r) => r.name === n);
        expect(fk, `${n} exists before mutating`).toBeDefined();
        assert.ok(fk);
        const col = fk.cols[1];
        const drop = `alter table public.${t} drop constraint ${n};`;
        await mutant(drop, `${n}: missing`);
        await mutant(
          `${drop} alter table public.${t} add constraint ${n} foreign key (${col}) references public.donors(id);`,
          `${n}: not composite`,
        );
        await mutant(
          `${drop} alter table public.${t} add constraint ${n} foreign key (tenant_id, ${col}) references public.donors(tenant_id, id) not valid;`,
          `${n}: NOT VALID`,
        );
      }

      await mutant(
        `alter table public.donations drop constraint ${NEW_CHECK}; alter table public.donations alter column tenant_id drop not null; alter table public.donations drop constraint donations_tenant_id_present`,
        `${NEW_FK}: not tenant-complete`,
      );
    }));

  it("C6 mutations: a new single-column donor FK, and a listed follow-up turned composite, turn the ratchet red", () =>
    tx(async () => {
      expect.hasAssertions();
      await mutant(
        "alter table public.donor_activities add constraint t2252_probe foreign key (donor_id) references public.donors(id)",
        "t2252_probe: new single-column donor reference",
      );
      await mutant(
        `alter table public.donor_pledges drop constraint donor_pledges_donor_id_fkey;
         alter table public.donor_pledges add constraint donor_pledges_donor_id_fkey foreign key (tenant_id, donor_id) references public.donors(tenant_id, id) not valid`,
        "donor_pledges_donor_id_fkey: stale entry: remove it from the follow-up list",
      );
    }));

  it("12.3 mutation: keeping donations_donor_id_fkey beside the composite FK is red, naming both and PGRST201", () =>
    tx(async () => {
      await db.query("savepoint m");
      await db.query(
        `alter table public.donations add constraint ${OLD_FK} foreign key (donor_id) references public.donors(id)`,
      );

      const p = evaluate(await rows()).filter((x) =>
        x.includes("ambiguous embed (PGRST201)"),
      );

      expect(p).toHaveLength(1);
      expect(p[0]).toContain(OLD_FK);
      expect(p[0]).toContain(NEW_FK);
      await db.query("rollback to savepoint m");
    }));

  it("C9 idempotency + 12.2: forward x2, rollback x2, forward x1 raise nothing; one donations -> donors FK after each phase", () =>
    tx(async () => {
      const [fwd, back] = [body(MIGRATION), body(ROLLBACK)];
      await db.query(fwd);
      await expectOneDonationFk(NEW_FK);
      await db.query(fwd);
      await db.query(back);
      await expectOneDonationFk(OLD_FK);
      expect(
        [await exists(NEW_FK), await exists(NEW_CHECK)],
        "rollback drops both",
      ).toEqual([false, false]);

      const old = await db.query(
        "select convalidated, pg_get_constraintdef(oid) def from pg_constraint where conrelid = 'public.donations'::regclass and conname = $1",
        [OLD_FK],
      );

      expect(old.rows).toEqual([
        {
          convalidated: true,
          def: "FOREIGN KEY (donor_id) REFERENCES donors(id)",
        },
      ]);
      await db.query(back);
      await expectOneDonationFk(OLD_FK);
      await db.query(fwd);
      await expectCriterion3Constraints();
      await expectOneDonationFk(NEW_FK);
      expect(evaluate(await rows())).toEqual([]);
    }));
});
