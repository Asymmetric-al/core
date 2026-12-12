import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  LEAST,
  MOST,
  SEED,
  GIFT_RUNS,
  CONSTRUCTED_GIFTS,
  type World,
  type Owed,
  type GiftCase,
  type GiftSeen,
  largestFee,
  total,
  planGift,
  EDGES,
  rawGift,
  generatedGift,
  constructedGifts,
  refusalOf,
  show,
  only,
  within,
} from "./money-rules-cases";
import { moneyFixture, storedLines } from "./money-rules-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest2a-harness";

it("reads a bigint amount in cents and rejects a missing or null line amount", () => {
  const line = {
    line_number: 1,
    fund_id: "00000000-0000-4000-8000-000000000001",
    missionary_id: null,
    is_fee_cover: false,
    legal_entity_id: "00000000-0000-4000-8000-000000000002",
  };
  expect(storedLines([{ ...line, amount: "10300" }])).toEqual([
    { ...line, amount: 10300 },
  ]);
  for (const invalid of [line, { ...line, amount: null }])
    expect(() => storedLines([invalid])).toThrow();
});

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  `AL-2671 SQL gift intake on PostgreSQL (seed ${SEED}, ${GIFT_RUNS} generated and ${CONSTRUCTED_GIFTS} constructed gifts)`,
  () => {
    let gifts: Array<{ c: GiftCase; owed: Owed; seen: GiftSeen }> = [];
    let world: World;
    const { db, setup, close, call, footprint, linesOf, commitChecks } =
      moneyFixture();
    beforeAll(async () => {
      world = await setup();
    }, 60_000);
    afterAll(close);

    async function give(c: GiftCase): Promise<GiftSeen> {
      await db.query("SAVEPOINT money_gift");
      try {
        const before = await footprint();
        const a = await call(c);
        const r = a.ok
          ? (a.rows[0]!.r as {
              outcome?: string;
              donation_id?: string;
              amount?: number;
            })
          : null;
        const created =
          r?.outcome === "created" && typeof r.donation_id === "string";
        const donation = created
          ? ((
              await db.query(
                "SELECT amount::bigint AS amount, legal_entity_id FROM public.donations WHERE id = $1",
                [r.donation_id],
              )
            ).rows[0] as
              { amount: string; legal_entity_id: string } | undefined)
          : undefined;
        const lines = created
          ? await linesOf(
              "donation_intake_lines",
              "donation_id",
              r.donation_id!,
            )
          : [];
        const atCommit = created ? await commitChecks() : null;
        if (atCommit !== null)
          await db.query("ROLLBACK TO SAVEPOINT money_gift");
        const after = await footprint();
        return {
          accepted: created && atCommit === null,
          refusal: a.ok
            ? atCommit === null
              ? created
                ? null
                : `answered ${show(r)}`
              : `at commit: ${atCommit}`
            : refusalOf(a),
          charged: created ? Number(r.amount) : null,
          donation: donation
            ? {
                amount: Number(donation.amount),
                legal_entity_id: donation.legal_entity_id,
              }
            : null,
          lines,
          before,
          after,
        };
      } finally {
        await db.query("ROLLBACK TO money_gift; RELEASE SAVEPOINT money_gift");
      }
    }

    describe("gifts begun as the guest and as the signed-in giver, each rolled back", () => {
      beforeAll(async () => {
        const cases = [
          ...constructedGifts(world),
          ...fc
            .sample(rawGift, { seed: SEED, numRuns: GIFT_RUNS })
            .map((raw, i) =>
              generatedGift(world, raw, `generated gift ${i + 1}`),
            ),
        ];
        gifts = [];
        for (const c of cases)
          gifts.push({ c, owed: planGift(c), seen: await give(c) });
      }, 120_000);

      it("intake accepts exactly the gifts with positive lines for one legal entity, a permitted fee and an amount within the policy bounds (plan 221, 426)", () => {
        expect(gifts.length).toBe(GIFT_RUNS + CONSTRUCTED_GIFTS);
        for (const { c, owed, seen } of gifts)
          expect(
            seen.accepted,
            `${c.label}: the plan ${owed.accept ? "accepts" : `refuses (${owed.broken.join("; ")})`}, the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}: ${show(c)}`,
          ).toBe(owed.accept);
        const accepted = gifts.filter((g) => g.owed.accept);
        expect(
          accepted.length,
          "the campaign reaches accepted gifts",
        ).toBeGreaterThan(100);
        expect(
          gifts.length - accepted.length,
          "the campaign reaches refused gifts",
        ).toBeGreaterThan(100);
        for (const caller of ["guest", "signed_in"] as const)
          expect(
            accepted.filter((g) => g.c.caller === caller).length,
            `the campaign reaches accepted gifts from the ${caller} caller`,
          ).toBeGreaterThan(30);
      });

      it("the donor's lines and any fee line on the same legal entity's reserved fund sum exactly to the charge in cents (plan 221, 426, 1165 and donation-lifecycle 70–71)", () => {
        const accepted = gifts.filter((g) => g.seen.accepted);
        expect(
          accepted.filter((g) => g.c.fee > 0).length,
          "the campaign reaches accepted gifts with a fee cover",
        ).toBeGreaterThan(30);
        expect(
          accepted.filter((g) => g.c.fee === 0 && g.c.lines.length > 1).length,
          "the campaign reaches accepted split gifts with no fee cover",
        ).toBeGreaterThan(10);
        for (const { c, seen } of accepted) {
          const entity = world.entityId[c.lines[0]!.target.entity];
          const gift = total(c.lines.map((l) => l.amount));
          const why = `${c.label}: ${show({ case: c, stored: seen.lines })}`;
          expect(seen.charged, why).toBe(gift + c.fee);
          expect(seen.donation, why).toEqual({
            amount: gift + c.fee,
            legal_entity_id: entity,
          });
          expect(total(seen.lines.map((l) => l.amount)), why).toBe(
            gift + c.fee,
          );
          expect(
            seen.lines
              .filter((l) => !l.is_fee_cover)
              .map((l) => ({
                fund_id: l.fund_id,
                missionary_id: l.missionary_id,
                amount: l.amount,
              })),
            why,
          ).toEqual(
            c.lines.map((l) => ({
              fund_id: l.target.fund ?? null,
              missionary_id: l.target.missionary ?? null,
              amount: l.amount,
            })),
          );
          expect(
            seen.lines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
            why,
          ).toEqual(
            c.fee > 0
              ? [
                  {
                    fund_id: world.feeFund[c.lines[0]!.target.entity],
                    amount: c.fee,
                  },
                ]
              : [],
          );
          expect(
            new Set(seen.lines.map((l) => l.legal_entity_id)),
            why,
          ).toEqual(new Set([entity]));
          expect(seen.after.intakes - seen.before.intakes, why).toBe(1);
          expect(seen.after.lines - seen.before.lines, why).toBe(
            c.lines.length + (c.fee > 0 ? 1 : 0),
          );
        }
      });

      it("intake accepts fees from zero through five percent of the donor's lines plus 100 cents, including the card quote, and refuses a cent outside either bound (plan 221)", () => {
        const judged = gifts.filter((g) =>
          within(
            g.owed,
            "the fee cover is negative or above five percent of the donor's lines plus 100 cents",
          ),
        );
        for (const { c, owed, seen } of judged)
          expect(
            seen.accepted,
            `${c.label}: fee ${c.fee} on lines of ${total(c.lines.map((l) => l.amount))} (largest ${largestFee(total(c.lines.map((l) => l.amount)))}); the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}`,
          ).toBe(owed.accept);
        for (const caller of ["guest", "signed_in"] as const) {
          const mine = judged.filter((g) => g.c.caller === caller);
          expect(
            mine.filter((g) => g.c.feeKind === "largest" && g.owed.accept)
              .length,
            `${caller}: a fee exactly at the bound is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.feeKind === "above" && !g.owed.accept)
              .length,
            `${caller}: a fee one cent above the bound is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.feeKind === "quoted").length,
            `${caller}: the fee policy's quote is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.fee < 0 && !g.owed.accept).length,
            `${caller}: a negative fee cover is reached`,
          ).toBe(1);
        }
        for (const { c, owed } of gifts.filter((g) => g.c.feeKind === "quoted"))
          expect(
            owed.broken,
            `${c.label}: the card quote ${c.fee} is within five percent of the lines plus 100 cents`,
          ).not.toContain(
            "the fee cover is negative or above five percent of the donor's lines plus 100 cents",
          );
      });

      it("intake refuses a gift spanning two legal entities with the reason the donor server uses for its single-entity notice (plan 221, 750, 1173)", () => {
        const spanning = gifts.filter((g) =>
          g.owed.broken.includes("the lines name two legal entities"),
        );
        for (const caller of ["guest", "signed_in"] as const)
          expect(
            spanning.filter(
              (g) =>
                g.c.caller === caller &&
                only(g.owed, "the lines name two legal entities"),
            ).length,
            `${caller}: a gift whose only fault is its two legal entities is reached`,
          ).toBeGreaterThan(5);
        for (const { c, seen } of spanning)
          expect(seen.accepted, `${c.label}: ${show(c)}`).toBe(false);
        for (const { c, seen } of spanning.filter((g) =>
          only(g.owed, "the lines name two legal entities"),
        ))
          expect(seen.refusal, `${c.label}: ${show(c)}`).toBe(
            "22023 lines_span_entities",
          );
      });

      it("retains generated fee cover even when it takes a charge across a limit", () => {
        const [raw] = fc.sample(rawGift, { seed: SEED, numRuns: 1 });
        for (const [cents, arbitraryFee] of [
          [40, 10],
          [99_999_000, 1_000],
        ] as const) {
          const c = generatedGift(
            world,
            {
              ...raw!,
              anchor: "gift",
              cents,
              feeKind: "arbitrary",
              arbitraryFee,
              stray: null,
              zeroLine: false,
            },
            "charge crossing a limit",
          );
          expect(total(c.lines.map((l) => l.amount))).toBe(cents);
          expect(c.fee).toBe(arbitraryFee);
          expect(c.feeKind).toBe("arbitrary");
        }
      });

      it("applies the USD limits to the charge including optional fee cover", () => {
        expect([LEAST, MOST]).toEqual([50, 99_999_999]);
        const judged = gifts.filter((g) =>
          within(
            g.owed,
            "the amount charged is outside the fee policy's bounds",
          ),
        );
        for (const { c, owed, seen } of judged) {
          expect(
            seen.accepted,
            `${c.label}: charged ${total(c.lines.map((l) => l.amount)) + c.fee}; the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}`,
          ).toBe(owed.accept);
          if (!owed.accept)
            expect(seen.refusal, c.label).toBe("22023 amount_out_of_range");
        }
        for (const caller of ["guest", "signed_in"] as const)
          for (const edge of EDGES)
            expect(
              judged.filter(
                (g) =>
                  g.c.caller === caller &&
                  total(g.c.lines.map((l) => l.amount)) + g.c.fee === edge,
              ).length,
              `${caller}: an amount charged of ${edge} is reached`,
            ).toBeGreaterThan(0);
        for (const caller of ["guest", "signed_in"] as const) {
          for (const [designation, fee, expectedCharge] of [
            [39, 10, null],
            [40, 10, 50],
            [41, 10, 51],
            [99_998_998, 1_000, 99_999_998],
            [99_998_999, 1_000, 99_999_999],
            [99_999_000, 1_000, null],
          ] as const) {
            const why = `${caller}: ${designation} designated plus ${fee} cover`;
            const matches = judged.filter(
              ({ c }) =>
                c.caller === caller &&
                c.fee === fee &&
                total(c.lines.map((line) => line.amount)) === designation,
            );
            expect(matches.length, why).toBeGreaterThan(0);
            for (const { seen } of matches) {
              expect(seen.accepted, why).toBe(expectedCharge !== null);
              expect(seen.charged, why).toBe(expectedCharge);
              expect(seen.refusal, why).toBe(
                expectedCharge === null ? "22023 amount_out_of_range" : null,
              );
            }
          }
        }
      });

      it("each invalid gift receives a validation refusal and leaves intake, lines, contacts, keys, payment requests, audit, command log and donor records unchanged (plan 422, 426)", () => {
        const refused = gifts.filter((g) => !g.seen.accepted);
        expect(
          refused.length,
          "the campaign reaches refused gifts",
        ).toBeGreaterThan(100);
        for (const { c, seen } of refused) {
          expect(seen.refusal, show(c)).toMatch(
            /^22023 (lines_invalid|fee_cover_out_of_range|lines_span_entities|amount_out_of_range)$/,
          );
          expect(seen.after, `${c.label}: ${seen.refusal}`).toEqual(
            seen.before,
          );
        }
      });
    });
  },
);
