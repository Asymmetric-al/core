import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  begin,
  begun,
  existingDonor,
  giftIntake,
  inTx,
  rest2aWorld,
  role,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

const MIGRATION = "20270313032000_al696_fund_code.sql";

const SET_SQL = "select public.set_organization_fund_code($1,$2,$3) as r";
const FIXED_SQL = "select public.organization_fund_fixed_codes($1) as r";

const UNAVAILABLE = {
  ok: false,
  code: "23514",
  hint: "fund_code_unavailable",
  message: "This code is not available. Choose another one.",
};

const defaultCode = (id: string) => `fund-${id.replaceAll("-", "")}`;

const migrationSql = (file: string) =>
  readFileSync(path.resolve("supabase/migrations", file), "utf-8");

const insideTransaction = (file: string) =>
  migrationSql(file)
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");

async function attemptFile(client: Client) {
  try {
    await client.query(migrationSql(MIGRATION));

    return { code: "ran", message: "" };
  } catch (error) {
    const refusal = readRow(error);

    return { code: refusal.code, message: readText(refusal.message) };
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the stable code of a fund", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const world = async () => {
    const seeded = await rest2aWorld(db);

    return { ...seeded, admin: await staff(db, seeded.A, "admin") };
  };

  const newFund = async (
    side: Side,
    options: { id?: string; kind?: string; missionary?: string } = {},
  ) => {
    await role(db, null);
    const id = options.id ?? randomUUID();
    await db.query(
      `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility)
       values ($1, $2, $3, 'Clean Water', $4, $5, 'direct_link_only')`,
      [
        id,
        side.tenant,
        side.entity,
        options.kind ?? "organization",
        options.missionary ?? null,
      ],
    );

    return id;
  };

  const codeOf = async (fund: string) => {
    await role(db, null);

    return readRow(
      (await db.query("select fund_code from public.funds where id=$1", [fund]))
        .rows[0],
    ).fund_code;
  };

  const setCode = (
    who: Staff,
    fund: string,
    code: string | null,
    tenant = who.tenant,
  ) => asCaller(db, who, SET_SQL, [tenant, fund, code]);

  const fixedCodes = async (who: Staff) => {
    const read = await asCaller(db, who, FIXED_SQL, [who.tenant]);
    expect(read.ok, read.message).toBe(true);

    return readRow(read.rows[0]).r;
  };

  const auditRows = async (side: Side) => {
    await role(db, null);

    return {
      audit: readRows(
        (
          await db.query(
            "select user_id, resource_type, resource_id, details from public.audit_logs where tenant_id=$1 and action='organization_fund_code_changed'",
            [side.tenant],
          )
        ).rows,
      ),
      commands: readRows(
        (
          await db.query(
            "select actor_user_id, resource_type, resource_id, status, command_payload, result_summary from public.crm_command_logs where tenant_id=$1 and action='contributions.organization_fund.set_code'",
            [side.tenant],
          )
        ).rows,
      ),
    };
  };

  const protectedWorker = async (side: Side, legalName: string) => {
    const missionary = await worker(db, side, "restricted");
    await db.query(
      `insert into private.party_restricted (party_id, tenant_id, legal_name)
       select m.party_id, m.tenant_id, $2 from public.missionaries m where m.id=$1`,
      [missionary, legalName],
    );

    return missionary;
  };

  const correctFund = async (side: Side, finance: Staff, fund: string) => {
    const { donationId } = await giftIntake(db, side, {
      lines: [{ amount: 1000 }],
    });

    const gift = randomUUID();
    const donor = await existingDonor(db, side, { name: "Pat Giver" });
    await db.query(
      "update public.donations set donor_id=$1 where tenant_id=$2 and id=$3",
      [donor, side.tenant, donationId],
    );
    await db.query(
      `insert into public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
         legal_entity_id,amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       values ($1,$2,$3,$1::uuid::text,'manual',$4,$5,1000,'usd','2024-12-31','issuer_tax_id_missing','issuer_tax_id_missing','human')`,
      [gift, side.tenant, donationId, donor, side.entity],
    );

    const line = readRowId(
      (
        await db.query(
          `insert into public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
           values ($1,$2,$3,'usd',1,$4,1000) returning id`,
          [side.tenant, gift, side.entity, side.fund],
        )
      ).rows[0],
    );

    await db.query("set constraints all immediate");
    await db.query(`create function pg_temp.correct_fund(uuid,uuid,jsonb)
      returns uuid language sql security definer set search_path='' as $$
        select private.append_posted_gift_successor($1,0,$2,'fund_correction',$3,'Reviewed correction',true) $$;
      grant execute on function pg_temp.correct_fund(uuid,uuid,jsonb) to authenticated`);

    return await asCaller(
      db,
      finance,
      "select pg_temp.correct_fund($1,$2,$3)",
      [gift, randomUUID(), { lineId: line, fundId: fund }],
    );
  };

  describe("the code a fund starts with", () => {
    it("is on the starter funds, a fund staff create, and every other kind of fund, and comes only from the fund's ID", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const missionary = await protectedWorker(A, "Janet Doe");
        await role(db, null);

        const starter = readRow(
          (
            await db.query(
              "select * from private.create_legal_entity_with_starter_funds($1,'Second Branch','US','usd','Second Branch Inc.')",
              [A.tenant],
            )
          ).rows[0],
        );

        const created = await asCaller(
          db,
          admin,
          "select public.create_organization_fund($1,$2,'Janet Doe Fund') as r",
          [A.tenant, A.entity],
        );

        expect(created.ok, created.message).toBe(true);

        const funds = [
          readText(starter.fee_cover_fund_id),
          readText(starter.starter_fund_id),
          readText(readRow(readRow(created.rows[0]).r).id),
          await newFund(A, { kind: "missionary", missionary }),
          await newFund(A, { kind: "project" }),
          await newFund(A, { kind: "campaign" }),
        ];

        for (const fund of funds) {
          await expect(codeOf(fund)).resolves.toBe(defaultCode(fund));
        }
      }));

    it("is on every fund the seed and earlier migrations made", async () => {
      const { rows } = await db.query(
        "select count(*)::int as funds from public.funds where fund_code !~ '^[a-z0-9][a-z0-9._:-]{0,63}$' or fund_code is null",
      );

      expect(rows).toEqual([{ funds: 0 }]);
    });

    it("differs for two IDs that start with the same characters", () =>
      inTx(db, async () => {
        const { A } = await world();
        const start = randomUUID().slice(0, 34);
        const first = await newFund(A, { id: `${start}01` });
        const second = await newFund(A, { id: `${start}02` });

        await expect(codeOf(first)).resolves.not.toBe(await codeOf(second));
      }));
  });

  describe("the shape of a code", () => {
    it("refuses other characters, a first character that is a sign, an empty code, 65 characters, and no code at all", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);

        for (const code of [
          "-water",
          "=water",
          "+water",
          "@water",
          ".water",
          "Water",
          "clean water",
          "wäter",
          "water\n",
          "water/1",
          "",
          "a".repeat(65),
        ]) {
          await expect(
            setCode(admin, fund, code),
            JSON.stringify(code),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            hint: "fund_code_invalid",
          });
          await role(db, null);
          await expect(
            attempt(db, "update public.funds set fund_code=$2 where id=$1", [
              fund,
              code,
            ]),
            JSON.stringify(code),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }

        await expect(setCode(admin, fund, null)).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        await role(db, null);
        await expect(
          attempt(db, "update public.funds set fund_code=null where id=$1", [
            fund,
          ]),
        ).resolves.toMatchObject({ ok: false, code: "23502" });

        for (const code of ["7", "a".repeat(64), "relief.2027:east_a-1"]) {
          const saved = await setCode(admin, fund, code);
          expect(saved.ok, saved.message).toBe(true);
          await expect(codeOf(fund)).resolves.toBe(code);
        }
      }));

    it("is used once in an organization and may be used again in another", () =>
      inTx(db, async () => {
        const { A, B, admin } = await world();
        const stranger = await staff(db, B, "admin");
        const first = await newFund(A);
        const second = await newFund(A);
        const other = await newFund(B);

        expect((await setCode(admin, first, "water")).ok).toBe(true);
        await expect(setCode(admin, second, "water")).resolves.toMatchObject(
          UNAVAILABLE,
        );
        await expect(codeOf(second)).resolves.toBe(defaultCode(second));
        expect((await setCode(stranger, other, "water")).ok).toBe(true);
      }));

    it("keeps the first code of a fund for that fund only", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);

        await expect(
          setCode(admin, fund, defaultCode(randomUUID())),
        ).resolves.toMatchObject(UNAVAILABLE);
        expect((await setCode(admin, fund, "water")).ok).toBe(true);
        expect((await setCode(admin, fund, defaultCode(fund))).ok).toBe(true);
      }));
  });

  describe("changing a code", () => {
    it("records who changed it, the fund, and the code before and after, and records nothing for the same code", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);
        const saved = await setCode(admin, fund, "water");

        expect(readRow(readRow(saved.rows[0]).r)).toEqual({
          tenant_id: A.tenant,
          id: fund,
          fund_code: "water",
          changed: true,
        });

        const again = await setCode(admin, fund, "water");
        expect(readRow(readRow(again.rows[0]).r).changed).toBe(false);

        const change = {
          before: { fund_code: defaultCode(fund) },
          after: { fund_code: "water" },
        };

        await expect(auditRows(A)).resolves.toEqual({
          audit: [
            {
              user_id: admin.user,
              resource_type: "fund",
              resource_id: fund,
              details: {
                assignment_id: admin.assignment,
                fund_id: fund,
                ...change,
              },
            },
          ],
          commands: [
            {
              actor_user_id: admin.user,
              resource_type: "fund",
              resource_id: fund,
              status: "succeeded",
              command_payload: {
                sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
              },
              result_summary: change,
            },
          ],
        });
      }));

    it("is refused to staff who cannot manage giving settings, to another organization, and to a direct table update", () =>
      inTx(db, async () => {
        const { A, B, admin } = await world();
        const fund = await newFund(A);
        const stranger = await staff(db, B, "admin");

        for (const who of [
          await staff(db, A, "finance"),
          await staff(db, A, "development"),
        ]) {
          await expect(setCode(who, fund, "water")).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(
            asCaller(db, who, FIXED_SQL, [who.tenant]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        await expect(setCode(stranger, fund, "water")).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });
        await expect(
          setCode(stranger, fund, "water", A.tenant),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        const update = "update public.funds set fund_code='water' where id=$1";

        await expect(
          asCaller(db, admin, update, [fund]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        for (const name of ["service_role", "anon"]) {
          await role(db, name);
          await expect(attempt(db, update, [fund])).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await expect(
            attempt(db, SET_SQL, [A.tenant, fund, "water"]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }

        await expect(codeOf(fund)).resolves.toBe(defaultCode(fund));
      }));

    it("is refused for missionary, project, campaign and fee funds", () =>
      inTx(db, async () => {
        const { A, admin, feeA } = await world();
        const missionary = await worker(db, A, "standard");

        for (const fund of [
          feeA,
          await newFund(A, { kind: "missionary", missionary }),
          await newFund(A, { kind: "project" }),
          await newFund(A, { kind: "campaign" }),
        ]) {
          await expect(setCode(admin, fund, "water")).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "fund_not_organization",
          });
        }
      }));

    it("is allowed before the first gift and refused after it", () =>
      inTx(db, async () => {
        const { A, admin, hostsA } = await world();
        const fund = await newFund(A);
        const untouched = await newFund(A);
        expect((await setCode(admin, fund, "water")).ok).toBe(true);
        await expect(fixedCodes(admin)).resolves.not.toContain(fund);

        begun(
          await begin(db, {
            host: hostsA.site,
            lines: [{ fund, amount: 5000 }],
          }),
        );

        await expect(setCode(admin, fund, "wells")).resolves.toMatchObject({
          ok: false,
          code: "23514",
          hint: "fund_code_fixed",
          message:
            "A gift or monthly sign-up already names this fund, so its code can no longer change.",
        });
        await expect(codeOf(fund)).resolves.toBe("water");
        expect((await setCode(admin, fund, "water")).ok).toBe(true);

        const fixed = await fixedCodes(admin);
        expect(fixed).toContain(fund);
        expect(fixed).not.toContain(untouched);
      }));

    it("is refused once a correction of a posted gift names the fund", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const finance = await staff(db, A, "finance");
        const fund = await newFund(A);

        const corrected = await correctFund(A, finance, fund);
        expect(corrected.ok, corrected.message).toBe(true);
        await expect(setCode(admin, fund, "wells")).resolves.toMatchObject({
          ok: false,
          hint: "fund_code_fixed",
        });
        await expect(fixedCodes(admin)).resolves.toContain(fund);
      }));

    it("refuses a code with the legal name of a restricted worker, however it is written", () =>
      inTx(db, async () => {
        const { A, B, admin } = await world();
        const stranger = await staff(db, B, "admin");
        const fund = await newFund(A);
        const elsewhere = await newFund(B);
        await protectedWorker(A, "Jánet Doe");
        await protectedWorker(A, "Zebediah");
        await protectedWorker(A, "Li");

        for (const code of [
          "janet-doe",
          "relief.janet_doe",
          "janetdoe2027",
          "doe-janet",
          "zebediah-relief",
          "zebediah2027",
          "reliefzebediah",
          "zebe-diah",
          "li-relief",
        ]) {
          await expect(setCode(admin, fund, code), code).resolves.toMatchObject(
            UNAVAILABLE,
          );
        }

        expect((await setCode(admin, fund, "janet-relief")).ok).toBe(true);
        expect((await setCode(admin, fund, "relief-2027")).ok).toBe(true);
        expect((await setCode(stranger, elsewhere, "janet-doe")).ok).toBe(true);
      }));

    it.each([
      [
        "the only name of a do-not-publish worker",
        "do_not_publish=true, display_name='Zebediah'",
      ],
      [
        "the public alias of a do-not-publish worker",
        "do_not_publish=true, public_alias='Zebediah'",
      ],
      [
        "a one-word display name that a restricted worker's alias replaces",
        "security_level='restricted', security_level_source='manual', display_name='Zebediah', public_alias='Harbor'",
      ],
    ])("refuses a code with %s", (_whose, change) =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);
        const missionary = await worker(db, A, "standard");
        await db.query(
          `update public.parties set ${change} where id=(select party_id from public.missionaries where id=$1)`,
          [missionary],
        );

        for (const code of [
          "zebediah-relief",
          "zebediah2027",
          "reliefzebediah",
        ]) {
          await expect(setCode(admin, fund, code), code).resolves.toMatchObject(
            UNAVAILABLE,
          );
        }

        expect((await setCode(admin, fund, "harbor-relief")).ok).toBe(true);
      }),
    );

    it("refuses a code with the one-word legal name of a do-not-publish worker", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);
        const missionary = await protectedWorker(A, "Zebediah");
        await db.query(
          "update public.parties set do_not_publish=true, security_level='standard', security_level_source='manual' where id=(select party_id from public.missionaries where id=$1)",
          [missionary],
        );

        await expect(
          setCode(admin, fund, "zebediah2027"),
        ).resolves.toMatchObject(UNAVAILABLE);
      }));

    it("allows a code with the display name that is also a restricted worker's alias", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);
        const missionary = await worker(db, A, "restricted");
        await db.query(
          "insert into private.worker_pseudonym_confirmations (party_id, tenant_id, alias_folded, source) select party_id, tenant_id, 'harbor', 'import' from public.missionaries where id=$1",
          [missionary],
        );
        await db.query(
          "update public.parties set display_name='Harbor', public_alias='Harbor' where id=(select party_id from public.missionaries where id=$1)",
          [missionary],
        );

        expect((await setCode(admin, fund, "harbor-relief")).ok).toBe(true);
      }));

    it("gives one answer for a code that is taken, reserved for another fund, or names a private worker", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const first = await newFund(A);
        const second = await newFund(A);
        await protectedWorker(A, "Janet Doe");
        expect((await setCode(admin, first, "water")).ok).toBe(true);

        const taken = await setCode(admin, second, "water");

        const reserved = await setCode(
          admin,
          second,
          defaultCode(randomUUID()),
        );

        const named = await setCode(admin, second, "janet-doe");

        expect(taken).toMatchObject(UNAVAILABLE);
        expect(reserved).toEqual(taken);
        expect(named).toEqual(taken);
      }));

    it("asks whether a code is fixed only for the organization the command works for", () =>
      inTx(db, async () => {
        const { A, B } = await world();
        const fund = await newFund(B);
        await db.query(
          `create or replace function private.fund_has_money_history(p_tenant_id uuid, p_fund_id uuid)
           returns boolean language sql stable security definer set search_path = '' as 'select false'`,
        );
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          A.tenant,
        ]);
        await role(db, "tenant_guard");

        const ask = "select private.fund_code_is_fixed($1, $2) as fixed";

        for (const values of [
          [B.tenant, fund],
          [null, fund],
        ]) {
          await expect(attempt(db, ask, values)).resolves.toMatchObject({
            ok: false,
            code: "42501",
            message: "tenant_guard: tenant mismatch",
          });
        }

        await expect(
          attempt(db, ask, [A.tenant, A.fund]),
        ).resolves.toMatchObject({ ok: true, rows: [{ fixed: false }] });
        await role(db, null);
      }));
  });

  describe("the migration", () => {
    it("rolls back without losing a code, and gives every fund made before it a code when it runs", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const fund = await newFund(A);
        expect((await setCode(admin, fund, "water")).ok).toBe(true);
        await role(db, null);
        await db.query(insideTransaction(`rollback_${MIGRATION}`));
        await expect(codeOf(fund)).resolves.toBe("water");

        const later = await newFund(A);
        await expect(codeOf(later)).resolves.toBe(defaultCode(later));

        const grants = await db.query(
          `select has_column_privilege('tenant_guard','public.funds','fund_code','SELECT') as read,
                  has_column_privilege('tenant_guard','public.funds','fund_code','UPDATE') as write`,
        );

        expect(grants.rows).toEqual([{ read: true, write: false }]);
        const finance = await staff(db, A, "finance");
        const corrected = await correctFund(A, finance, later);
        expect(corrected.ok, corrected.message).toBe(true);
        await role(db, null);

        await db.query(
          `drop trigger funds_default_fund_code on public.funds;
           drop function private.funds_default_fund_code();
           alter table public.funds drop column fund_code;
           delete from public.field_policies where record_type='funds' and field_key='fund_code'`,
        );

        const start = randomUUID().slice(0, 34);

        const pair = [
          await newFund(A, { id: `${start}01` }),
          await newFund(A, { id: `${start}02` }),
        ];

        await db.query(insideTransaction(MIGRATION));

        for (const id of [fund, later, ...pair]) {
          await expect(codeOf(id)).resolves.toBe(defaultCode(id));
        }

        const { rows } = await db.query(
          "select count(*)::int as funds, count(distinct (tenant_id, fund_code))::int as codes from public.funds",
        );

        const counts = readRow(rows[0]);
        expect(counts.codes).toBe(counts.funds);
      }));

    it("stops while the table is in use, and lets nobody wait behind it", async () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      const runner = new Client({ connectionString: ADMIN_URL });
      await Promise.all([holder.connect(), runner.connect()]);

      try {
        await holder.query("begin");
        await holder.query("lock table public.funds in access share mode");

        const run = attemptFile(runner);
        const reads: number[] = [];

        for (let read = 0; read < 10; read++) {
          const startedAt = performance.now();
          await db.query("select count(*) from public.funds");
          reads.push(performance.now() - startedAt);
          await setTimeout(100);
        }

        expect(Math.max(...reads)).toBeLessThan(2000);
        await expect(run).resolves.toMatchObject({
          code: "55P03",
          message: "al696_fund_code_busy",
        });
      } finally {
        await runner.query("rollback");
        await holder.query("rollback");
        await Promise.all([runner.end(), holder.end()]);
      }
    }, 60_000);
  });
});
