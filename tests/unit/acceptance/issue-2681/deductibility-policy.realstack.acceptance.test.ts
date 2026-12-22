import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  begin,
  begun,
  enterAs,
  inTx,
  rest2aWorld,
  role,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { GiftLine, Side, Staff } from "./wp8a-rest2a-harness";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

const REASON = "Reviewed with the office";

const FUND_SQL =
  "select public.set_fund_deductibility($1,$2,$3::jsonb,$4) as r";

const DEFAULT_SQL = "select public.set_deductibility_default($1,$2,$3,$4) as r";

const LINE_SQL =
  "select public.set_gift_line_deductibility($1,$2,$3::jsonb,$4) as r";

const DINNER = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 4000,
  quid_pro_quo: "A dinner seat",
};

const RAFFLE = { deductibility_policy: "non_deductible" };

const LAPTOP = {
  deductibility_policy: "in_kind",
  in_kind_description: "A used laptop",
};

const ANSWER_COLUMNS = [
  "deductibility_policy",
  "goods_services_fmv",
  "quid_pro_quo",
  "in_kind_description",
];

const json = (value: unknown) =>
  value === null ? null : JSON.stringify(value);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("what the donor receives in return", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const world = async () => {
    const seeded = await rest2aWorld(db);
    const finance = await staff(db, seeded.A, "finance");
    const admin = await staff(db, seeded.A, "admin");

    return { ...seeded, finance, admin };
  };

  const setFund = (
    who: Staff,
    fund: string,
    answer: unknown,
    reason = REASON,
    tenant = who.tenant,
  ) => asCaller(db, who, FUND_SQL, [tenant, fund, json(answer), reason]);

  const setDefault = (
    who: Staff,
    entity: string | null,
    policy: string | null,
    reason = REASON,
  ) => asCaller(db, who, DEFAULT_SQL, [who.tenant, entity, policy, reason]);

  const setLine = (
    who: Staff,
    line: string,
    answer: unknown,
    reason = REASON,
  ) => asCaller(db, who, LINE_SQL, [who.tenant, line, json(answer), reason]);

  const giftOf = async (host: string, lines: GiftLine[], fee = 0) =>
    begun(await begin(db, { host, lines, fee })).donation_id;

  const linesOf = async (donation: string) => {
    await role(db, null);

    return readRows(
      (
        await db.query(
          "select id, amount::int, fund_id, line_number from public.donation_intake_lines where donation_id=$1 order by line_number",
          [donation],
        )
      ).rows,
    );
  };

  const firstLine = async (donation: string) =>
    readRowId((await linesOf(donation))[0]);

  const inputs = async (who: Staff, donation: string) => {
    const read = await asCaller(
      db,
      who,
      "select public.gift_deductibility_inputs($1,$2) as r",
      [who.tenant, donation],
    );

    expect(read.ok, read.message).toBe(true);

    return readRow(read.rows[0]?.r);
  };

  const audits = async (side: Side, action: string) => {
    await role(db, null);

    return readRows(
      (
        await db.query(
          "select user_id, resource_type, resource_id, details from public.audit_logs where tenant_id=$1 and action=$2 order by created_at, (details->>'after') is null",
          [side.tenant, action],
        )
      ).rows,
    );
  };

  describe("the columns", () => {
    it("starts every fund without an answer and accepts only the four policies", () =>
      inTx(db, async () => {
        const { A } = await world();
        await role(db, null);

        const before = await db.query(
          "select deductibility_policy p, goods_services_fmv v, quid_pro_quo q, in_kind_description k from public.funds where id=$1",
          [A.fund],
        );

        expect(before.rows).toEqual([{ p: null, v: null, q: null, k: null }]);

        const set = (assignment: string) =>
          attempt(db, `update public.funds set ${assignment} where id=$1`, [
            A.fund,
          ]);

        const refused = [
          "deductibility_policy='religious'",
          "deductibility_policy='has_goods_services'",
          "deductibility_policy='has_goods_services', quid_pro_quo='A mug'",
          "deductibility_policy='has_goods_services', quid_pro_quo='A mug', goods_services_fmv=0",
          "deductibility_policy='has_goods_services', quid_pro_quo=' ', goods_services_fmv=100",
          "deductibility_policy='in_kind'",
          "deductibility_policy='in_kind', in_kind_description='A laptop', goods_services_fmv=100",
          "deductibility_policy='fully_deductible', goods_services_fmv=100",
          "quid_pro_quo='A mug'",
        ];

        for (const assignment of refused) {
          await expect(set(assignment), assignment).resolves.toMatchObject({
            ok: false,
            code: "23514",
          });
        }

        await expect(
          set("deductibility_policy='non_deductible'"),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("leaves every other fact of an intake line sealed", () =>
      inTx(db, async () => {
        const { A, hostsA } = await world();

        const donation = await giftOf(hostsA.site, [
          { fund: A.fund, amount: 5000 },
        ]);

        await role(db, null);

        const { rows } = await db.query(
          `select column_name as name, udt_name as type
             from information_schema.columns
            where table_schema='public' and table_name='donation_intake_lines'
              and column_name <> all($1)
            order by ordinal_position`,
          [ANSWER_COLUMNS],
        );

        const facts = z
          .array(z.object({ name: z.string(), type: z.string() }))
          .parse(rows);

        const changed = new Map([
          ["uuid", () => "gen_random_uuid()"],
          ["bool", (name: string) => `not ${name}`],
          ["int2", (name: string) => `${name} + 1`],
          ["int4", (name: string) => `${name} + 1`],
          ["int8", (name: string) => `${name} + 1`],
          ["text", (name: string) => `coalesce(${name}, '') || 'x'`],
          ["timestamptz", (name: string) => `${name} + interval '1 day'`],
        ]);

        expect(facts.map(({ name }) => name)).toEqual(
          expect.arrayContaining(["amount", "fund_id", "legal_entity_id"]),
        );

        for (const assignment of [
          ...facts.map(({ name, type }) => {
            const change = changed.get(type);
            assert.isDefined(change, `no change known for ${name} ${type}`);

            return `${name} = ${change(name)}`;
          }),
          "deductibility_policy='non_deductible', amount = amount + 1",
        ]) {
          await expect(
            attempt(
              db,
              `update public.donation_intake_lines set ${assignment} where donation_id=$1`,
              [donation],
            ),
            assignment,
          ).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "donation_intake_lines_sealed",
          });
        }

        await expect(
          attempt(
            db,
            "delete from public.donation_intake_lines where donation_id=$1",
            [donation],
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
      }));

    it("lets no request role write an answer outside the commands", () =>
      inTx(db, async () => {
        const { A, hostsA, finance } = await world();

        const donation = await giftOf(hostsA.site, [
          { fund: A.fund, amount: 5000 },
        ]);

        for (const [sql, id] of [
          [
            "update public.funds set deductibility_policy='non_deductible' where id=$1",
            A.fund,
          ],
          [
            "update public.donation_intake_lines set deductibility_policy='non_deductible' where donation_id=$1",
            donation,
          ],
          [
            "update public.legal_entities set deductibility_policy='non_deductible' where id=$1",
            A.entity,
          ],
        ] as const) {
          await expect(asCaller(db, finance, sql, [id])).resolves.toMatchObject(
            { ok: false, code: "42501" },
          );
          await role(db, "service_role");
          await expect(attempt(db, sql, [id])).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
          await role(db, null);
        }
      }));
  });

  describe("the fund's answer", () => {
    it("is saved by an administrator with its description and value, and the audit log keeps who, why and what was there", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        const saved = await setFund(admin, A.fund, DINNER);
        expect(saved.ok, saved.message).toBe(true);
        expect(readRow(saved.rows[0]?.r)).toMatchObject({
          fund_id: A.fund,
          answer: DINNER,
        });
        expect((await setFund(admin, A.fund, null)).ok).toBe(true);
        await expect(audits(A, "fund_deductibility_set")).resolves.toEqual([
          {
            user_id: admin.user,
            resource_type: "fund",
            resource_id: A.fund,
            details: {
              assignment_id: admin.assignment,
              before: null,
              after: DINNER,
              reason: REASON,
            },
          },
          expect.objectContaining({
            details: expect.objectContaining({ before: DINNER, after: null }),
          }),
        ]);
      }));

    it("is refused to Finance and other staff who cannot manage giving settings, to another organization, and for the fee fund", () =>
      inTx(db, async () => {
        const { A, B, feeA, finance, admin } = await world();
        const mobilizer = await staff(db, A, "development");
        const stranger = await staff(db, B, "admin");

        for (const refused of [mobilizer, finance]) {
          await expect(setFund(refused, A.fund, RAFFLE)).resolves.toMatchObject(
            { ok: false, code: "42501" },
          );
        }

        await expect(setFund(stranger, A.fund, RAFFLE)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });
        await expect(
          setFund(stranger, A.fund, RAFFLE, REASON, A.tenant),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(setFund(admin, feeA, RAFFLE)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });
        await expect(setFund(admin, A.fund, RAFFLE)).resolves.toMatchObject({
          ok: true,
        });
      }));

    it("needs a reason and a complete answer", () =>
      inTx(db, async () => {
        const { A, admin } = await world();
        await expect(
          setFund(admin, A.fund, RAFFLE, "no"),
        ).resolves.toMatchObject({
          ok: false,
          code: "22023",
          message: "deductibility_reason_invalid",
        });

        for (const answer of [
          { deductibility_policy: "religious" },
          { deductibility_policy: "has_goods_services", quid_pro_quo: "A mug" },
          { ...DINNER, goods_services_fmv: 12.5 },
          { ...DINNER, goods_services_fmv: "4000" },
          { ...LAPTOP, goods_services_fmv: 100 },
          { ...RAFFLE, note: "extra" },
          [],
          "in_kind",
        ]) {
          await expect(
            setFund(admin, A.fund, answer),
            JSON.stringify(answer),
          ).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "deductibility_answer_invalid",
          });
        }
      }));
  });

  describe("the defaults", () => {
    it("are kept for each issuer and for the organization, and the organization keeps its other settings", () =>
      inTx(db, async () => {
        const { A, B, admin } = await world();
        await role(db, null);
        await db.query(
          `update public.tenants set org_settings='{"kept":true}' where id=$1`,
          [A.tenant],
        );
        expect((await setDefault(admin, A.entity, "non_deductible")).ok).toBe(
          true,
        );
        expect((await setDefault(admin, null, "fully_deductible")).ok).toBe(
          true,
        );

        const read = await asCaller(
          db,
          admin,
          "select public.deductibility_defaults($1) as r",
          [A.tenant],
        );

        const answer = readRow(read.rows[0]?.r);
        expect(answer.tenant_default).toBe("fully_deductible");
        const entities = answer.legal_entities;
        expect(entities).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: A.entity,
              deductibility_policy: "non_deductible",
            }),
            expect.objectContaining({
              id: A.otherEntity,
              deductibility_policy: null,
            }),
          ]),
        );
        expect(JSON.stringify(entities)).not.toContain(B.entity);
        await role(db, null);

        const kept = await db.query(
          "select org_settings s from public.tenants where id=$1",
          [A.tenant],
        );

        expect(kept.rows).toEqual([
          { s: { kept: true, deductibility_policy: "fully_deductible" } },
        ]);

        expect((await setDefault(admin, null, null)).ok).toBe(true);
        await role(db, null);

        const cleared = await db.query(
          "select org_settings s from public.tenants where id=$1",
          [A.tenant],
        );

        expect(cleared.rows).toEqual([{ s: { kept: true } }]);
        const logged = await audits(A, "deductibility_default_set");
        expect(logged).toHaveLength(3);
        expect(logged).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              resource_type: "legal_entity",
              resource_id: A.entity,
              details: expect.objectContaining({
                before: null,
                after: "non_deductible",
                reason: REASON,
              }),
            }),
            expect.objectContaining({
              resource_type: "tenant",
              resource_id: A.tenant,
              details: expect.objectContaining({
                before: null,
                after: "fully_deductible",
              }),
            }),
            expect.objectContaining({
              resource_type: "tenant",
              resource_id: A.tenant,
              details: expect.objectContaining({
                before: "fully_deductible",
                after: null,
              }),
            }),
          ]),
        );
      }));

    it("cannot describe goods, name another organization's issuer, or be set or read without the right", () =>
      inTx(db, async () => {
        const { A, B, finance, admin } = await world();
        const mobilizer = await staff(db, A, "development");

        for (const policy of ["has_goods_services", "in_kind", "other"]) {
          await expect(setDefault(admin, null, policy)).resolves.toMatchObject({
            ok: false,
            code: "22023",
            message: "deductibility_answer_invalid",
          });
        }

        await expect(
          setDefault(admin, B.entity, "non_deductible"),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        for (const refused of [mobilizer, finance]) {
          for (const entity of [null, A.entity]) {
            await expect(
              setDefault(refused, entity, "non_deductible"),
            ).resolves.toMatchObject({ ok: false, code: "42501" });
          }

          await expect(
            asCaller(
              db,
              refused,
              "select public.deductibility_defaults($1) as r",
              [A.tenant],
            ),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }

        await role(db, null);
        await expect(
          attempt(
            db,
            `update public.tenants set org_settings='{"deductibility_policy":"in_kind"}' where id=$1`,
            [A.tenant],
          ),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
      }));
  });

  describe("the answer for one gift line", () => {
    it("is read by Finance beside the fund's answer and both defaults, so that each step of the precedence is known", () =>
      inTx(db, async () => {
        const { A, hostsA, finance, admin } = await world();
        const missionary = await worker(db, A, "standard");
        await setFund(admin, A.fund, DINNER);
        await setDefault(admin, A.entity, "fully_deductible");

        const donation = await giftOf(
          hostsA.site,
          [
            { fund: A.fund, amount: 10_000 },
            { missionary, amount: 2500 },
          ],
          300,
        );

        const [first] = await linesOf(donation);
        const lineId = readRowId(first);
        expect((await setLine(finance, lineId, LAPTOP)).ok).toBe(true);
        const read = await inputs(finance, donation);
        expect(read).toMatchObject({
          currency: "usd",
          legal_entity_default: "fully_deductible",
          tenant_default: null,
        });
        expect(read.lines).toEqual([
          expect.objectContaining({
            line_id: lineId,
            line_number: 1,
            amount: 10_000,
            is_fee_cover: false,
            override: LAPTOP,
            fund: { id: A.fund, answer: DINNER },
          }),
          expect.objectContaining({ amount: 2500, override: null, fund: null }),
          expect.objectContaining({
            amount: 300,
            is_fee_cover: true,
            override: null,
          }),
        ]);

        expect((await setLine(finance, lineId, null)).ok).toBe(true);
        expect((await inputs(finance, donation)).lines).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ line_id: lineId, override: null }),
          ]),
        );
        await expect(
          audits(A, "gift_line_deductibility_set"),
        ).resolves.toMatchObject([
          {
            user_id: finance.user,
            resource_type: "donation_intake_line",
            resource_id: lineId,
            details: {
              donation_id: donation,
              before: null,
              after: LAPTOP,
              reason: REASON,
            },
          },
          { details: { before: LAPTOP, after: null } },
        ]);
      }));

    it("does not take a whole-dollar amount: a described gift keeps its exact cents", () =>
      inTx(db, async () => {
        const { A, hostsA, finance } = await world();

        const donation = await giftOf(hostsA.site, [
          { fund: A.fund, amount: 5037 },
        ]);

        expect(
          (await setLine(finance, await firstLine(donation), LAPTOP)).ok,
        ).toBe(true);
        expect((await linesOf(donation))[0]).toMatchObject({ amount: 5037 });
      }));

    it("never crosses an organization, and staff without the right can neither read nor set it", () =>
      inTx(db, async () => {
        const { A, B, hostsA, finance } = await world();

        const donation = await giftOf(hostsA.site, [
          { fund: A.fund, amount: 5000 },
        ]);

        const line = await firstLine(donation);
        const stranger = await staff(db, B, "admin");
        const mobilizer = await staff(db, A, "development");
        const read = "select public.gift_deductibility_inputs($1,$2) as r";
        await expect(setLine(stranger, line, RAFFLE)).resolves.toMatchObject({
          ok: false,
          code: "P0002",
        });
        await expect(
          asCaller(db, stranger, read, [B.tenant, donation]),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });
        await expect(
          asCaller(db, stranger, read, [A.tenant, donation]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(setLine(mobilizer, line, RAFFLE)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        await expect(
          asCaller(db, mobilizer, read, [A.tenant, donation]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        await expect(
          setLine(finance, randomUUID(), RAFFLE),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        await enterAs(db, "tenant_guard", B.tenant);

        const crossed = await db.query(
          "update public.donation_intake_lines set deductibility_policy='non_deductible' where id=$1",
          [line],
        );

        expect(crossed.rowCount).toBe(0);
        await role(db, null);
      }));

    it("changes no money: the intake still balances and the donor's lines are the same", () =>
      inTx(db, async () => {
        const { A, hostsA, finance } = await world();

        const donation = await giftOf(hostsA.site, [
          { fund: A.fund, amount: 10_000 },
        ]);

        const before = await linesOf(donation);
        await setLine(finance, await firstLine(donation), DINNER);
        await db.query("set constraints all immediate");
        await expect(linesOf(donation)).resolves.toEqual(before);
        expect(readText(before[0]?.fund_id)).toBe(A.fund);
      }));
  });
});
