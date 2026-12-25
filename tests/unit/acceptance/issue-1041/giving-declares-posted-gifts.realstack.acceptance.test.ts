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
  TRAIL,
  check,
  countOf,
  dueList,
  givingTrail,
  inTxAlone,
  manyGifts,
  quickestOfThree,
  reasonsOf,
  stateOf,
  tableRows,
  takeAway,
  tryCheck,
  unguarded,
  zoneAtHour,
} from "./giving-declares-harness";
import type { Guarded, Rows, Rule } from "./giving-declares-harness";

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

const RULES: Rule[] = [
  ...(["tenant_id", "legal_entity_id", "currency"] as const).map(
    (name): Rule => ({ table: "posted_gifts", name, kind: "column" }),
  ),
  ...(
    [
      "posted_gifts_legal_entity_currency_fk",
      "posted_gifts_amount_check",
      "posted_gifts_fee_cover_check",
    ] as const
  ).map((name): Rule => ({ table: "posted_gifts", name, kind: "constraint" })),
  ...(
    [
      "posted_gifts_lines_balance",
      "posted_gifts_no_mutate",
      "posted_gifts_no_truncate",
    ] as const
  ).map((name): Rule => ({ table: "posted_gifts", name, kind: "trigger" })),
  ...(
    ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"] as const
  ).map((name): Rule => ({ table: "posted_gift_lines", name, kind: "column" })),
  ...(
    [
      "posted_gift_lines_gift_fk",
      "posted_gift_lines_fund_fk",
      "posted_gift_lines_missionary_fk",
      "posted_gift_lines_target_check",
      "posted_gift_lines_fee_cover_target_check",
      "posted_gift_lines_amount_check",
    ] as const
  ).map((name): Rule => ({
    table: "posted_gift_lines",
    name,
    kind: "constraint",
  })),
  ...(
    [
      "posted_gift_lines_balance",
      "posted_gift_lines_no_mutate",
      "posted_gift_lines_no_truncate",
    ] as const
  ).map((name): Rule => ({
    table: "posted_gift_lines",
    name,
    kind: "trigger",
  })),
  ...(
    ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"] as const
  ).map((name): Rule => ({
    table: "posted_gift_entries",
    name,
    kind: "column",
  })),
  ...(
    ["posted_gift_entries_gift_fk", "posted_gift_entries_line_fk"] as const
  ).map((name): Rule => ({
    table: "posted_gift_entries",
    name,
    kind: "constraint",
  })),
  ...(
    [
      "posted_gift_entries_no_mutate",
      "posted_gift_entries_no_truncate",
    ] as const
  ).map((name): Rule => ({
    table: "posted_gift_entries",
    name,
    kind: "trigger",
  })),
  ...(
    ["tenant_id", "posted_gift_id", "legal_entity_id", "currency"] as const
  ).map((name): Rule => ({
    table: "contribution_dating_facts",
    name,
    kind: "column",
  })),
  ...(
    [
      "contribution_dating_facts_gift_fk",
      "contribution_dating_facts_supersedes_fk",
      "contribution_dating_facts_correction_check",
      "contribution_dating_facts_revision_key",
      "contribution_dating_facts_successor_key",
    ] as const
  ).map((name): Rule => ({
    table: "contribution_dating_facts",
    name,
    kind: "constraint",
  })),
  ...(
    [
      "contribution_dating_facts_insert_guard",
      "contribution_dating_facts_no_mutate",
      "contribution_dating_facts_no_truncate",
    ] as const
  ).map((name): Rule => ({
    table: "contribution_dating_facts",
    name,
    kind: "trigger",
  })),
];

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
          await expect(dueList(db)).resolves.not.toContain(org.entity);
        }));

      it("makes a second legal entity that came later ready by itself", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await check(db, org.entity);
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
        "checks 100,000 gifts in under three seconds, and lists who is due in under 50 ms",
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

            const listing = await quickestOfThree(async () => {
              await dueList(db);
            });

            expect(listing).toBeLessThan(50);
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
      const zoned = async (hour: number, days: number) => {
        const org = await oneEntityTenant(db);
        await tableRows(
          db,
          "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
          [org.entity, await zoneAtHour(db, hour)],
        );
        await declared(db, org, provedDaysAgo(days));

        return org;
      };

      it("renews after seven days at night, and by day only from the ninth day on", () =>
        inTxAlone(db, async () => {
          const young = await zoned(3, 6.9);
          const night = await zoned(3, 7.1);
          const day = await zoned(12, 7.1);
          const dayLater = await zoned(12, 8.9);
          const ninth = await zoned(12, 9.1);
          const due = await dueList(db);
          expect(due).toContain(night.entity);
          expect(due).toContain(ninth.entity);

          for (const { entity } of [young, day, dayLater]) {
            expect(due).not.toContain(entity);
          }

          await expect(check(db, night.entity)).resolves.toMatchObject(READY);
          await expect(reasonsOf(db, night)).resolves.toEqual([
            "contract_certified",
            "evidence_renewed",
          ]);
          await expect(dueList(db)).resolves.not.toContain(night.entity);
        }));

      it.each([
        [1, true],
        [4, true],
        [0, false],
        [5, false],
      ])("counts %i o'clock as night: %s", (hour, isNight) =>
        inTxAlone(db, async () => {
          const org = await zoned(hour, 7.5);
          expect((await dueList(db)).includes(org.entity)).toBe(isNight);
        }),
      );

      it("names the night's renewals first, then who waits longest, and faults last", () =>
        inTxAlone(db, async () => {
          const faulty = await oneEntityTenant(db);
          await declared(db, faulty, {
            ...provedDaysAgo(20),
            enabled: false,
            reason: "fault_found",
          });
          const tenth = await zoned(12, 10);
          const twentieth = await zoned(12, 20);
          const night = await zoned(2, 7.5);
          const fresh = await oneEntityTenant(db);
          await expect(dueList(db)).resolves.toEqual([
            night.entity,
            twentieth.entity,
            tenth.entity,
            fresh.entity,
            faulty.entity,
          ]);
          await expect(dueList(db, 2)).resolves.toEqual([
            night.entity,
            twentieth.entity,
          ]);
        }));

      it("never names more than 50 entities", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await tableRows(
            db,
            `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
             SELECT gen_random_uuid(), $1, 'Entity ' || n, 'US', 'usd', 'Entity ' || n
               FROM generate_series(1, 60) AS n`,
            [org.tenant],
          );
          await expect(dueList(db, 1000)).resolves.toHaveLength(50);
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

      it("replaces a record of another version of the contract at once", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);
          await declared(db, org, { version: 2 });
          await expect(dueList(db)).resolves.toContain(org.entity);
          await expect(check(db, org.entity)).resolves.toMatchObject(READY);
          await expect(reasonsOf(db, org)).resolves.toEqual([
            "contract_certified",
            "contract_changed",
          ]);
        }));
    });

    describe("who may say it", () => {
      it("lets only the service run the check and read who is due", () =>
        inTxAlone(db, async () => {
          const org = await oneEntityTenant(db);

          for (const name of ["anon", "authenticated"]) {
            await expect(
              tryCheck(db, org.entity, name),
              name,
            ).resolves.toMatchObject({ code: "42501" });
            await role(db, name);
            await expect(
              attempt(db, "SELECT * FROM public.posted_gifts_contract_due(1)"),
              name,
            ).resolves.toMatchObject({ code: "42501" });
          }

          for (const name of ["anon", "authenticated", "service_role"]) {
            await expect(
              tryDeclare(db, org, "posted_contributions", {}, name),
              name,
            ).resolves.toMatchObject({ code: "42501" });
          }

          await role(db, "authenticated");
          await expect(
            attempt(
              db,
              "SELECT tenant_guard.check_posted_gifts_contract($1, $2)",
              [org.tenant, org.entity],
            ),
          ).resolves.toMatchObject({ code: "42501" });
        }));

      it("refuses the guard another family and another organization's entity", () =>
        inTxAlone(db, async () => {
          const own = await oneEntityTenant(db);
          const other = await oneEntityTenant(db);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [own.tenant],
          );

          for (const [scope, family] of [
            [own, "credit_adjustments"],
            [own, "deposit_groups"],
            [own, "expense_handoffs"],
            [other, "posted_contributions"],
          ] as const) {
            await expect(
              tryDeclare(db, scope, family, {}, "tenant_guard"),
              family,
            ).resolves.toMatchObject({ code: "42501" });
          }

          await expect(
            tryDeclare(db, own, "posted_contributions", {}, "tenant_guard"),
          ).resolves.toMatchObject({ ok: true });
          await role(db, "service_role");
          await expect(
            attempt(
              db,
              "SELECT tenant_guard.check_posted_gifts_contract($1, $2)",
              [own.tenant, other.entity],
            ),
          ).resolves.toMatchObject({ code: "42501" });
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
