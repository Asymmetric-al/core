import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { givingKit } from "./staff-report-kit";
import { randomLedger } from "./staff-report-random-ledger";
import {
  askReport,
  expectedReport,
  organizationRows,
  readReport,
} from "./staff-report-rows";
import type { ReportDocument, ReportRequest } from "./staff-report-rows";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  refusal,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest1-harness";

const SLICES = ["funds", "missionaries", "donors"] as const;

const PERIODS = [
  {},
  { from: "2026-02-10", toExclusive: "2026-04-01" },
  { from: "2026-03-15" },
  { toExclusive: "2026-01-20" },
  { from: "2026-04-01", toExclusive: "2026-03-01" },
] as const;

function money({ rows }: ReportDocument) {
  return Object.fromEntries(
    rows.map((row) => [
      row.label,
      [
        row.amounts.reduce((sum, { amount_cents }) => sum + amount_cents, 0),
        row.gift_count,
      ],
    ]),
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "the figures of the staff giving report",
  { timeout: 480_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const kit = givingKit(db);

    async function world() {
      const { A, B } = await seedTwoTenants(db);

      return {
        A,
        B,
        finance: await staff(db, A, "finance"),
        giver: await kit.donor(A, { name: "Ada Giver" }),
      };
    }

    describe("against each gift worked out on its own from the canonical view", () => {
      function requests(funds: string[]): ReportRequest[] {
        return SLICES.flatMap((slice): ReportRequest[] => [
          ...PERIODS.map((period) => ({ slice, ...period })),
          { slice, search: "GIVER" },
          { slice, search: "e", limit: 30 },
          { slice, limit: 7, ...PERIODS[1] },
          { slice, purpose: "export" },
          { slice, purpose: "export", search: "giver", limit: 45 },
          ...(slice === "funds"
            ? [
                { slice, fundKind: "organization" as const },
                {
                  slice,
                  fundKind: "organization" as const,
                  purpose: "export" as const,
                  search: "water",
                },
                ...funds.map((fundId) => ({
                  slice,
                  fundId,
                  purpose: "members" as const,
                })),
                { slice, purpose: "members" as const, limit: 40 },
              ]
            : []),
        ]);
      }

      it.each([
        { seed: 11 },
        { seed: 12, linked: true },
        { seed: 13, secondCurrency: true },
        { seed: 14, linked: true, secondCurrency: true },
      ])("ledger %o", (mix) =>
        inTx(db, async () => {
          const { A, B, finance } = await world();

          const viewers = [
            { who: finance, seesGivers: true },
            { who: await staff(db, A, "admin"), seesGivers: true },
            { who: await staff(db, A, "development"), seesGivers: false },
          ];

          const { funds } = await randomLedger(db, A, finance, {
            gifts: 110,
            ...mix,
          });

          await randomLedger(db, B, await staff(db, B, "finance"), {
            gifts: 15,
            seed: mix.seed,
          });

          const rows = await organizationRows(db, A);
          let compared = 0;

          for (const { who, seesGivers } of viewers) {
            for (const request of requests(funds)) {
              const { document } = expectedReport(rows, request, {
                seesGivers,
              });

              await expect(
                readReport(db, who, request),
                JSON.stringify({ request, seesGivers }),
              ).resolves.toEqual(document);
              compared += document.rows.length;
            }
          }

          expect(compared).toBeGreaterThan(400);
        }),
      );

      it("reads a gift nobody has touched exactly as the canonical view gives it", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const ann = await worker(db, A, "standard");
          const supported = await kit.fund(A, "Ann support", { worker: ann });

          await kit.gift(A, giver, "2026-03-01", [
            { cents: 700, fund: supported },
            { cents: 300, missionary: ann },
            { cents: 45, fee: true },
          ]);
          await kit.gift(A, giver, "2026-03-02", [{ cents: 900 }], {
            anonymous: true,
            imported: true,
          });

          const rows = await organizationRows(db, A);

          expect(rows.posted_gift_effective_lines).toHaveLength(3);

          for (const slice of SLICES) {
            await expect(readReport(db, finance, { slice })).resolves.toEqual(
              expectedReport(rows, { slice }, { seesGivers: true }).document,
            );
          }

          expect(
            money(await readReport(db, finance, { slice: "missionaries" })),
          ).toEqual({
            "Rest1 worker": [1000, 1],
            "Unassigned missionary": [900, 1],
          });
        }));
    });

    describe("for a posted gift", () => {
      it("nets refunds and what was put back, and drops a gift with nothing left", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const water = await kit.fund(A, "Water");

          const split = await kit.gift(A, giver, "2026-02-01", [
            { cents: 6000 },
            { cents: 4000, fund: water },
          ]);

          const gone = await kit.gift(A, giver, "2026-02-02", [{ cents: 500 }]);

          await kit.refund(split, 1500, 1);
          await kit.reinstate(split, 500, 1);
          await kit.refund(gone, 500);

          const report = await readReport(db, finance, { slice: "funds" });

          expect(Object.values(money(report))).toEqual([
            [6000, 1],
            [3000, 1],
          ]);
          expect(report.totals).toEqual({
            gift_count: 1,
            donor_count: 1,
            row_count: 2,
            amounts: [{ currency: "usd", amount_cents: 9000 }],
          });
          expect(report.completeness.included_gift_count).toBe(2);
        }));

      it("follows a fund correction and drops a voided gift", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const from = await kit.fund(A, "Before");
          const to = await kit.fund(A, "After");

          const moved = await kit.gift(A, giver, "2026-02-01", [
            { cents: 800, fund: from },
          ]);

          const imported = await kit.gift(
            A,
            giver,
            "2026-02-01",
            [{ cents: 9000, fund: from }],
            { imported: true },
          );

          await kit.moveFund(A, finance, moved, from, to);
          await kit.succeed(A, finance, imported, "imported_void");

          expect(
            money(await readReport(db, finance, { slice: "funds" })),
          ).toEqual({ After: [800, 1] });
        }));

      it("shares out an older refund that names no line, as the canonical view does", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const water = await kit.fund(A, "Water");

          const gift = await kit.gift(A, giver, "2026-02-01", [
            { cents: 7501 },
            { cents: 2500, fund: water },
          ]);

          await allowOlderEntriesWithoutLine(db);
          await db.query(
            `INSERT INTO public.posted_gift_entries (tenant_id, posted_gift_id, legal_entity_id, currency,
               entry_kind, amount_delta_cents, source_key)
             VALUES ($1, $2, $3, 'usd', 'refund_reversal', -1000, 'older-refund')`,
            [A.tenant, gift, A.entity],
          );

          const report = await readReport(db, finance, { slice: "funds" });
          const rows = await organizationRows(db, A);

          expect(report).toEqual(
            expectedReport(rows, { slice: "funds" }, { seesGivers: true })
              .document,
          );
          expect(report.totals.amounts).toEqual([
            { currency: "usd", amount_cents: 9001 },
          ]);
        }));

      it("is counted in the period of its gift date, not of the day it was entered", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          await kit.gift(A, giver, "2024-12-31", [{ cents: 100 }]);
          await kit.gift(A, giver, "2025-01-01", [{ cents: 20 }]);
          await kit.gift(A, giver, "2025-12-31", [{ cents: 3 }]);
          await kit.gift(A, giver, "2026-01-01", [{ cents: 4000 }]);

          const { rows, totals } = await readReport(db, finance, {
            slice: "donors",
            from: "2025-01-01",
            toExclusive: "2026-01-01",
          });

          expect(totals.amounts).toEqual([
            { currency: "usd", amount_cents: 23 },
          ]);
          expect(rows.map((row) => row.last_gift_date)).toEqual(["2025-12-31"]);
        }));
    });

    describe("for a legacy gift", () => {
      it("counts settled gifts only, however the settled status was written", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();

          for (const status of [
            "completed",
            "succeeded",
            "Succeeded",
            "success",
            "pending",
            "failed",
            "refunded",
          ]) {
            await kit.legacyGift(A, giver, 10_000, { status });
          }

          const { totals } = await readReport(db, finance, { slice: "funds" });

          expect([totals.gift_count, totals.amounts]).toEqual([
            4,
            [{ currency: "usd", amount_cents: 40_000 }],
          ]);
        }));

      it("nets the refund, and drops a gift refunded in full", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          await kit.legacyGift(A, giver, 10_000, { refund: 2500 });
          await kit.legacyGift(A, giver, 5000, { refund: 5000 });

          const { totals } = await readReport(db, finance, { slice: "funds" });

          expect([totals.gift_count, totals.amounts]).toEqual([
            1,
            [{ currency: "usd", amount_cents: 7500 }],
          ]);
        }));

      it("applies the latest applied correction of the amount and the fund, never a reversed one", () =>
        inTx(db, async () => {
          const { A, B, finance, giver } = await world();
          const building = await kit.fund(A, "Building");
          const general = await kit.fund(A, "General");
          const base = { fund: general };

          const corrected = await kit.legacyGift(A, giver, 10_000, base);
          const kept = await kit.legacyGift(A, giver, 4000, base);
          await kit.correctLegacy(A, corrected, { amountCents: 9000 });
          await kit.correctLegacy(A, corrected, {
            amountCents: 8000,
            fundId: building,
          });
          await kit.correctLegacy(A, kept, { amountCents: 1 }, "reversed");

          const other = await kit.donor(B, { name: "Elsewhere" });
          await kit.legacyGift(B, other, 777_777);

          expect(
            money(await readReport(db, finance, { slice: "funds" })),
          ).toEqual({ Building: [8000, 1], General: [4000, 1] });
        }));

      it("lets the higher id win between two corrections made at the same instant", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const gift = await kit.legacyGift(A, giver, 10_000);
          await role(db, null);
          await db.query(
            `INSERT INTO public.contribution_adjustments (id, tenant_id, donation_id, adjustment_type, status,
               effective_values, reason, source_surface, created_at)
             SELECT c.id, $1, $2, 'correction', 'applied', jsonb_build_object('amountCents', c.cents),
               'Staff report fixture', 'api', now()
               FROM (VALUES ('ffffffff-ffff-4fff-8fff-fffffffffff2'::uuid, 7000),
                            ('ffffffff-ffff-4fff-8fff-fffffffffff1'::uuid, 6000)) AS c(id, cents)`,
            [A.tenant, gift],
          );

          const { totals } = await readReport(db, finance, { slice: "funds" });

          expect(totals.amounts).toEqual([
            { currency: "usd", amount_cents: 7000 },
          ]);
        }));

      it("lets a corrected payment state decide whether the gift settled", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();

          for (const [cents, status, paymentStatus] of [
            [7000, "pending", "completed"],
            [2000, "failed", "completed"],
            [9000, "completed", "failed"],
          ] as const) {
            await kit.correctLegacy(
              A,
              await kit.legacyGift(A, giver, cents, { status }),
              { paymentStatus },
            );
          }

          const { totals } = await readReport(db, finance, { slice: "funds" });

          expect([totals.gift_count, totals.amounts]).toEqual([
            2,
            [{ currency: "usd", amount_cents: 9000 }],
          ]);
        }));

      it("splits a reallocated gift between its funds and counts it once", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const first = await kit.fund(A, "First");
          const second = await kit.fund(A, "Second");
          const gift = await kit.legacyGift(A, giver, 10_000);

          await kit.correctLegacy(A, gift, {
            designationLines: [
              { id: "1", amountCents: 6000, fundId: first, missionaryId: null },
              {
                id: "2",
                amountCents: 4000,
                fundId: second,
                missionaryId: null,
              },
            ],
          });

          const report = await readReport(db, finance, { slice: "funds" });

          expect(money(report)).toEqual({
            First: [6000, 1],
            Second: [4000, 1],
          });
          expect(report.totals.gift_count).toBe(1);
        }));

      it("is left to its posted gift once it has one", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          await kit.allowOlderGifts();

          const donation = await kit.legacyGift(A, giver, 5000);
          await kit.gift(A, giver, "2026-02-15", [{ cents: 5000 }], {
            donation,
          });

          const { completeness, members, totals } = await readReport(
            db,
            finance,
            { slice: "funds", purpose: "members" },
          );

          expect(totals.amounts).toEqual([
            { currency: "usd", amount_cents: 5000 },
          ]);
          expect(completeness.included_gift_count).toBe(1);
          expect(members).toEqual({
            donation_ids: [donation],
            gifts_without_donation: 0,
            posted_gift_ids: [],
          });
        }));

      it.each([
        { amountCents: "12" },
        { fundId: "not-an-id" },
        { designationLines: [{ id: "1", amountCents: null }] },
      ])(
        "refuses to report an amount it cannot read, rather than show it as nothing: %o",
        (values) =>
          inTx(db, async () => {
            const { A, finance, giver } = await world();
            const gift = await kit.legacyGift(A, giver, 5000);
            await kit.correctLegacy(A, gift, values);

            for (const slice of SLICES) {
              expect(refusal(await askReport(db, finance, { slice }))).toBe(
                "55000 contribution_adjustment_invalid",
              );
            }
          }),
      );
    });

    describe("counting givers", () => {
      it("counts one giver once, however many funds and workers they gave to", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const other = await kit.donor(A, { name: "Ben Giver" });
          const worker1 = await worker(db, A, "standard");
          const worker2 = await worker(db, A, "standard");
          const water = await kit.fund(A, "Water");

          await kit.gift(A, giver, "2026-02-01", [
            { cents: 100 },
            { cents: 200, fund: water },
            { cents: 300, missionary: worker1 },
          ]);
          await kit.gift(A, giver, "2026-02-02", [
            { cents: 400, missionary: worker2 },
          ]);
          await kit.legacyGift(A, other, 500, { missionary: worker1 });
          await kit.legacyGift(A, null, 600);

          for (const slice of ["funds", "missionaries"] as const) {
            const { totals } = await readReport(db, finance, { slice });

            expect([totals.donor_count, totals.gift_count]).toEqual([2, 4]);
          }

          const { rows } = await readReport(db, finance, {
            slice: "missionaries",
          });

          expect(
            Object.fromEntries(
              rows.map((row) => [row.id, [row.donor_count, row.gift_count]]),
            ),
          ).toEqual({
            [worker1]: [2, 2],
            [worker2]: [1, 1],
            unassigned: [1, 2],
          });
        }));
    });

    describe("more than one currency", () => {
      it("keeps each currency of one fund and of one giver apart, the unsupported one as unknown", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          const fund = await kit.fund(A, "Shared fund");
          await kit.gift(A, giver, "2026-02-01", [{ cents: 1000, fund }]);
          await kit.legacyGift(A, giver, 250, { fund, currency: "cad" });

          await kit.correctLegacy(
            A,
            await kit.legacyGift(A, giver, 70, { fund }),
            { currency: "zzz" },
          );

          for (const slice of ["funds", "donors"] as const) {
            for (const purpose of ["view", "export"] as const) {
              const { rows, totals } = await readReport(db, finance, {
                slice,
                purpose,
              });

              expect(rows).toHaveLength(1);
              expect(
                rows[0]?.amounts.map((amount) => [
                  amount.currency,
                  amount.amount_cents,
                  amount.gift_count,
                  amount.donor_count,
                ]),
              ).toEqual([
                ["cad", 250, 1, 1],
                ["usd", 1000, 1, 1],
                [null, 70, 1, 1],
              ]);
              expect(rows[0]).toMatchObject({ gift_count: 3, donor_count: 1 });
              expect(totals.amounts).toEqual([
                { currency: "cad", amount_cents: 250 },
                { currency: "usd", amount_cents: 1000 },
                { currency: null, amount_cents: 70 },
              ]);
            }
          }
        }));
    });

    describe("the limit on gifts", () => {
      it("is complete at the limit, and one gift later says it is not and keeps the newest of both kinds", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          await kit.gift(A, giver, "2026-02-01", [{ cents: 1 }]);
          await kit.legacyGift(A, giver, 20, { date: "2026-02-02" });
          await kit.gift(A, giver, "2026-02-03", [{ cents: 300 }]);
          await kit.legacyGift(A, giver, 4000, { date: "2026-02-04" });

          const at = async (limit: number) => {
            const { completeness, totals } = await readReport(db, finance, {
              slice: "funds",
              limit,
            });

            return [
              completeness.within_limit,
              completeness.included_gift_count,
              totals.amounts[0]?.amount_cents,
            ];
          };

          await expect(at(5)).resolves.toEqual([true, 4, 4321]);
          await expect(at(4)).resolves.toEqual([true, 4, 4321]);
          await expect(at(3)).resolves.toEqual([false, 3, 4320]);
          await expect(at(2)).resolves.toEqual([false, 2, 4300]);
          await expect(at(1)).resolves.toEqual([false, 1, 4000]);
        }));

      it.each(["posted", "legacy"] as const)(
        "says so when %s gifts alone pass it",
        (kind) =>
          inTx(db, async () => {
            const { A, finance, giver } = await world();

            for (const date of ["2026-02-01", "2026-02-02", "2026-02-03"]) {
              await (kind === "posted"
                ? kit.gift(A, giver, date, [{ cents: 500 }])
                : kit.legacyGift(A, giver, 500, { date }));
            }

            const at = async (limit: number) =>
              (await readReport(db, finance, { slice: "funds", limit }))
                .completeness;

            await expect(at(3)).resolves.toMatchObject({
              within_limit: true,
              included_gift_count: 3,
            });
            await expect(at(2)).resolves.toMatchObject({
              within_limit: false,
              included_gift_count: 2,
            });
          }),
      );

      it("counts gifts that came to nothing, so they cannot push money out unseen", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();
          await kit.gift(A, giver, "2026-02-01", [{ cents: 900 }]);

          for (const day of ["2026-03-01", "2026-03-02"]) {
            await kit.refund(await kit.gift(A, giver, day, [{ cents: 5 }]), 5);
            await kit.legacyGift(A, giver, 5, { date: day, status: "failed" });
          }

          const { completeness, rows, totals } = await readReport(db, finance, {
            slice: "funds",
            limit: 4,
          });

          expect(completeness).toEqual({
            gift_limit: 4,
            included_gift_count: 4,
            within_limit: false,
            unresolved_reference_count: 0,
          });
          expect([rows, totals.amounts]).toEqual([[], []]);
        }));

      it("breaks a tie on one day the same way every time", () =>
        inTx(db, async () => {
          const { A, finance, giver } = await world();

          for (let n = 0; n < 6; n += 1) {
            await kit.gift(A, giver, "2026-02-01", [{ cents: 1 + n }]);
            await kit.legacyGift(A, giver, 100 * (1 + n), {
              date: "2026-02-01",
            });
          }

          const rows = await organizationRows(db, A);

          for (let limit = 1; limit < 12; limit += 1) {
            const request = { slice: "funds", limit } as const;

            await expect(readReport(db, finance, request)).resolves.toEqual(
              expectedReport(rows, request, { seesGivers: true }).document,
            );
          }
        }));

      it.each([0, -1, 200_001])("refuses a limit of %i", (limit) =>
        inTx(db, async () => {
          const { finance } = await world();

          expect(
            refusal(await askReport(db, finance, { slice: "funds", limit })),
          ).toBe("22023 p_gift_limit must be between 1 and 200000.");
        }),
      );
    });

    describe("a long list of donors", () => {
      it("lists the largest thousand on screen and says how many there are; the export has all of them", () =>
        inTx(db, async () => {
          const { A, finance } = await world();
          await role(db, null);
          await db.query(
            `WITH people AS (
               INSERT INTO public.parties (tenant_id, display_name)
               SELECT $1, 'Giver ' || n FROM generate_series(1, 1003) AS n RETURNING id, display_name
             ), givers AS (
               INSERT INTO public.donors (tenant_id, party_id, name)
               SELECT $1, id, display_name FROM people RETURNING id, name
             )
             INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, fund_id, intake_format)
             SELECT $1, id, 100 + split_part(name, ' ', 2)::int, 'usd', 'completed', '2026-02-01', $2, 'legacy_header'
               FROM givers`,
            [A.tenant, A.fund],
          );

          const view = await readReport(db, finance, { slice: "donors" });

          const file = await readReport(db, finance, {
            slice: "donors",
            purpose: "export",
          });

          expect([view.rows.length, view.totals.row_count]).toEqual([
            1000, 1003,
          ]);
          expect(view.rows[0]?.label).toBe("Giver 1003");
          expect(view.rows.at(-1)?.label).toBe("Giver 4");
          expect(file.rows).toHaveLength(1003);
          expect(view.totals.amounts).toEqual(file.totals.amounts);
        }));
    });
  },
);
