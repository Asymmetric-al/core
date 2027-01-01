import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  feeFund,
  launch,
  role,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import { booksSince } from "../issue-3702/accounting-periods-harness";
import {
  RESTRICTED,
  decide,
  termsKit,
} from "../issue-3702/donor-terms-harness";
import { linesFor, postedFor } from "../issue-3702/posted-gifts-harness";
import { addEntity, oneEntityTenant } from "./accounting-doorway-harness";
import {
  copyOfDatabase,
  copyWithTermsOwner,
} from "./accounting-effects-harness";
import {
  included,
  listOf,
  mapFunds,
  release,
  releasing,
  reviewOf,
  settle,
  withTwoReleaseSessions,
} from "./accounting-release-harness";
import {
  admissions,
  allDarkBut,
  declare,
  hoursFromNow,
  tryDeclare,
} from "./accounting-source-readiness-harness";
import type { Declaration, Scope } from "./accounting-source-readiness-harness";
import {
  CHECK,
  GUARDED,
  TRAIL,
  allowedEntryKinds,
  check,
  countOf,
  daytime,
  dueAt,
  dueList,
  dueMilliseconds,
  givingTrail,
  hoursAfter,
  inTxAlone,
  inZone,
  manyGifts,
  quickestOfThree,
  reasonsOf,
  rulesInCatalog,
  stateOf,
  tableRows,
  takeAway,
  tryCheck,
  unguarded,
} from "./giving-declares-harness";
import type { Guarded, Rows } from "./giving-declares-harness";
import { ENTRY_KINDS, FUNCTIONS, LEFT_OUT, RULES } from "./giving-rules";

const DAY = 24;

const DIGEST = /^[0-9a-f]{64}$/u;

const READY = { outcome: "ready", recorded: true, faults: [] };

const FAULT = { outcome: "fault_found", recorded: true };

const provedDaysAgo = (days: number): Declaration => ({
  provedAt: hoursFromNow(-days * DAY),
  validUntil: hoursFromNow((35 - days) * DAY),
});

const declared = (db: Client, scope: Scope, given: Declaration = {}) =>
  declare(db, scope, "posted_contributions", given);

const ATTRIBUTION = new Set([
  "posted_gifts.tenant_id",
  "posted_gifts.legal_entity_id",
  "posted_gifts.currency",
  "posted_gifts.posted_gifts_legal_entity_currency_fk",
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-695: Giving says itself that its posted gifts are ready for accounting",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const giving = async () => {
      const kit = termsKit(db);
      const { A, admin } = await kit.world();
      const org = { ...A, admin, finance: admin };

      return {
        kit,
        org,
        gift: async () => await kit.gift(org, [{ fund: A.fund, amount: 5000 }]),
      };
    };

    describe("ready without anybody's help", () => {
      it("makes an entity without a gift ready, in Giving's name, for 35 days, and only this family", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toStrictEqual({
            ...READY,
            gifts: 0,
            lines: 0,
            entries: 0,
            dating_facts: 0,
          });
          const trail = await givingTrail(db, org);
          const digest = readText(trail[0]?.evidence_sha256);
          expect(digest).toMatch(DIGEST);
          expect(trail).toEqual([
            {
              revision: 1,
              environment: "disposable",
              is_enabled: true,
              owner_domain: "contributions",
              contract_version: 1,
              attributes_legal_entity: true,
              occurrence_types: ["posted_contribution"],
              evidence_sha256: digest,
              change_reason: "contract_certified",
              recorded_by: "giving:posted-gifts-contract",
              holds: "35 days",
            },
          ]);
          await expect(admissions(db, org)).resolves.toEqual(
            allDarkBut({ posted_contributions: "ready" }),
          );
          await daytime(db, org.entity);
          await expect(dueList(db)).resolves.not.toContain(org.entity);
        }));

      it("makes a second legal entity that came later ready by itself", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
          await daytime(db, org.entity);
          const second = await addEntity(db, org.tenant);
          const later = { tenant: org.tenant, entity: second };
          await expect(stateOf(db, later)).resolves.toBe("not_recorded");
          await expect(dueList(db)).resolves.toContain(second);
          await expect(dueList(db)).resolves.not.toContain(org.entity);
          await expect(check(db, second)).resolves.toMatchObject(READY);
          await expect(stateOf(db, later)).resolves.toBe("ready");
        }));

      it("records nothing again while the check is younger than seven days", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            outcome: "ready",
            recorded: false,
          });
          await expect(countOf(db, org)).resolves.toBe(1);
        }));

      it("answers unknown_anchor for an entity that does not exist", () =>
        inTxAlone(db, async () => {
          await expect(check(db, randomUUID())).resolves.toStrictEqual({
            outcome: "unknown_anchor",
          });
        }));

      it("keeps the entity ready with gifts that accounting must hold back for their own reasons", () =>
        inTxAlone(db, async () => {
          const kit = termsKit(db);

          const org = await kit.books({ confirmed: false, ready: false });
          await booksSince(db, 3, org);
          await mapFunds(db, org);
          const fund = await kit.fund(org);
          const undecided = await kit.gift(org, [{ fund, amount: 2550 }]);
          const unsaved = await kit.gift(org, [{ fund, amount: 2600 }]);
          await kit.changeLines(unsaved, "null");
          const undated = await kit.gift(org, [{ fund, amount: 2700 }]);
          await unguarded(db, ["contribution_dating_facts"], () =>
            tableRows(
              db,
              "DELETE FROM public.contribution_dating_facts WHERE posted_gift_id = $1",
              [undated],
            ),
          );
          const foreign = await kit.gift(org, [{ fund, amount: 2800 }]);
          await unguarded(
            db,
            ["posted_gifts", "posted_gift_lines", "contribution_dating_facts"],
            () =>
              tableRows(
                db,
                `WITH gift AS (
                   UPDATE public.posted_gifts SET currency = 'eur' WHERE id = $1
                 ), lines AS (
                   UPDATE public.posted_gift_lines SET currency = 'eur' WHERE posted_gift_id = $1
                 )
                 UPDATE public.contribution_dating_facts SET currency = 'eur' WHERE posted_gift_id = $1`,
                [foreign],
              ),
          );
          await kit.importedGift(org, [2900]);
          const checked = await check(db, org.entity);
          expect(checked).toMatchObject({ ...READY, gifts: 5 });
          await expect(stateOf(db, org)).resolves.toBe("ready");

          const seen = new Map(
            listOf((await reviewOf(db, org)).gifts).map((gift) => [
              gift.posted_gift_id,
              gift.reason,
            ]),
          );

          expect(
            [undecided, unsaved, undated, foreign].map((id) => seen.get(id)),
          ).toStrictEqual([
            "gift_with_undecided_terms",
            "gift_with_undecided_terms",
            "gift_date_basis_not_recorded",
            "gift_in_other_currency",
          ]);
        }));

      it(
        "checks 100,000 gifts in under three seconds, and lets the database list who is due in under 50 ms",
        () =>
          inTxAlone(db, async () => {
            const { kit, org } = await giving();
            const { id: donor } = await kit.giver(org);
            await manyGifts(db, { ...org, donor }, 100_000);
            let counts = {};

            const proof = await quickestOfThree(async () => {
              counts = await check(db, org.entity);
            });

            expect(counts).toStrictEqual({
              ...READY,
              recorded: false,
              gifts: 100_000,
              lines: 200_000,
              entries: 0,
              dating_facts: 100_000,
            });
            expect(proof).toBeLessThan(3000);

            await expect(dueMilliseconds(db)).resolves.toBeLessThan(50);
          }),
        180_000,
      );
    });

    describe("a rule that is gone", () => {
      it.each(RULES)(
        "stops the entity without $name of $table, once, and starts it again when it is back",
        (rule) =>
          inTxAlone(db, async () => {
            const { org, gift } = await giving();
            await gift();
            await expect(check(db, org.entity)).resolves.toMatchObject(READY);
            const putBack = await takeAway(db, rule);
            const name = `${rule.table}.${rule.name}`;

            const broken = {
              ...FAULT,
              faults: [`rule:${name}`],
              gifts: 1,
            };

            await expect(check(db, org.entity)).resolves.toMatchObject(broken);
            await expect(check(db, org.entity)).resolves.toMatchObject({
              ...broken,
              recorded: false,
            });
            await expect(stateOf(db, org)).resolves.toBe("disabled");
            const trail = await givingTrail(db, org);
            expect(trail).toHaveLength(2);
            expect(trail[1]).toMatchObject({
              is_enabled: false,
              change_reason: "fault_found",
              attributes_legal_entity: !ATTRIBUTION.has(name),
            });
            await expect(dueList(db)).resolves.toContain(org.entity);
            await db.query(putBack);
            await expect(check(db, org.entity)).resolves.toMatchObject(READY);
            await expect(stateOf(db, org)).resolves.toBe("ready");
            await expect(reasonsOf(db, org)).resolves.toEqual([
              "contract_certified",
              "fault_found",
              "contract_certified",
            ]);
          }),
      );

      it("knows every rule of these tables: each is in the check, or left out for a reason", () =>
        inTxAlone(db, async () => {
          const inCheck = RULES.filter(
            ({ kind }) => kind !== "column" && kind !== "function",
          ).map(({ table, name }) => `${table}.${name}`);

          const leftOut = Object.entries(LEFT_OUT).flatMap(([table, names]) =>
            Object.keys(names).map((name) => `${table}.${name}`),
          );

          const found = await rulesInCatalog(db, Object.keys(LEFT_OUT));
          expect(found.toSorted()).toEqual([...inCheck, ...leftOut].toSorted());

          const behind = await tableRows(
            db,
            `SELECT DISTINCT p.proname AS name FROM pg_trigger AS g
               JOIN pg_proc AS p ON p.oid = g.tgfoid
              WHERE NOT g.tgisinternal
                AND g.tgrelid::regclass::text || '.' || g.tgname = ANY ($1)`,
            [inCheck],
          );

          expect(behind.map(({ name }) => readText(name)).toSorted()).toEqual(
            FUNCTIONS.toSorted(),
          );

          const kinds = await allowedEntryKinds(db);
          expect(new Set(kinds)).toEqual(new Set(ENTRY_KINDS));
        }));

      it.each<[string, string, string]>([
        [
          "a foreign key without the entity",
          "posted_gift_lines.posted_gift_lines_fund_fk",
          `ALTER TABLE public.posted_gift_lines DROP CONSTRAINT posted_gift_lines_fund_fk,
             ADD CONSTRAINT posted_gift_lines_fund_fk FOREIGN KEY (tenant_id, fund_id)
                 REFERENCES public.funds (tenant_id, id)`,
        ],
        [
          "a foreign key to another table",
          "posted_gifts.posted_gifts_binding_fk",
          `ALTER TABLE public.posted_gifts DROP CONSTRAINT posted_gifts_binding_fk,
             ADD CONSTRAINT posted_gifts_binding_fk FOREIGN KEY (tenant_id, payment_account_binding_id)
                 REFERENCES public.donors (tenant_id, id)`,
        ],
        [
          "a check that is always true",
          "posted_gifts.posted_gifts_amount_check",
          `ALTER TABLE public.posted_gifts DROP CONSTRAINT posted_gifts_amount_check,
             ADD CONSTRAINT posted_gifts_amount_check CHECK (true)`,
        ],
        [
          "a check of another column",
          "posted_gift_lines.posted_gift_lines_amount_check",
          `ALTER TABLE public.posted_gift_lines DROP CONSTRAINT posted_gift_lines_amount_check,
             ADD CONSTRAINT posted_gift_lines_amount_check CHECK (line_number > 0)`,
        ],
        [
          "a check under the name of a unique rule",
          "posted_gift_entries.posted_gift_entries_source_unique",
          `ALTER TABLE public.posted_gift_entries DROP CONSTRAINT posted_gift_entries_source_unique,
             ADD CONSTRAINT posted_gift_entries_source_unique
                 CHECK (tenant_id IS NOT NULL AND posted_gift_id IS NOT NULL
                        AND entry_kind IS NOT NULL AND source_key IS NOT NULL)`,
        ],
        [
          "a unique rule with one column more",
          "posted_gifts.posted_gifts_source_occurrence_unique",
          `ALTER TABLE public.posted_gifts DROP CONSTRAINT posted_gifts_source_occurrence_unique,
             ADD CONSTRAINT posted_gifts_source_occurrence_unique
                 UNIQUE (tenant_id, source_occurrence_key, posting_kind, id)`,
        ],
        [
          "an index that isn't unique",
          "posted_gifts.posted_gifts_tenant_donation_unique",
          `DROP INDEX public.posted_gifts_tenant_donation_unique;
           CREATE INDEX posted_gifts_tenant_donation_unique
             ON public.posted_gifts (tenant_id, donation_id) WHERE donation_id IS NOT NULL`,
        ],
        [
          "a unique index with an expression more",
          "posted_gifts.posted_gifts_tenant_staged_gift_unique",
          `DROP INDEX public.posted_gifts_tenant_staged_gift_unique;
           CREATE UNIQUE INDEX posted_gifts_tenant_staged_gift_unique
             ON public.posted_gifts (tenant_id, staged_gift_id, (id::text)) WHERE staged_gift_id IS NOT NULL`,
        ],
        [
          "an index that PostgreSQL calls invalid",
          "posted_gifts.posted_gifts_tenant_donation_unique",
          `UPDATE pg_index SET indisvalid = false
            WHERE indexrelid = 'public.posted_gifts_tenant_donation_unique'::regclass`,
        ],
        [
          "a trigger with another function",
          "posted_gifts.posted_gifts_insert_guard",
          `DROP TRIGGER posted_gifts_insert_guard ON public.posted_gifts;
           CREATE TRIGGER posted_gifts_insert_guard BEFORE INSERT ON public.posted_gifts
             FOR EACH ROW EXECUTE FUNCTION private.block_disputed_posting()`,
        ],
        [
          "a trigger that misses deletes",
          "posted_gift_successors.posted_gift_successors_no_mutate",
          `DROP TRIGGER posted_gift_successors_no_mutate ON public.posted_gift_successors;
           CREATE TRIGGER posted_gift_successors_no_mutate BEFORE UPDATE ON public.posted_gift_successors
             FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
           ALTER TABLE public.posted_gift_successors ENABLE ALWAYS TRIGGER posted_gift_successors_no_mutate`,
        ],
        [
          "a trigger for one column only",
          "posted_gift_lines.posted_gift_lines_no_mutate",
          `DROP TRIGGER posted_gift_lines_no_mutate ON public.posted_gift_lines;
           CREATE TRIGGER posted_gift_lines_no_mutate BEFORE UPDATE OF fund_id OR DELETE ON public.posted_gift_lines
             FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
           ALTER TABLE public.posted_gift_lines ENABLE ALWAYS TRIGGER posted_gift_lines_no_mutate`,
        ],
        [
          "a trigger with a condition it never had",
          "posted_gift_entries.posted_gift_entries_number",
          `DROP TRIGGER posted_gift_entries_number ON public.posted_gift_entries;
           CREATE TRIGGER posted_gift_entries_number BEFORE INSERT ON public.posted_gift_entries
             FOR EACH ROW WHEN (false) EXECUTE FUNCTION private.number_posted_gift_entry()`,
        ],
        [
          "a trigger whose condition is never true",
          "posted_gifts.posted_gifts_check_disputes",
          `DROP TRIGGER posted_gifts_check_disputes ON public.posted_gifts;
           CREATE TRIGGER posted_gifts_check_disputes BEFORE INSERT ON public.posted_gifts
             FOR EACH ROW WHEN (false) EXECUTE FUNCTION private.block_disputed_posting()`,
        ],
      ])("does not take %s for the rule", (_, name, sql) =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await db.query(sql);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: [`rule:${name}`],
          });
        }),
      );

      it.each<[string, (table: string) => string]>([
        [
          "gone",
          (table) => `DROP POLICY tenant_guard_isolation ON public.${table}`,
        ],
        [
          "one that shows nothing",
          (table) =>
            `ALTER POLICY tenant_guard_isolation ON public.${table} USING (false)`,
        ],
        [
          "narrowed by a second one",
          (table) =>
            `CREATE POLICY narrower ON public.${table} AS RESTRICTIVE FOR SELECT
               TO tenant_guard USING (false)`,
        ],
        [
          "narrowed by a second one for everybody",
          (table) =>
            `CREATE POLICY narrower ON public.${table} AS RESTRICTIVE FOR ALL
               TO PUBLIC USING (false)`,
        ],
      ])(
        "never says ready over rows it can't see: the read policy is %s",
        (_, change) =>
          inTxAlone(db, async () => {
            const { org, gift } = await giving();
            await gift();

            for (const table of GUARDED) {
              await db.query("SAVEPOINT policy");
              await db.query(change(table));
              const answer = await check(db, org.entity);
              expect(answer.outcome, table).toBe("fault_found");
              expect(answer.faults, table).toContain(
                `rule:${table}.tenant_guard_isolation`,
              );
              await db.query("ROLLBACK TO SAVEPOINT policy");
            }
          }),
      );

      it("does not take a rule that is not validated, or whose checks are switched off, for a rule", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);

          const putBack = await takeAway(db, {
            table: "posted_gift_lines",
            name: "posted_gift_lines_fund_fk",
            kind: "constraint",
          });

          await db.query(`${putBack} NOT VALID`);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rule:posted_gift_lines.posted_gift_lines_fund_fk"],
          });
          await db.query(
            "ALTER TABLE public.posted_gift_lines VALIDATE CONSTRAINT posted_gift_lines_fund_fk",
          );
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);

          await db.query("ALTER TABLE public.posted_gifts DISABLE TRIGGER ALL");
          const off = await check(db, org.entity);
          expect(off).toMatchObject(FAULT);
          expect(off.faults).toContain(
            "rule:posted_gifts.posted_gifts_legal_entity_currency_fk",
          );
        }));

      it("wants the refusal to change a posted row switched on for every session", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await db.query(
            "ALTER TABLE public.posted_gifts ENABLE TRIGGER posted_gifts_no_mutate",
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rule:posted_gifts.posted_gifts_no_mutate"],
          });
        }));
    });

    describe("a row that breaks a rule", () => {
      const otherEntity = async (org: Scope) => {
        const entity = await addEntity(db, org.tenant);

        const [fund] = await tableRows(
          db,
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
           VALUES ($1, $2, 'Elsewhere', 'direct_link_only') RETURNING id`,
          [org.tenant, entity],
        );

        return { entity, fund: readRowId(fund) };
      };

      type Org = Awaited<ReturnType<typeof giving>>["org"];

      const onLine = async (set: string, gift: string, args: unknown[] = []) =>
        await tableRows(
          db,
          `UPDATE public.posted_gift_lines SET ${set} WHERE posted_gift_id = $1`,
          [gift, ...args],
        );

      const PLANTED: [
        string,
        Guarded,
        (org: Org, gift: string) => Promise<Rows>,
      ][] = [
        [
          "lines_do_not_add_up",
          "posted_gift_lines",
          (_, gift) => onLine("amount = amount - 1", gift),
        ],
        [
          "lines_do_not_add_up",
          "posted_gift_lines",
          (_, gift) =>
            tableRows(
              db,
              "DELETE FROM public.posted_gift_lines WHERE posted_gift_id = $1",
              [gift],
            ),
        ],
        [
          "lines_do_not_add_up",
          "posted_gifts",
          (_, gift) =>
            tableRows(
              db,
              "UPDATE public.posted_gifts SET fee_cover_amount_cents = 100 WHERE id = $1",
              [gift],
            ),
        ],
        [
          "line_of_another_entity",
          "posted_gift_lines",
          async (org, gift) => {
            const { entity, fund } = await otherEntity(org);

            return await onLine("legal_entity_id = $2, fund_id = $3", gift, [
              entity,
              fund,
            ]);
          },
        ],
        [
          "target_of_another_entity",
          "posted_gift_lines",
          async (org, gift) =>
            await onLine("fund_id = $2", gift, [(await otherEntity(org)).fund]),
        ],
        [
          "target_of_another_entity",
          "posted_gift_lines",
          async (org, gift) => {
            const { entity } = await otherEntity(org);

            return await onLine("fund_id = NULL, missionary_id = $2", gift, [
              await worker(db, { tenant: org.tenant, entity }, "standard"),
            ]);
          },
        ],
        [
          "fee_cover_outside_its_fund",
          "posted_gift_lines",
          async (org, gift) =>
            await onLine("fund_id = $2", gift, [await feeFund(db, org)]),
        ],
      ];

      it.each(PLANTED)("finds %s in %s", (key, table, plant) =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const sound = await gift();
          const bad = await gift();
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await unguarded(db, [table], () => plant(org, bad));
          const found = await check(db, org.entity);
          expect(found).toMatchObject({
            ...FAULT,
            faults: [`rows:${key}`],
            gifts: 2,
          });
          await expect(stateOf(db, org)).resolves.toBe("disabled");
          const told = JSON.stringify(found);
          expect(told).not.toContain(bad);
          expect(told).not.toContain(sound);
          expect(told).not.toContain("5000");
        }),
      );

      it("finds a line without a Fund or a worker", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const bad = await gift();
          await takeAway(db, {
            table: "posted_gift_lines",
            name: "posted_gift_lines_target_check",
            kind: "constraint",
          });
          await unguarded(db, ["posted_gift_lines"], () =>
            onLine("fund_id = NULL", bad),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: [
              "rows:line_without_one_target",
              "rule:posted_gift_lines.posted_gift_lines_target_check",
            ],
          });
        }));

      const withFeeCover = async (gift: string, funds: string[]) => {
        await onLine("amount = amount - $2", gift, [100 * funds.length]);
        await tableRows(
          db,
          "UPDATE public.posted_gifts SET fee_cover_amount_cents = $2 WHERE id = $1",
          [gift, 100 * funds.length],
        );

        return await tableRows(
          db,
          `INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount, is_fee_cover)
           SELECT g.tenant_id, g.id, g.legal_entity_id, g.currency, 10 + f.place, f.id, 100, true
             FROM public.posted_gifts AS g
            CROSS JOIN unnest($2::uuid[]) WITH ORDINALITY AS f (id, place)
            WHERE g.id = $1`,
          [gift, funds],
        );
      };

      it("finds fee cover in an ordinary Fund, and accepts it in the reserved one", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const [good, bad] = [await gift(), await gift()];
          const reserved = await feeFund(db, org);
          await unguarded(db, ["posted_gifts", "posted_gift_lines"], () =>
            withFeeCover(good, [reserved]),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...READY,
            lines: 3,
          });
          await unguarded(db, ["posted_gifts", "posted_gift_lines"], () =>
            withFeeCover(bad, [org.fund]),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rows:fee_cover_outside_its_fund"],
          });
        }));

      it("finds a second line of fee cover on one gift", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const bad = await gift();
          const reserved = await feeFund(db, org);
          await takeAway(db, {
            table: "posted_gift_lines",
            name: "posted_gift_lines_one_fee_cover_idx",
            kind: "index",
          });
          await unguarded(db, ["posted_gifts", "posted_gift_lines"], () =>
            withFeeCover(bad, [reserved, reserved]),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: [
              "rows:lines_do_not_add_up",
              "rule:posted_gift_lines.posted_gift_lines_one_fee_cover_idx",
            ],
          });
        }));

      const entryFor = async (org: Org, gift: string, lineOf: string | null) =>
        await tableRows(
          db,
          `INSERT INTO public.posted_gift_entries
             (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency, entry_kind,
              amount_delta_cents, source_key, entry_number)
           SELECT $1, $2, (SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $4 LIMIT 1),
                  $3, 'usd', 'refund_reversal', -100, 'fixture', 1`,
          [org.tenant, gift, org.entity, lineOf],
        );

      it("finds an entry on the line of another gift", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const one = await gift();
          const other = await gift();
          await entryFor(org, one, one);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...READY,
            entries: 1,
          });
          await unguarded(db, ["posted_gift_entries"], () =>
            entryFor(org, other, one),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rows:entry_of_another_gift"],
          });
        }));

      const onEntry = async (gift: string, set: string, args: unknown[] = []) =>
        await unguarded(db, ["posted_gift_entries"], () =>
          tableRows(
            db,
            `UPDATE public.posted_gift_entries SET ${set} WHERE posted_gift_id = $1`,
            [gift, ...args],
          ),
        );

      it("finds an entry of another entity, and one in another currency", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const one = await gift();
          const { entity } = await otherEntity(org);
          await entryFor(org, one, one);
          const fault = { ...FAULT, faults: ["rows:entry_of_another_gift"] };
          await onEntry(one, "legal_entity_id = $2", [entity]);
          await expect(check(db, org.entity)).resolves.toMatchObject(fault);
          await onEntry(one, "legal_entity_id = $2", [org.entity]);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await onEntry(one, "currency = 'eur'");
          await expect(check(db, org.entity)).resolves.toMatchObject(fault);
        }));

      it("finds an entry of a kind that accounting doesn't know, also behind a rule that allows it", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const one = await gift();
          await entryFor(org, one, one);

          for (const kind of ENTRY_KINDS) {
            await onEntry(one, "entry_kind = $2", [kind]);
            const { faults } = await check(db, org.entity);
            expect(faults, kind).toEqual([]);
          }

          await db.query(
            `ALTER TABLE public.posted_gift_entries DROP CONSTRAINT posted_gift_entries_kind_check,
               ADD CONSTRAINT posted_gift_entries_kind_check CHECK (entry_kind <> '')`,
          );
          await onEntry(one, "entry_kind = 'bank_return'");
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rows:entry_of_unknown_kind"],
          });
          await expect(stateOf(db, org)).resolves.toBe("disabled");
        }));

      it("accepts an entry from before entries named a line", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const one = await gift();
          await takeAway(db, {
            table: "posted_gift_entries",
            name: "posted_gift_entries_line_required",
            kind: "constraint",
          });
          await entryFor(org, one, null);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...READY,
            entries: 1,
          });
        }));

      it("finds a gap in the revisions of a gift's date", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const bad = await gift();
          await unguarded(db, ["contribution_dating_facts"], () =>
            tableRows(
              db,
              `UPDATE public.contribution_dating_facts
                  SET revision = 2, supersedes_dating_fact_id = gen_random_uuid(),
                      corrected_by_user_id = gen_random_uuid(),
                      corrected_by_assignment_id = gen_random_uuid(), correction_reason = 'Fixture'
                WHERE posted_gift_id = $1`,
              [bad],
            ),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject({
            ...FAULT,
            faults: ["rows:dating_revision_gap"],
          });
        }));

      it("leaves every other entity ready", () =>
        inTxAlone(db, async () => {
          const { org, gift } = await giving();
          const bad = await gift();
          const second = await addEntity(db, org.tenant);
          await unguarded(db, ["posted_gift_lines"], () =>
            onLine("amount = 1", bad),
          );
          await expect(check(db, org.entity)).resolves.toMatchObject(FAULT);
          await expect(check(db, second)).resolves.toMatchObject(READY);
        }));
    });

    describe("when the check is due", () => {
      const START = "2026-01-05T00:17:00Z";
      const SUMMER = "2026-07-06T00:17:00Z";

      const numbered = (tenant: string, count: number) =>
        tableRows(
          db,
          `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           SELECT md5('entity ' || n)::uuid, $1, 'Entity ' || n, 'US', 'usd', 'Entity ' || n
             FROM generate_series(1, $2::int) AS n
           RETURNING id`,
          [tenant, count],
        );

      it.each<[string | null, number, string]>([
        ["America/New_York", 5, START],
        ["America/New_York", 4, SUMMER],
        ["Asia/Kolkata", 19, START],
        ["Pacific/Kiritimati", 10, START],
        ["UTC", 0, START],
        [null, 0, START],
      ])(
        "looks at a sound entity of the zone %s, with midnight at %i:00 UTC, once a night, in one hour between 1 and 5",
        (zone, utcAtMidnight, start) =>
          inTxAlone(db, async () => {
            const org = await oneEntityTenant(db);
            await numbered(org.tenant, 40);

            const entities = await tableRows(
              db,
              "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE tenant_id = $1 RETURNING id",
              [org.tenant, zone],
            );

            for (const { id } of entities) {
              await check(db, readText(id));
            }

            const seen = new Map<string, number[]>();

            for (const at of hoursAfter(start, 24)) {
              for (const entity of await dueAt(db, at)) {
                const hour = new Date(at).getUTCHours();
                seen.set(entity, [...(seen.get(entity) ?? []), hour]);
              }
            }

            const night = new Set(
              [1, 2, 3, 4].map((hour) => (utcAtMidnight + hour) % 24),
            );

            expect(seen.size).toBe(entities.length);
            expect([...seen.values()].every(({ length }) => length === 1)).toBe(
              true,
            );

            const hours = new Set([...seen.values()].flat());
            expect(hours).toEqual(night);
          }),
      );

      it.each([
        ["skips an hour", "2026-03-08T00:17:00Z"],
        ["repeats an hour", "2026-11-01T00:17:00Z"],
      ])(
        "leaves no sound entity unseen for two nights when the clock %s",
        (_when, start) =>
          inTxAlone(db, async () => {
            const org = await oneEntityTenant(db);
            await numbered(org.tenant, 40);

            const entities = await tableRows(
              db,
              "UPDATE public.legal_entities SET tax_time_zone = 'America/New_York' WHERE tenant_id = $1 RETURNING id",
              [org.tenant],
            );

            for (const { id } of entities) {
              await check(db, readText(id));
            }

            const seen = new Set<string>();

            for (const at of hoursAfter(start, 48)) {
              for (const entity of await dueAt(db, at)) {
                seen.add(entity);
              }
            }

            expect(seen.size).toBe(entities.length);
          }),
      );

      it("writes nothing on that look for seven days, and then renews", () =>
        inTxAlone(db, async () => {
          const young = await oneEntityTenant(db);
          await declared(db, young, provedDaysAgo(6.9));
          await expect(check(db, young.entity)).resolves.toMatchObject({
            outcome: "ready",
            recorded: false,
          });
          await expect(countOf(db, young)).resolves.toBe(1);
          const old = await oneEntityTenant(db);
          await declared(db, old, provedDaysAgo(7.1));
          await expect(check(db, old.entity)).resolves.toMatchObject(READY);
          await expect(reasonsOf(db, old)).resolves.toEqual([
            "contract_certified",
            "evidence_renewed",
          ]);
        }));

      it("asks at any hour for an entity with a fault or with evidence older than nine days", () =>
        inTxAlone(db, async () => {
          const faulty = await oneEntityTenant(db);
          await declared(db, faulty, {
            ...provedDaysAgo(1),
            enabled: false,
            reason: "fault_found",
          });
          const old = await oneEntityTenant(db);
          await declared(db, old, provedDaysAgo(9.1));
          const younger = await oneEntityTenant(db);
          await declared(db, younger, provedDaysAgo(8.9));

          for (const { entity } of [faulty, old, younger]) {
            await daytime(db, entity);
          }

          const due = await dueList(db);
          expect(due.toSorted()).toEqual(
            [faulty.entity, old.entity].toSorted(),
          );
        }));

      it("gives everybody a turn although more entities fail than one run can take", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await numbered(org.tenant, 61);
          await tableRows(
            db,
            "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
            [org.tenant],
          );
          await expect(dueAt(db, START)).resolves.toEqual([]);
          await tableRows(
            db,
            "UPDATE public.tenants SET status = 'active' WHERE id = $1",
            [org.tenant],
          );
          const reached = new Set<string>();

          for (const at of hoursAfter(START, 48)) {
            for (const entity of await dueAt(db, at, 10)) {
              reached.add(entity);
            }
          }

          reached.delete(org.entity);
          expect(reached.size).toBe(61);
        }));

      it("never names more than 500 entities", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await numbered(org.tenant, 510);
          await expect(dueList(db, 1000)).resolves.toHaveLength(500);
          await expect(dueList(db, 7)).resolves.toHaveLength(7);
        }));

      it("fails for everybody while one entity names a zone that PostgreSQL doesn't know", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
          await db.query(
            "ALTER TABLE public.legal_entities DISABLE TRIGGER USER",
          );
          await inZone(db, org.entity, "Mars/Olympus");
          await expect(dueList(db)).rejects.toMatchObject({ code: "22023" });
        }));

      it.each(["suspended", "closed"])(
        "leaves a %s organization out, and takes it back by itself",
        (status) =>
          inTxAlone(db, async () => {
            const org = await oneEntityTenant(db);

            const become = (to: string) =>
              tableRows(
                db,
                "UPDATE public.tenants SET status = $2 WHERE id = $1",
                [org.tenant, to],
              );

            await become(status);
            await expect(dueList(db)).resolves.not.toContain(org.entity);
            await become("active");
            await expect(dueList(db)).resolves.toContain(org.entity);
          }),
      );

      it("holds the evidence through day 34 and not on day 36, and then renews it", () =>
        inTxAlone(db, async () => {
          const held = await oneEntityTenant(db);
          await declared(db, held, provedDaysAgo(34));
          await expect(stateOf(db, held)).resolves.toBe("ready");
          const ended = await oneEntityTenant(db);
          await declared(db, ended, provedDaysAgo(36));
          await expect(stateOf(db, ended)).resolves.toBe("evidence_stale");
          await expect(check(db, ended.entity)).resolves.toMatchObject(READY);
          await expect(stateOf(db, ended)).resolves.toBe("ready");
        }));
    });

    describe("what a record is worth", () => {
      it("records again after the database became one of another kind", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await db.query("UPDATE platform.environment SET kind = 'shared'");
          await check(db, org.entity);
          await db.query("UPDATE platform.environment SET kind = 'production'");
          await expect(stateOf(db, org)).resolves.toBe("not_recorded");
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await expect(stateOf(db, org)).resolves.toBe("ready");
          await expect(givingTrail(db, org)).resolves.toMatchObject([
            { environment: "shared", change_reason: "contract_certified" },
            { environment: "production", change_reason: "contract_certified" },
          ]);
        }));

      it("fails and records nothing where nobody says what kind of database it is", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await db.query(
            "ALTER TABLE platform.environment DISABLE TRIGGER USER",
          );
          await db.query("DELETE FROM platform.environment");
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(
            tryCheck(db, org.entity, "service_role"),
          ).resolves.toMatchObject({
            ok: false,
            code: "55000",
            message: "environment_not_marked",
          });
          await expect(countOf(db, org)).resolves.toBe(0);
        }));

      it.each([
        [
          "the database cuts it off",
          "SET LOCAL statement_timeout = '1ms'",
          "57014",
        ],
        [
          "the database has no mark",
          `ALTER TABLE platform.environment DISABLE TRIGGER USER;
           DELETE FROM platform.environment`,
          "55000",
        ],
      ])("renews nothing when %s", (_, sql, code) =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await declared(db, org, provedDaysAgo(8));
          await db.query("SAVEPOINT before");
          await db.query(sql);
          await role(db, "service_role");
          await expect(attempt(db, CHECK, [org.entity])).resolves.toMatchObject(
            {
              ok: false,
              code,
            },
          );
          await db.query("ROLLBACK TO SAVEPOINT before");
          await expect(reasonsOf(db, org)).resolves.toEqual([
            "contract_certified",
          ]);
        }),
      );

      it("leaves a contract that Giving took back alone", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
          await declared(db, org, {
            expectedRevision: 1,
            enabled: false,
            reason: "contract_withdrawn",
            by: "giving:migration",
          });
          await expect(dueList(db)).resolves.not.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject({
            outcome: "withdrawn",
            recorded: false,
          });
          await expect(stateOf(db, org)).resolves.toBe("disabled");
          await expect(countOf(db, org)).resolves.toBe(2);
        }));

      it("does not follow accounting to a version that Giving's own code does not know", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);

          const [row] = await tableRows(
            db,
            "SELECT pg_get_functiondef('private.accounting_source_contracts()'::regprocedure) AS body",
          );

          const raised = readText(readRow(row).body).replace(
            "'posted_contributions', 'contributions', 1",
            "'posted_contributions', 'contributions', 2",
          );

          expect(raised).toContain("'contributions', 2");
          await db.query(raised);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await expect(givingTrail(db, org)).resolves.toMatchObject([
            { contract_version: 1 },
          ]);
          await expect(stateOf(db, org)).resolves.toBe("contract_unsupported");
        }));

      it("replaces a record with another list of occurrence types at once", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);

          const [row] = await tableRows(
            db,
            "SELECT pg_get_functiondef('private.accounting_source_contracts()'::regprocedure) AS body",
          );

          const wider = readText(readRow(row).body).replace(
            "ARRAY['posted_contribution']",
            "ARRAY['posted_contribution', 'bank_return']",
          );

          expect(wider).toContain("'bank_return'");
          await db.query(wider);
          await declared(db, org, {
            ...provedDaysAgo(1),
            occurrences: ["posted_contribution", "bank_return"],
          });
          await daytime(db, org.entity);
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await expect(dueList(db)).resolves.not.toContain(org.entity);
          await expect(reasonsOf(db, org)).resolves.toEqual([
            "contract_certified",
            "contract_changed",
          ]);
        }));

      it("replaces a record of another version of the contract at once", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await declared(db, org, { version: 2 });
          await daytime(db, org.entity);
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await expect(reasonsOf(db, org)).resolves.toEqual([
            "contract_certified",
            "contract_changed",
          ]);
        }));
    });

    describe("who may say it", () => {
      it("lets only the service run the three functions, and nobody but the guard's command write", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);

          for (const name of ["anon", "authenticated", "tenant_guard"]) {
            for (const [sql, args] of [
              [CHECK, [org.entity]],
              ["SELECT * FROM public.posted_gifts_contract_due(1)", []],
              [
                "SELECT tenant_guard.check_posted_gifts_contract($1, $2)",
                [org.tenant, org.entity],
              ],
            ] as const) {
              await role(db, name);
              await expect(
                attempt(db, sql, [...args]),
                `${name}: ${sql}`,
              ).resolves.toMatchObject({ code: "42501" });
            }
          }

          for (const name of ["anon", "authenticated", "service_role"]) {
            await expect(
              tryDeclare(db, org, "posted_contributions", {}, name),
              name,
            ).resolves.toMatchObject({ code: "42501" });
          }

          await expect(countOf(db, org)).resolves.toBe(0);
        }));

      it("refuses the service an entity of another organization", () =>
        inTxAlone(db, async () => {
          const own = await oneEntityTenant(db);
          const other = await oneEntityTenant(db);
          await role(db, "service_role");
          await expect(
            attempt(
              db,
              "SELECT tenant_guard.check_posted_gifts_contract($1, $2)",
              [own.tenant, other.entity],
            ),
          ).resolves.toMatchObject({
            code: "42501",
            message: "legal_entity_not_found",
          });
          await expect(countOf(db, other)).resolves.toBe(0);
        }));

      const entered = async (tenant: string) => {
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          tenant,
        ]);
      };

      it("refuses the guard every other family of its own organization", () =>
        inTxAlone(db, async () => {
          const own = await oneEntityTenant(db);
          await entered(own.tenant);

          for (const family of [
            "credit_adjustments",
            "deposit_groups",
            "expense_handoffs",
          ] as const) {
            await expect(
              tryDeclare(db, own, family, {}, "tenant_guard"),
              family,
            ).resolves.toMatchObject({ code: "42501" });
          }

          await expect(
            tryDeclare(db, own, "posted_contributions", {}, "tenant_guard"),
          ).resolves.toMatchObject({ ok: true });
        }));

      it("refuses the guard its own family for another organization", () =>
        inTxAlone(db, async () => {
          const own = await oneEntityTenant(db);
          const other = await oneEntityTenant(db);
          await entered(own.tenant);
          await expect(
            tryDeclare(db, other, "posted_contributions", {}, "tenant_guard"),
          ).resolves.toMatchObject({ code: "42501" });
          await expect(countOf(db, other)).resolves.toBe(0);
        }));

      it("lets the guard only add to the trail", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await role(db, "tenant_guard");

          for (const sql of [
            `UPDATE ${TRAIL} SET is_enabled = false`,
            `DELETE FROM ${TRAIL}`,
            `TRUNCATE ${TRAIL}`,
          ]) {
            await expect(attempt(db, sql), sql).resolves.toMatchObject({
              code: "42501",
            });
          }
        }));
    });

    it("carries a gift from checkout to its posted entry with nobody declaring readiness by hand", () =>
      inTxAlone(db, async () => {
        const kit = termsKit(db);
        const world = await kit.books({ confirmed: false, ready: false });
        await booksSince(db, 3, world);
        await mapFunds(db, world);
        const fund = await kit.fund(world);
        const terms = await kit.shownTerms(world, fund);
        const gift = await kit.gift(world, [{ fund, amount: 2550 }]);
        await decide(db, world, terms, {
          p_donor_restriction: RESTRICTED.donor_restriction,
        });
        const dark = await reviewOf(db, world);
        expect(dark.review_sha256).toBeNull();
        expect(included(dark)).toEqual([]);
        await expect(dueList(db)).resolves.toContain(world.entity);
        await expect(check(db, world.entity)).resolves.toMatchObject({
          ...READY,
          gifts: 1,
        });
        const review = await reviewOf(db, world);
        expect(included(review)).toEqual([gift]);
        await expect(
          release(db, world, releasing(world, review)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await settle(db);
        await expect(postedFor(db, gift)).resolves.toMatchObject([
          { kind: "release", amount: 2550 },
        ]);
        await expect(linesFor(db, gift)).resolves.toHaveLength(2);
        await expect(givingTrail(db, world)).resolves.toMatchObject([
          { recorded_by: "giving:posted-gifts-contract" },
        ]);
      }));
  },
);

describe.skipIf(!ADMIN_URL)("AL-695: Giving's check beside other work", () => {
  let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
  let db: Client;

  beforeAll(async () => {
    copy = await copyWithTermsOwner();
    db = new Client({ connectionString: copy.url });
    await db.connect();
  }, 300_000);

  afterAll(async () => {
    await db.end();
    await copy.drop();
  }, 60_000);

  const commit = async (session: Client) => {
    await role(session, null);
    await session.query("COMMIT");
  };

  const weekOld = async (org: Scope) =>
    await declared(db, org, {
      ...provedDaysAgo(8),
      expectedRevision: 1,
      reason: "evidence_renewed",
    });

  const started = async (session: Client, entity: string) => {
    await role(session, "service_role");

    return await launch(session, CHECK, [entity]);
  };

  it("records once when two checks run at the same moment, and both succeed", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
      await weekOld(org);
      await expect(check(s1, org.entity)).resolves.toMatchObject(READY);
      await role(s2, "service_role");
      const waiting = launch(s2, CHECK, [org.entity]);
      await expect(blockedBy(db, pid2)).resolves.toBe(true);
      await commit(s1);
      await expect(waiting).resolves.toMatchObject({
        ok: true,
        rows: [{ r: { outcome: "ready", recorded: false } }],
      });
      await commit(s2);
      await expect(countOf(db, org)).resolves.toBe(3);
    }));

  it("records a fault although another check has just recorded that all is well", () =>
    withTwoReleaseSessions(
      db,
      copy.url,
      async ({ org, gifts, s1, s2, pid2 }) => {
        await weekOld(org);
        await expect(check(s1, org.entity)).resolves.toMatchObject(READY);
        await unguarded(s2, ["posted_gift_lines"], () =>
          tableRows(
            s2,
            "UPDATE public.posted_gift_lines SET amount = 1 WHERE posted_gift_id = $1",
            [gifts[0]],
          ),
        );
        await role(s2, "service_role");
        const waiting = launch(s2, CHECK, [org.entity]);
        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await expect(waiting).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "fault_found", recorded: true } }],
        });
        await commit(s2);
        await expect(stateOf(db, org)).resolves.toBe("disabled");
        await expect(countOf(db, org)).resolves.toBe(4);
      },
    ));

  const lineOf = (session: Client, gift: unknown, amount: string) =>
    unguarded(session, ["posted_gift_lines"], () =>
      tableRows(
        session,
        `UPDATE public.posted_gift_lines SET amount = ${amount} WHERE posted_gift_id = $1`,
        [gift],
      ),
    );

  it("does not say ready with an older proof after another check has seen a fault again", () =>
    withTwoReleaseSessions(
      db,
      copy.url,
      async ({ org, gifts, s1, s2, pid2 }) => {
        await declared(db, org, {
          expectedRevision: 1,
          enabled: false,
          reason: "fault_found",
        });
        await lineOf(s1, gifts[0], "1");
        await expect(check(s1, org.entity)).resolves.toMatchObject({
          outcome: "fault_found",
          recorded: false,
        });
        await role(s2, "service_role");
        const waiting = launch(s2, CHECK, [org.entity]);
        await expect(blockedBy(db, pid2)).resolves.toBe(true);
        await commit(s1);
        await expect(waiting).resolves.toMatchObject({
          ok: true,
          rows: [{ r: { outcome: "fault_found", recorded: false } }],
        });
        await commit(s2);
        await expect(stateOf(db, org)).resolves.toBe("disabled");
      },
    ));

  it("leaves a contract alone that Giving takes back during the check", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
      await weekOld(org);
      await declared(s1, org, {
        expectedRevision: 2,
        enabled: false,
        reason: "contract_withdrawn",
        by: "giving:migration",
      });
      await role(s2, "service_role");
      const waiting = launch(s2, CHECK, [org.entity]);
      await expect(blockedBy(db, pid2)).resolves.toBe(true);
      await commit(s1);
      await expect(waiting).resolves.toMatchObject({
        ok: true,
        rows: [{ r: { recorded: false } }],
      });
      await commit(s2);
      const reasons = await reasonsOf(db, org);
      expect(reasons.at(-1)).toBe("contract_withdrawn");
    }));

  it("waits for a release that is being made, and records after it", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
      await weekOld(org);
      const args = releasing(org, await reviewOf(s1, org));
      await expect(release(s1, org, args)).resolves.toMatchObject({
        outcome: "applied",
      });
      await role(s2, "service_role");
      const waiting = launch(s2, CHECK, [org.entity]);
      await expect(blockedBy(db, pid2)).resolves.toBe(true);
      await commit(s1);
      await expect(waiting).resolves.toMatchObject({
        ok: true,
        rows: [{ r: { outcome: "ready", recorded: true } }],
      });
      await commit(s2);
    }));

  it("gives up after two seconds behind a release, and does it the next time", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2 }) => {
      await weekOld(org);
      const args = releasing(org, await reviewOf(s1, org));
      await expect(release(s1, org, args)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(started(s2, org.entity)).resolves.toMatchObject({
        ok: false,
        code: "55P03",
      });
      await s2.query("ROLLBACK");
      await commit(s1);
      await s2.query("BEGIN");
      await expect(check(s2, org.entity)).resolves.toMatchObject(READY);
      await commit(s2);
    }));

  it("makes a release wait for the record, and then asks for a new review", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2, pid2 }) => {
      await weekOld(org);
      const args = releasing(org, await reviewOf(s2, org));
      await commit(s2);
      await s2.query("BEGIN");
      await expect(check(s1, org.entity)).resolves.toMatchObject(READY);
      const waiting = release(s2, org, args);
      await expect(blockedBy(db, pid2)).resolves.toBe(true);
      await commit(s1);
      await expect(waiting).resolves.toStrictEqual({ outcome: "stale" });
      await expect(
        release(s2, org, releasing(org, await reviewOf(s2, org))),
      ).resolves.toMatchObject({ outcome: "applied" });
      await commit(s2);
    }));

  it("does not wait for a gift that is being posted, and stays right after it", () =>
    withTwoReleaseSessions(db, copy.url, async ({ org, s1, s2 }) => {
      await weekOld(org);
      const kit = termsKit(s1);
      await kit.importedGift(org, [2900]);
      await expect(check(s2, org.entity)).resolves.toMatchObject({
        ...READY,
        gifts: 2,
      });
      await commit(s2);
      await commit(s1);
      await db.query("BEGIN");
      await expect(check(db, org.entity)).resolves.toMatchObject({
        outcome: "ready",
        recorded: false,
        gifts: 3,
      });
      await db.query("COMMIT");
    }));
});
