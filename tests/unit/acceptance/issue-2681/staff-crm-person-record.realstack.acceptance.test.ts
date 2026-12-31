import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { crmPersonRecordDocument } from "../../packages/api/admin/crm-person-record-document";
import { ledgerGifts } from "../../packages/api/admin/staff-report-document";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { crmKeptGivingKit } from "./crm-kept-giving-kit";
import { postingKit } from "./donor-giving-posting-harness";
import {
  readBlockingPids,
  readInteger,
  readRow,
  readText,
} from "./postgres-result";
import { givingKit } from "./staff-report-kit";
import { randomLedger } from "./staff-report-random-ledger";
import { organizationRows } from "./staff-report-rows";
import {
  ADMIN_URL,
  asCaller,
  attempt,
  compareText,
  endClean,
  explainPlan,
  IN_MIGRATE_JOB,
  inTx,
  refusal,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest2a-harness";

const LIVE = "staff_crm_person_record";
const COPY = "staff_crm_person_record_volatile_copy";

const money = z.strictObject({
  currency: z.string().nullable(),
  cents: z.number(),
});

const document = z.looseObject({
  donor: z.looseObject({
    id: z.string(),
    name: z.string().nullable(),
    profile_id: z.string().nullable(),
  }),
  gifts_truncated: z.boolean(),
  last_gift_on: z.string().nullable(),
  gifts: z.array(
    z.looseObject({
      donation_id: z.string().nullable(),
      id: z.string().optional(),
      is_posted: z.boolean().optional(),
      is_anonymous: z.boolean().optional(),
      posted_cents: z.number().optional(),
      current_cents: z.number().optional(),
    }),
  ),
  by_currency: z.array(
    z.strictObject({
      currency: z.string().nullable(),
      lifetime_cents: z.number(),
      unlisted_cents: z.number(),
    }),
  ),
  by_fund: z.array(money.extend({ fund_id: z.string().nullable() })),
  by_worker: z.array(money.extend({ missionary_id: z.string().nullable() })),
  commitments: z.strictObject({
    active: z.number(),
    at_risk: z.number(),
    lapsed: z.number(),
  }),
  donations: z.array(z.looseObject({ id: z.string() })),
  staged_gifts: z.array(
    z.looseObject({
      donation_id: z.string(),
      twenty_record_id: z.string().nullable(),
    }),
  ),
  allocations: z.array(z.looseObject({ fund_id: z.string().nullable() })),
  disputes: z.array(
    z.strictObject({
      donation_id: z.string(),
      status: z.string(),
      amount_cents: z.number(),
      gift_cents: z.number(),
      reserved_cents: z.number(),
      currency: z.string(),
    }),
  ),
  funds: z.array(z.looseObject({ id: z.string(), name: z.string() })),
  workers: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});

type PersonRecord = z.infer<typeof document>;

type Plan = ReturnType<typeof explainPlan>;

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const ask = (
  db: Client,
  who: Staff,
  donor: string,
  limit: number | null = 100,
  name = LIVE,
) =>
  asCaller(db, who, `SELECT public.${name}($1, $2) AS document`, [
    donor,
    limit,
  ]);

async function stored(
  db: Client,
  who: Staff,
  donor: string,
  limit?: number,
  name?: string,
) {
  const answer = await ask(db, who, donor, limit, name);
  expect(answer.ok, answer.message).toBe(true);

  return readRow(answer.rows[0]).document;
}

async function open(
  db: Client,
  who: Staff,
  donor: string,
  limit?: number,
): Promise<PersonRecord> {
  return document.parse(await stored(db, who, donor, limit));
}

const giftIds = (record: PersonRecord) =>
  record.gifts.map((gift) => gift.donation_id ?? gift.id ?? "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the staff record of one person as one statement",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    const kit = givingKit(db);
    const posting = postingKit(db);
    const books = crmKeptGivingKit(db);

    async function world() {
      const { A, B } = await seedTwoTenants(db);

      return {
        A,
        B,
        finance: await staff(db, A, "finance"),
        development: await staff(db, A, "development"),
        giver: await kit.donor(A, { name: "Ada Giver" }),
      };
    }

    describe("against each gift worked out on its own from the canonical view", () => {
      type Gifts = ReturnType<typeof ledgerGifts>;

      const sumBy = (entries: [unknown, number][]) => {
        const totals = new Map<string, number>();

        for (const [key, cents] of entries) {
          const name = JSON.stringify(key);
          totals.set(name, (totals.get(name) ?? 0) + cents);
        }

        return Object.fromEntries(totals);
      };

      function expected(gifts: Gifts, limit: number) {
        const ordered = gifts.toSorted(
          (left, right) =>
            compareText(right.day, left.day) || compareText(right.id, left.id),
        );

        const listed = new Set(ordered.slice(0, limit));

        const lines = gifts.flatMap((gift) =>
          gift.lines
            .filter((line) => line.cents > 0)
            .map((line) => ({ gift, ...line })),
        );

        return {
          ids: ordered
            .slice(0, limit)
            .map((gift) =>
              gift.posted ? (gift.donation ?? gift.id) : gift.id,
            ),
          anonymity: ordered.slice(0, limit).map((gift) => gift.anonymous),
          truncated: gifts.length > limit,
          last:
            lines
              .map((line) => line.gift.day)
              .toSorted()
              .at(-1) ?? null,
          lifetime: sumBy(lines.map((l) => [l.gift.currency, l.cents])),
          unlisted: sumBy(
            lines
              .filter((line) => !listed.has(line.gift))
              .map((line) => [line.gift.currency, line.cents]),
          ),
          funds: sumBy(
            lines
              .filter((line) => line.fund !== null || !line.missionary)
              .map((line) => [[line.fund, line.gift.currency], line.cents]),
          ),
          workers: sumBy(
            lines
              .filter((line) => line.missionary !== null)
              .map((line) => [
                [line.missionary, line.gift.currency],
                line.cents,
              ]),
          ),
        };
      }

      const answered = (record: PersonRecord) => ({
        ids: giftIds(record),
        anonymity: record.gifts.map((gift) => gift.is_anonymous),
        truncated: record.gifts_truncated,
        last: record.last_gift_on,
        lifetime: sumBy(
          record.by_currency.map((row) => [row.currency, row.lifetime_cents]),
        ),
        unlisted: sumBy(
          record.by_currency
            .filter((row) => row.unlisted_cents > 0)
            .map((row) => [row.currency, row.unlisted_cents]),
        ),
        funds: sumBy(
          record.by_fund.map((row) => [[row.fund_id, row.currency], row.cents]),
        ),
        workers: sumBy(
          record.by_worker.map((row) => [
            [row.missionary_id, row.currency],
            row.cents,
          ]),
        ),
      });

      it.each([
        { seed: 21 },
        { seed: 22, linked: true },
        { seed: 23, secondCurrency: true },
        { seed: 24, linked: true, secondCurrency: true },
      ])("ledger %o", (mix) =>
        inTx(db, async () => {
          const { A, finance, development } = await world();

          const viewers = [
            { who: finance, seesGivers: true },
            { who: await staff(db, A, "admin"), seesGivers: true },
            { who: development, seesGivers: false },
          ];

          const { donors } = await randomLedger(db, A, finance, {
            gifts: 130,
            ...mix,
          });

          const ledger = ledgerGifts(await organizationRows(db, A));
          let figures = 0;

          for (const { who, seesGivers } of viewers) {
            for (const donor of donors) {
              const gifts = ledger.filter(
                (gift) =>
                  gift.donor === donor && (seesGivers || !gift.anonymous),
              );

              for (const limit of [100, 4]) {
                const answer = answered(await open(db, who, donor, limit));
                expect(answer, JSON.stringify({ donor, limit })).toEqual(
                  expected(gifts, limit),
                );
                figures += Object.keys(answer.funds).length;
              }
            }
          }

          expect(figures).toBeGreaterThan(100);
        }),
      );
    });

    it("is what the unit tests' stand-in answers from the same rows", () =>
      inTx(db, async () => {
        const { A, finance, development } = await world();

        const { donors } = await randomLedger(db, A, finance, {
          seed: 25,
          gifts: 130,
          linked: true,
          secondCurrency: true,
        });

        const tables: Record<string, z.infer<typeof jsonObjectSchema>[]> =
          await organizationRows(db, A);

        for (const table of [
          "staged_gifts",
          "staged_gift_allocations",
          "contribution_corrections",
          "contribution_correction_requests",
        ]) {
          const { rows } = await db.query(
            `SELECT to_jsonb(r) AS row FROM public.${table} AS r WHERE r.tenant_id = $1`,
            [A.tenant],
          );

          tables[table] = rows.map((row) =>
            jsonObjectSchema.parse(readRow(row).row),
          );
        }

        for (const [who, seesGivers] of [
          [finance, true],
          [development, false],
        ] as const) {
          for (const donor of donors) {
            for (const limit of [100, 4]) {
              const real = jsonObjectSchema.parse(
                await stored(db, who, donor, limit),
              );

              const standIn = crmPersonRecordDocument(
                {
                  ...tables,
                  staff_posted_contribution_rows: [
                    real.posted_rows,
                    real.imported_rows,
                  ].flatMap((rows) => z.array(jsonObjectSchema).parse(rows)),
                },
                { p_donor_id: donor, p_limit: limit },
                { seesGivers, seesDisputes: seesGivers },
              );

              expect(standIn, JSON.stringify({ donor, limit })).toEqual(real);
            }
          }
        }
      }));

    describe("a gift the caller may not connect to this person", () => {
      it("changes nothing in the answer, whether it is unposted, posted or imported, and finance sees each one", () =>
        inTx(db, async () => {
          const { A, admin } = await posting.world();
          const finance = await staff(db, A, "finance");
          const development = await staff(db, A, "development");
          const giver = await posting.giver(A);
          await posting.approve(await posting.stage(A, admin, { giver }));
          await kit.gift(A, giver.id, "2025-02-03", [{ cents: 700 }], {
            imported: true,
          });
          const before = await stored(db, development, giver.id);

          const waiting = await posting.stage(A, admin, {
            giver,
            anonymous: true,
          });

          const posted = await posting.stage(A, admin, {
            giver,
            anonymous: true,
          });

          await posting.approve(posted);

          const imported = await kit.gift(
            A,
            giver.id,
            "2027-01-02",
            [{ cents: 900 }],
            { anonymous: true, imported: true },
          );

          await expect(stored(db, development, giver.id)).resolves.toEqual(
            before,
          );

          const seen = await open(db, finance, giver.id);

          expect(giftIds(seen)).toHaveLength(5);

          const anonymous = seen.gifts.flatMap((gift) =>
            gift.is_anonymous ? [gift.donation_id ?? gift.id] : [],
          );

          expect(new Set(anonymous)).toEqual(
            new Set([waiting.donation, posted.donation, imported]),
          );
          expect(giftIds(seen)).toEqual(
            expect.arrayContaining([
              waiting.donation,
              posted.donation,
              imported,
            ]),
          );
        }));

      it("follows a correction of who may be named, in both directions", () =>
        inTx(db, async () => {
          const { A, finance, development, giver } = await world();

          const hidden = await kit.gift(A, giver, "2026-02-01", [
            { cents: 500 },
          ]);

          const shown = await kit.gift(
            A,
            giver,
            "2026-02-02",
            [{ cents: 800 }],
            { anonymous: true },
          );

          expect(giftIds(await open(db, development, giver))).toEqual([hidden]);

          await kit.succeed(A, finance, hidden, "anonymity_correction", {
            anonymous: true,
          });
          await kit.succeed(A, finance, shown, "anonymity_correction", {
            anonymous: false,
          });

          const record = await open(db, development, giver);

          expect(giftIds(record)).toEqual([shown]);
          expect(record.gifts[0]?.is_anonymous).toBe(false);
          const all = await open(db, finance, giver);

          expect(all.gifts).toMatchObject([
            { id: shown, is_anonymous: false },
            { id: hidden, is_anonymous: true },
          ]);
          expect(record.by_currency).toEqual([
            { currency: "usd", lifetime_cents: 800, unlisted_cents: 0 },
          ]);
        }));

      it("does not make a full list say that it was cut", () =>
        inTx(db, async () => {
          const { A, finance, development, giver } = await world();
          const day = "date '2024-01-01' + n";
          await kit.postGifts(A, giver, 100, 1000, day);

          await expect(open(db, development, giver)).resolves.toMatchObject({
            gifts_truncated: false,
          });

          await kit.gift(A, giver, "2026-01-01", [{ cents: 5 }], {
            anonymous: true,
          });

          const cut = await open(db, development, giver);

          expect(cut.gifts).toHaveLength(100);
          expect(cut.gifts_truncated).toBe(false);
          expect(cut.by_currency).toMatchObject([{ unlisted_cents: 0 }]);

          const whole = await open(db, finance, giver);

          expect(whole.gifts).toHaveLength(100);
          expect(whole.gifts_truncated).toBe(true);
          expect(whole.by_currency).toMatchObject([{ unlisted_cents: 1000 }]);
        }));
    });

    it("keeps a voided import in the list with nothing given, and leaves the fee cover out of what a gift was", () =>
      inTx(db, async () => {
        const { A, finance, giver } = await world();

        const voided = await kit.gift(
          A,
          giver,
          "2026-02-01",
          [{ cents: 900 }],
          { imported: true },
        );

        const covered = await kit.gift(A, giver, "2026-01-01", [
          { cents: 1000 },
          { cents: 45, fee: true },
        ]);

        await kit.succeed(A, finance, voided, "imported_void");

        const record = await open(db, finance, giver);

        expect(record.gifts).toMatchObject([
          { id: voided, posted_cents: 900, current_cents: 0 },
          { id: covered, posted_cents: 1000, current_cents: 1000 },
        ]);
        expect(record).toMatchObject({
          last_gift_on: "2026-01-01",
          by_currency: [
            { currency: "usd", lifetime_cents: 1000, unlisted_cents: 0 },
          ],
        });
      }));

    describe("who may open it", () => {
      it("refuses everyone but active staff of the organization, and finds no person of another one", () =>
        inTx(db, async () => {
          const { A, B, finance, giver } = await world();
          const donorLogin = await books.member(A, "donor", null);
          const workerLogin = await books.member(A, "missionary", null);
          const suspended = await books.member(A, "staff", "finance");
          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [suspended.assignment],
          );

          for (const who of [donorLogin, workerLogin, suspended]) {
            const answer = await ask(db, who, giver);
            expect(answer.ok).toBe(false);
            expect(answer.code).toBe("42501");
          }

          for (const name of ["anon", "service_role"]) {
            await db.query("SAVEPOINT direct");
            await role(db, name);

            const answer = await attempt(db, `SELECT public.${LIVE}($1)`, [
              giver,
            ]);

            await db.query("ROLLBACK TO SAVEPOINT direct");
            await role(db, null);
            expect(refusal(answer)).toBe(
              `42501 permission denied for function ${LIVE}`,
            );
          }

          const elsewhere = await staff(db, B, "admin");

          await expect(stored(db, elsewhere, giver)).resolves.toBeNull();
          await expect(stored(db, finance, randomUUID())).resolves.toBeNull();
        }));

      async function withhold(bundle: string, capability: string) {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS definition",
        );

        const before = readText(readRow(rows[0]).definition);
        const held = `('${bundle}', '${capability}')`;
        expect(before.split(held)).toHaveLength(2);
        await db.query(
          before.replace(held, `('${bundle}', 'admin.dashboard.access')`),
        );
      }

      it("needs admin.crm.manage, and contributions.view_detail to count monthly commitments", () =>
        inTx(db, async () => {
          const { A, development, giver } = await world();
          await commitment(db, A, { donor: giver, invoice: null });

          await expect(open(db, development, giver)).resolves.toMatchObject({
            commitments: { active: 1 },
          });

          await withhold("staff_development", "contributions.view_detail");

          await expect(open(db, development, giver)).resolves.toMatchObject({
            commitments: { active: 0 },
          });

          await withhold("staff_base", "admin.crm.manage");

          for (const id of [giver, randomUUID()]) {
            expect(refusal(await ask(db, development, id))).toBe(
              "42501 Forbidden: requires admin.crm.manage",
            );
          }
        }));

      it("lists 1 to 100 gifts", () =>
        inTx(db, async () => {
          const { finance, giver } = await world();

          for (const limit of [0, 101, -1, null]) {
            expect(refusal(await ask(db, finance, giver, limit))).toBe(
              "22023 p_limit must be between 1 and 100.",
            );
          }

          expect((await ask(db, finance, giver, 1)).ok).toBe(true);
        }));
    });

    describe("regular commitments", () => {
      const STATUSES = [
        "active",
        "past_due",
        "stop_pending",
        "cancelled",
        "pending",
        "not_started",
      ];

      async function listCounts(who: Staff, donor: string) {
        const answer = await asCaller(
          db,
          who,
          "SELECT public.staff_recurring_commitments($1, $2, NULL, 200) AS list",
          [who.tenant, donor],
        );

        if (answer.code === "42501") {
          return { active: 0, at_risk: 0, lapsed: 0 };
        }

        if (!answer.ok) {
          throw new Error(`The staff list failed: ${refusal(answer)}`);
        }

        const statuses = z
          .array(z.looseObject({ status: z.string() }))
          .parse(readRow(answer.rows[0]).list)
          .map((row) => row.status);

        const count = (...of: string[]) =>
          statuses.filter((status) => of.includes(status)).length;

        return {
          active: count("active", "past_due", "stop_pending"),
          at_risk: count("past_due"),
          lapsed: count("cancelled"),
        };
      }

      it("counts exactly the monthly commitments the staff list shows this caller under this person", () =>
        inTx(db, async () => {
          const { A } = await world();

          const givers = [
            await kit.donor(A, { name: "Named" }),
            await kit.donor(A, {
              name: "Chose anonymity",
              preferences: { defaultAnonymousToRecipient: true },
            }),
            await kit.donor(A, {
              name: "Not in public",
              preferences: { defaultAnonymousToPublic: true },
            }),
            await kit.donor(A, { name: "Restricted" }),
          ];

          await role(db, null);
          await db.query(
            `UPDATE public.parties
                SET security_level = 'restricted', security_level_source = 'manual', public_alias = 'Alias'
              WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
            [givers[3]],
          );

          for (const donor of givers) {
            for (const status of STATUSES) {
              for (const anonymous of [false, true]) {
                await commitment(db, A, {
                  donor,
                  status,
                  anonymous,
                  invoice: null,
                });
              }
            }

            await commitment(db, A, {
              donor,
              needsProof: true,
              invoice: null,
            });
          }

          const seen = new Set<number>();

          for (const [name, who] of await books.team(A)) {
            for (const donor of givers) {
              const answer = await ask(db, who, donor);

              if (!answer.ok) {
                continue;
              }

              const { commitments } = document.parse(
                readRow(answer.rows[0]).document,
              );

              expect([name, commitments]).toEqual([
                name,
                await listCounts(who, donor),
              ]);
              seen.add(commitments.active);
            }
          }

          expect([...seen].toSorted((a, b) => a - b)).toEqual([0, 3, 6]);
        }));

      it("answers the same with and without a commitment the caller may not see", () =>
        inTx(db, async () => {
          const { A, development, finance, giver } = await world();
          await commitment(db, A, { donor: giver, invoice: null });
          const before = await stored(db, development, giver);

          await commitment(db, A, {
            donor: giver,
            anonymous: true,
            status: "past_due",
            invoice: null,
          });
          await commitment(db, A, {
            donor: giver,
            needsProof: true,
            invoice: null,
          });

          await expect(stored(db, development, giver)).resolves.toEqual(before);
          expect((await open(db, finance, giver)).commitments).toEqual({
            active: 2,
            at_risk: 1,
            lapsed: 0,
          });
        }));

      it("counts every pledge beside them, and one due before today as at risk", () =>
        inTx(db, async () => {
          const { A, B, development, giver } = await world();
          await commitment(db, A, { donor: giver, invoice: null });
          const other = await kit.donor(B, { name: "Elsewhere" });
          await commitment(db, B, { donor: other, invoice: null });
          await role(db, null);
          await db.query(
            `INSERT INTO public.donor_pledges (tenant_id, donor_id, amount, frequency, status, next_payment_date)
             SELECT $1, $2, 1000, 'monthly', p.status, (now() AT TIME ZONE 'UTC')::date + p.days
               FROM (VALUES ('active', -1), ('active', 0), ('active', 1), ('active', NULL),
                            ('lapsed', -1), ('cancelled', 1), ('completed', -1)) AS p(status, days),
                    generate_series(1, 20)`,
            [A.tenant, giver],
          );

          expect((await open(db, development, giver)).commitments).toEqual({
            active: 81,
            at_risk: 40,
            lapsed: 40,
          });
        }));
    });

    describe("what a role is not shown", () => {
      it("names a protected worker by the alias staff see, and gives an organization's own books no name", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const open_ = await worker(db, A, "standard");
          const alias = await worker(db, A, "high_risk", "East team");
          const sensitive = await worker(db, A, "sensitive", "Not used");
          const behind = await worker(db, A, "restricted", "Behind a fund");
          const fund = await kit.fund(A, "Support", { worker: behind });

          await kit.gift(A, giver, "2026-02-01", [
            { cents: 100, missionary: open_ },
            { cents: 200, missionary: alias },
            { cents: 300, missionary: sensitive },
            { cents: 400, fund },
            { cents: 12, fee: true },
          ]);

          const record = await open(db, finance, giver);

          expect(
            Object.fromEntries(record.workers.map((w) => [w.id, w.name])),
          ).toEqual({
            [open_]: "Rest1 worker",
            [alias]: "East team",
            [sensitive]: "Rest1 worker",
            [behind]: "Behind a fund",
          });
          expect(record.funds.map((row) => row.name)).toEqual(["Support"]);
        }));

      it("gives disputes to finance and administrators only, the kept Twenty id with its capability only, and a payment reference to nobody", () =>
        inTx(db, async () => {
          const { A, admin } = await posting.world();
          const giver = await posting.giver(A);
          const gift = await posting.stage(A, admin, { giver });

          const event = await storeEvent(db, A, {
            pi: gift.pi,
            amount: 10_000,
            type: "charge.dispute.created",
          });

          await role(db, null);
          await db.query(
            "UPDATE public.staged_gifts SET twenty_record_id = 'kept-id' WHERE id = $1",
            [gift.stageId],
          );
          await db.query(
            `INSERT INTO public.gift_disputes (tenant_id, donation_id, provider_account_ref, livemode,
               payment_intent_id, dispute_id, amount_cents, gift_cents, currency, status, last_event_id, observed_at)
             VALUES ($1, $2, $3, false, $4, 'dp_personrecord', 10000, 6000, 'usd', 'open', $5, now())`,
            [A.tenant, gift.donation, A.account, gift.pi, event.id],
          );

          for (const [name, who] of await books.team(A)) {
            const answer = await ask(db, who, giver.id);

            if (!answer.ok) {
              continue;
            }

            const capability = await asCaller(
              db,
              who,
              "SELECT authz.assignment_holds('contributions.use_provider_actions') AS holds",
            );

            const raw = readRow(answer.rows[0]).document;
            const record = document.parse(raw);

            expect([name, record.disputes]).toEqual([
              name,
              ["admin", "finance"].includes(name)
                ? [
                    {
                      donation_id: gift.donation,
                      status: "open",
                      amount_cents: 10_000,
                      gift_cents: 6000,
                      reserved_cents: 6000,
                      currency: "usd",
                    },
                  ]
                : [],
            ]);
            expect([name, record.staged_gifts]).toMatchObject([
              name,
              [
                {
                  twenty_record_id:
                    readRow(capability.rows[0]).holds === true
                      ? "kept-id"
                      : null,
                },
              ],
            ]);
            expect(JSON.stringify(raw)).not.toMatch(
              /"(?:pi|ch|py|dp|evt|acct|sub|cus)_/,
            );
          }
        }));

      it("lists the disputes that are open or lost, never a warning or one that was closed or won", () =>
        inTx(db, async () => {
          const { A, admin } = await posting.world();
          const giver = await posting.giver(A);
          const gift = await posting.stage(A, admin, { giver });

          const event = await storeEvent(db, A, {
            pi: gift.pi,
            amount: 10_000,
            type: "charge.dispute.created",
          });

          await role(db, null);
          await db.query(
            `INSERT INTO public.gift_disputes (tenant_id, donation_id, provider_account_ref, livemode,
               payment_intent_id, dispute_id, amount_cents, gift_cents, currency, status, last_event_id, observed_at)
             SELECT $1, $2, $3, false, $4, 'dp_' || made.status, 10000, 10000, 'usd', made.status, $5, now()
               FROM unnest(ARRAY['warning', 'closed', 'open', 'lost', 'won']) AS made(status)`,
            [A.tenant, gift.donation, A.account, gift.pi, event.id],
          );

          const { disputes } = await open(db, admin, giver.id);

          expect(
            disputes.map((dispute) => dispute.status).toSorted(compareText),
          ).toEqual(["lost", "open"]);
        }));

      it("gives no name for the fund that holds covered fees, though the gift's split points to it", () =>
        inTx(db, async () => {
          const { A, admin } = await posting.world();
          const giver = await posting.giver(A);
          await posting.stage(A, admin, { giver });

          const fees = readRow(
            (
              await db.query(
                "SELECT id FROM public.funds WHERE tenant_id = $1 AND system_purpose = 'fee_cover'",
                [A.tenant],
              )
            ).rows[0],
          );

          const record = await open(db, admin, giver.id);

          expect(record.allocations.map((part) => part.fund_id)).toContain(
            readText(fees.id),
          );
          expect(record.funds.map((fund) => fund.id)).toEqual([A.fund]);
        }));

      it("names the one login a person has, and none when there are two", () =>
        inTx(db, async () => {
          const { A, finance } = await world();
          const one = await books.donor(A, "One login", { logins: 1 });
          const two = await books.donor(A, "Two logins", { logins: 2 });

          expect((await open(db, finance, one)).donor.profile_id).toBeTruthy();
          expect((await open(db, finance, two)).donor.profile_id).toBeNull();
        }));
    });

    describe("while other sessions write", () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      const reader = new Client({ connectionString: ADMIN_URL });
      const sessions = [holder, reader];

      beforeAll(() =>
        Promise.all(sessions.map((session) => session.connect())),
      );

      afterAll(() => Promise.all(sessions.map((session) => session.end())));

      async function pidOf(session: Client) {
        const { rows } = await session.query("SELECT pg_backend_pid() AS pid");

        return readInteger(readRow(rows[0]).pid);
      }

      async function untilBlocked(pid: number, by: number) {
        for (let turn = 0; turn < 800; turn += 1) {
          const { rows } = await db.query("SELECT pg_blocking_pids($1) AS b", [
            pid,
          ]);

          if (readBlockingPids(readRow(rows[0]).b).includes(by)) {
            return;
          }

          await wait(25);
        }

        throw new Error("The record never waited for the held table");
      }

      async function addVolatileCopy() {
        const { rows } = await reader.query(
          "SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc AS p WHERE p.proname = $1",
          [LIVE],
        );

        const copy = readText(readRow(rows[0]).definition)
          .replace(`public.${LIVE}`, `public.${COPY}`)
          .replace(/^ STABLE /m, " VOLATILE ");

        expect(copy).toContain(" VOLATILE SECURITY DEFINER");
        await reader.query(copy);
        await reader.query(
          `GRANT EXECUTE ON FUNCTION public.${COPY}(uuid, integer) TO authenticated`,
        );
      }

      async function readAcrossWrites(name: string) {
        let fx: Fixture | null = null;
        let reading: ReturnType<typeof ask> | null = null;

        try {
          await db.query("BEGIN");
          fx = await seedTwoTenants(db);
          const side: Side = fx.A;
          const finance = await staff(db, side, "finance");
          const giver = await kit.donor(side, { name: "Ada Giver" });
          await kit.gift(side, giver, "2026-02-01", [{ cents: 5000 }]);
          await db.query("COMMIT");

          const now = () => inTx(db, () => open(db, finance, giver));
          const before = await now();
          const readerPid = await pidOf(reader);
          const holderPid = await pidOf(holder);
          await reader.query("BEGIN");
          await reader.query("SET LOCAL lock_timeout = '60s'");

          if (name === COPY) {
            await addVolatileCopy();
          }

          await holder.query("BEGIN");
          await holder.query(
            "LOCK TABLE public.recurring_groups IN ACCESS EXCLUSIVE MODE",
          );
          reading = ask(reader, finance, giver, 100, name);
          await untilBlocked(readerPid, holderPid);

          await db.query("BEGIN");
          await db.query("SET LOCAL lock_timeout = '10s'");
          await kit.gift(side, giver, "2026-03-01", [{ cents: 700 }]);
          await db.query(
            `INSERT INTO public.donor_pledges (tenant_id, donor_id, amount, frequency, status, next_payment_date)
             VALUES ($1, $2, 1000, 'monthly', 'active', DATE '2026-01-01')`,
            [side.tenant, giver],
          );
          await db.query("COMMIT");
          await holder.query("ROLLBACK");

          const answer = await reading;
          expect(answer.ok, answer.message).toBe(true);

          return {
            before,
            during: document.parse(readRow(answer.rows[0]).document),
            after: await now(),
          };
        } finally {
          await db.query("ROLLBACK");
          await holder.query("ROLLBACK");
          await reading;
          await reader.query("ROLLBACK");

          if (fx) {
            await removeTwoTenants(db, fx);
          }
        }
      }

      it("gives the gifts and the commitments of the moment it was asked, though a later part was read after the writes", async () => {
        const { before, during, after } = await readAcrossWrites(LIVE);

        expect(after.commitments).toEqual({ active: 1, at_risk: 1, lapsed: 0 });
        expect(after.gifts).toHaveLength(2);
        expect(during).toEqual(before);
      });

      it("would mix two moments if the function were VOLATILE, which is what this test can tell apart", async () => {
        const { before, during, after } = await readAcrossWrites(COPY);

        expect(during.gifts).toEqual(before.gifts);
        expect(during.commitments).toEqual(after.commitments);
      });
    });

    describe("the work it does", () => {
      it("grows with this person's history and not with the organization's, on an index for commitments too", () =>
        inTx(db, async () => {
          const { A, admin } = await posting.world();
          const finance = await staff(db, A, "finance");
          const online = await posting.giver(A);
          const giver = online.id;

          for (let n = 0; n < 3; n += 1) {
            await posting.approve(
              await posting.stage(A, admin, { giver: online }),
            );
          }

          const busy = await kit.donor(A, { name: "Busy Giver" });
          await kit.postGifts(
            A,
            busy,
            3000,
            100,
            "DATE '2020-01-01' + n % 900",
          );

          const own = await kit.postGifts(
            A,
            giver,
            30,
            100,
            "DATE '2026-01-01' + n",
          );

          for (const gift of own.slice(0, 10)) {
            await kit.refund(gift, 10);
          }

          await role(db, null);
          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries",
          );
          await db.query(
            `INSERT INTO public.posted_gift_entries (tenant_id, posted_gift_id, posted_gift_line_id,
               legal_entity_id, currency, entry_kind, amount_delta_cents, source_key)
             SELECT l.tenant_id, l.posted_gift_id, l.id, l.legal_entity_id, l.currency, 'refund_reversal', -1, l.id::text
               FROM public.posted_gift_lines AS l
               JOIN public.posted_gifts AS g ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
              WHERE g.donor_id = $1`,
            [busy],
          );
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, fund_id, intake_format)
             SELECT $1, CASE WHEN n <= 20 THEN $2::uuid ELSE $3::uuid END, 100 + n, 'usd', 'completed',
                    DATE '2026-01-01' + n % 300, $4, 'legacy_header'
               FROM generate_series(1, 3000) AS n`,
            [A.tenant, giver, busy, A.fund],
          );
          await db.query(
            "ANALYZE public.donations, public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries",
          );

          const plans: Plan[] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              plans.push(...nodes(explainPlan(message)));
            }
          };

          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
            SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
            SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
          db.on("notice", collect);

          try {
            await open(db, finance, giver);
          } finally {
            db.off("notice", collect);
            await role(db, null);
            await db.query(
              "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
            );
          }

          const ledger = plans.filter((plan) =>
            [
              "donations",
              "posted_gifts",
              "posted_gift_lines",
              "posted_gift_entries",
              "contribution_adjustments",
            ].includes(plan["Relation Name"] ?? ""),
          );

          const most = Math.max(
            ...ledger.map(
              (plan) =>
                (plan["Actual Rows"] +
                  (plan["Rows Removed by Filter"] ?? 0) +
                  (plan["Rows Removed by Index Recheck"] ?? 0)) *
                plan["Actual Loops"],
            ),
          );

          expect(ledger.length).toBeGreaterThan(5);
          expect(most).toBeGreaterThan(0);
          expect(most).toBeLessThan(200);

          const { rows } = await db.query(
            `SELECT i.indisvalid AND i.indisready AS usable, pg_get_indexdef(i.indexrelid) AS definition
               FROM pg_index AS i WHERE i.indexrelid = 'public.recurring_groups_tenant_donor_idx'::regclass`,
          );

          expect(rows).toEqual([
            {
              usable: true,
              definition:
                "CREATE INDEX recurring_groups_tenant_donor_idx ON public.recurring_groups USING btree (tenant_id, donor_id) WHERE (donor_id IS NOT NULL)",
            },
          ]);
        }));
    });
  },
);
