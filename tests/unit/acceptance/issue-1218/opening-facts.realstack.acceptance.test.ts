import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { openAccount } from "../issue-1140/occurrences-harness";
import { source } from "../issue-1144/support-sources-harness";
import { ZONE } from "../issue-1184/expense-claim-harness";
import { environment } from "../issue-1184/expense-program-harness";
import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  feeFund,
  role,
  secondEntityBinding,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  comparisonCase,
  eventCase,
  paidAfterAbandon,
  paidUnposted,
  paidWhileParked,
  processedWithoutGift,
  recurringCase,
  successHeldAsEvidence,
} from "../issue-3702/held-payments-harness";
import { payOnline, postOnline } from "../issue-3702/native-books-harness";
import {
  FIRST_DAY,
  FIRST_INSTANT,
  LAST_SECOND_BEFORE,
  faults,
  givingOrg,
  link,
  look,
  moveTo,
  oldPayment,
  oneWorld,
  posted,
  prepared,
  startAt,
  tellAt,
} from "./opening-harness";
import type { GivingOrg, PostedLine } from "./opening-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 what Core holds from before", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inWorld = oneWorld(db, async () => {
    const [early, late] = [await givingOrg(db), await givingOrg(db)];

    for (const org of [early, late]) {
      await link(db, org, org.x, source("fund", org.side.fund));
    }

    return { early, late };
  });

  const earlierMoney: {
    what: string;
    code: string;
    seed: (side: Side, at: string) => Promise<void>;
  }[] = [
    {
      what: "a gift that was posted for a Field Account",
      code: "earlier_support",
      seed: async (side, at) => await postOnline(db, side, at),
    },
    {
      what: "a gift that waits for review",
      code: "gift_not_posted",
      async seed(side, at) {
        await payOnline(db, side, at);
      },
    },
    {
      what: "a paid gift that was never staged",
      code: "gift_not_posted",
      async seed(side, at) {
        await paidUnposted(db, side);
        await db.query(
          "UPDATE public.donations SET gift_date = ($2::timestamptz AT TIME ZONE $3)::date WHERE tenant_id = $1",
          [side.tenant, at, ZONE],
        );
      },
    },
    {
      what: "a payment that came after staff abandoned the gift",
      code: "payment_open",
      async seed(side, at) {
        await paidAfterAbandon(db, side);
        await tellAt(db, side, at);
      },
    },
    {
      what: "a payment that came while its request was parked",
      code: "payment_open",
      async seed(side, at) {
        await paidWhileParked(db, side);
        await tellAt(db, side, at);
      },
    },
    {
      what: "a payment kept as evidence for a repair case",
      code: "payment_open",
      async seed(side, at) {
        await successHeldAsEvidence(db, side);
        await tellAt(db, side, at);
      },
    },
    {
      what: "a payment that matches no gift",
      code: "payment_open",
      async seed(side, at) {
        await eventCase(db, side, "unmatched_payment");
        await tellAt(db, side, at);
      },
    },
    {
      what: "a payment that contradicts its gift and has only a staff task",
      code: "payment_open",
      async seed(side, at) {
        await processedWithoutGift(db, side, null);
        await tellAt(db, side, at);
      },
    },
    {
      what: "a payment that only the comparison with the provider found",
      code: "payment_open",
      seed: async (side, at) =>
        await comparisonCase(db, side, "unmatched_payment", at),
    },
    {
      what: "a monthly payment in an open case",
      code: "payment_open",
      seed: async (side, at) =>
        await recurringCase(db, side, 400, {
          paidAt: at,
          received: "2026-03-09T12:00:00Z",
        }),
    },
    {
      what: "a payment message that nobody has processed yet",
      code: "payment_open",
      async seed(side, at) {
        await storeEvent(db, side, {});
        await tellAt(db, side, at);
      },
    },
  ];

  it.each(earlierMoney)(
    "stops for $what up to the first day, and not from then on",
    ({ code, seed }) =>
      inWorld(async ({ early, late }) => {
        await seed(early.side, LAST_SECOND_BEFORE);
        await seed(late.side, FIRST_INSTANT);

        await expect(look(db, early)).resolves.toEqual({
          outcome: "blocked",
          causes: [{ code, facts: 1, earliestOn: "2026-02-28" }],
        });

        await expect(look(db, late)).resolves.toMatchObject({
          outcome: "reviewed",
          leftOut: [],
        });
      }),
  );

  it("counts nothing of the first day or of another currency, legal entity or organization", () =>
    inWorld(async ({ early: org }) => {
      const { side, other } = org;

      await posted(db, org, [{ fund: side.fund, amount: 700 }], {
        on: "2026-03-01",
        at: FIRST_INSTANT,
      });

      await oldPayment(db, org.tenant, "completed", { currency: "eur" });
      const second = await secondEntityBinding(db, side);

      for (const place of [
        { ...side, ...second, entity: side.otherEntity },
        other,
      ]) {
        for (const { seed } of earlierMoney) {
          await seed(place, LAST_SECOND_BEFORE);
        }
      }

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "reviewed",
        leftOut: [],
      });
    }));

  it("leaves out what counted for no account, and says why and how much", () =>
    inWorld(async ({ early: org }) => {
      const water = await addFund(db, org.side, "Clean water");
      const fees = await feeFund(db, org.side);
      const worker = await addMissionary(db, org.side, "Dana Example");
      const own = await addFund(db, org.side, "Dana Example, Osh", worker);
      const team = await addFund(db, org.side, "Osh team");

      for (const fund of [own, team]) {
        await link(db, org, org.x, source("fund", fund));
        await link(db, org, null, source("fund", fund, 1));
      }

      await posted(db, org, [{ fund: water, amount: 12_345 }]);
      await posted(db, org, [{ fund: own, amount: 3300 }]);
      await posted(db, org, [{ fund: team, amount: 1200 }]);
      await posted(db, org, [
        { fund: water, amount: 50_000 },
        { fund: fees, amount: 1455, fee: true },
      ]);

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "reviewed",
        accounts: [{ id: org.x, positionMinor: "0" }],
        leftOut: [
          { reason: "fee_cover", fundId: fees, facts: 1, amountMinor: "1455" },
          {
            reason: "link_stopped",
            fundId: null,
            fundName: null,
            facts: 1,
            amountMinor: "3300",
          },
          {
            reason: "link_stopped",
            fundId: team,
            fundName: "Osh team",
            facts: 1,
            amountMinor: "1200",
          },
          {
            reason: "not_linked",
            fundId: water,
            fundName: "Clean water",
            facts: 2,
            amountMinor: "62345",
          },
        ],
      });
    }));

  it("tells nobody which worker a gift was for, and its digest confirms no guess", () =>
    inWorld(async ({ early: org }) => {
      const { side } = org;
      const dana = await addMissionary(db, side, "Dana Example");
      const elia = await addMissionary(db, side, "Elia Example");
      const danas = await addFund(db, side, "Dana Example, Osh", dana);
      const elias = await addFund(db, side, "Elia Example, Tirana", elia);

      for (const [kind, id] of [
        ["fund", danas],
        ["fund", elias],
        ["missionary", elia],
      ] as const) {
        await link(db, org, org.x, source(kind, id));
        await link(db, org, null, source(kind, id, 1));
      }

      await environment(db, "production");
      const id = randomUUID();

      const answerFor = async (
        given: Pick<PostedLine, "fund" | "missionary">,
        binding: string | null,
      ) => {
        await role(db, null);
        await db.query("SAVEPOINT one_gift");
        await posted(db, org, [{ ...given, id, amount: 3300 }], { binding });
        const answer = await look(db, org);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT one_gift");

        return answer;
      };

      for (const [reason, binding] of [
        ["link_stopped", null],
        ["test_payment", side.binding],
      ] as const) {
        const answer = await answerFor({ fund: danas }, binding);

        expect(answer, reason).toMatchObject({
          outcome: "reviewed",
          leftOut: [
            {
              reason,
              fundId: null,
              fundName: null,
              facts: 1,
              amountMinor: "3300",
            },
          ],
        });

        for (const given of [{ fund: elias }, { missionary: elia }]) {
          await expect(answerFor(given, binding), reason).resolves.toEqual(
            answer,
          );
        }
      }
    }));

  it("tells nobody which equal gift went to which stopped-link general fund, while still noticing a moved line", () =>
    inWorld(async ({ early: org }) => {
      const ben = await openAccount(db, org, "Ben", { first: false });
      const one = await addFund(db, org.side, "First general");
      const two = await addFund(db, org.side, "Second general");

      await link(db, org, org.x, source("fund", one));
      await link(db, org, ben, source("fund", two));
      await link(db, org, null, source("fund", one, 1));
      await link(db, org, null, source("fund", two, 1));

      const ids = [randomUUID(), randomUUID(), randomUUID()];

      const reviewWith = async (funds: readonly [string, string, string]) => {
        await role(db, null);
        await db.query("SAVEPOINT stopped_general");

        for (const [index, fund] of funds.entries()) {
          await posted(db, org, [{ id: ids[index], fund, amount: 500 }]);
        }

        const answer = await look(db, org);
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT stopped_general");

        return answer;
      };

      const baseline = await reviewWith([one, two, one]);
      expect(baseline).toMatchObject({ outcome: "reviewed" });

      await expect(reviewWith([two, one, one])).resolves.toEqual(baseline);
      await expect(reviewWith([one, one, two])).resolves.toEqual(baseline);

      const neverLinked = await addFund(db, org.side, "Never linked general");

      const movable = await posted(db, org, [
        { fund: neverLinked, amount: 500 },
      ]);

      const manifest = await prepared(db, org);
      await expect(faults(db, org, manifest)).resolves.toEqual([]);
      await moveTo(db, org, movable, one);
      await expect(faults(db, org, manifest)).resolves.toEqual([
        "manifest_differs",
      ]);
    }));

  it("leaves out money that was paid back before anyone posted it", () =>
    inWorld(async ({ early: org }) => {
      await oldPayment(db, org.tenant, "refunded", { amount: 6100 });

      for (const status of ["refunded", "voided"]) {
        const { donation } = await payOnline(db, org.side, LAST_SECOND_BEFORE);
        await db.query(
          "UPDATE public.staged_gifts SET status = $2 WHERE donation_id = $1",
          [donation, status],
        );
      }

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "reviewed",
        leftOut: [
          {
            reason: "returned_before_posting",
            fundId: null,
            fundName: null,
            facts: 3,
            amountMinor: "26700",
          },
        ],
      });
    }));

  it("counts test payments where everything is a test, and leaves them out in production", () =>
    inWorld(async ({ early: org }) => {
      const { side } = org;
      await posted(db, org, [{ fund: side.fund, amount: 4100 }], {
        binding: side.binding,
      });
      await payOnline(db, side, LAST_SECOND_BEFORE);
      await storeEvent(db, side, {});
      await tellAt(db, side, LAST_SECOND_BEFORE);

      for (const kind of ["disposable", "shared"]) {
        await environment(db, kind);
        await expect(look(db, org)).resolves.toMatchObject({
          outcome: "blocked",
          causes: [
            { code: "earlier_support", facts: 1 },
            { code: "gift_not_posted", facts: 1 },
            { code: "payment_open", facts: 1 },
          ],
        });
      }

      await environment(db, "production");
      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "reviewed",
        leftOut: [
          {
            reason: "test_payment",
            fundId: null,
            facts: 1,
            amountMinor: "10300",
          },
          {
            reason: "test_payment",
            fundId: side.fund,
            fundName: "R1a fund",
            facts: 1,
            amountMinor: "4100",
          },
        ],
      });
    }));

  const earlierSupport: {
    what: string;
    seed: (org: GivingOrg) => Promise<void>;
  }[] = [
    {
      what: "a gift for a worker whom nobody linked",
      async seed(org) {
        const missionary = await addMissionary(db, org.side, "Dana Example");
        await posted(db, org, [{ missionary, amount: 700 }]);
      },
    },
    {
      what: "a gift for a worker's own fund that nobody linked",
      async seed(org) {
        const worker = await addMissionary(db, org.side, "Dana Example");
        const fund = await addFund(db, org.side, "Dana Example, Osh", worker);
        await posted(db, org, [{ fund, amount: 700 }]);
      },
    },
    {
      what: "a gift that staff moved to a Field Account later",
      async seed(org) {
        const fund = await addFund(db, org.side, "Clean water");
        const gift = await posted(db, org, [{ fund, amount: 700 }]);
        await moveTo(db, org, gift, org.side.fund);
      },
    },
    {
      what: "a gift that staff moved away from a Field Account later",
      async seed(org) {
        const water = await addFund(db, org.side, "Clean water");
        const { fund } = org.side;
        const gift = await posted(db, org, [{ fund, amount: 700 }]);
        await moveTo(db, org, gift, water);
      },
    },
    {
      what: "a gift that was posted before its fund stopped counting",
      async seed(org) {
        const { fund } = org.side;
        await posted(db, org, [{ fund, amount: 700 }]);
        await link(db, org, null, source("fund", fund, 1));
      },
    },
  ];

  it.each(earlierSupport)("counts $what as earlier support", ({ seed }) =>
    inWorld(async ({ early: org }) => {
      await seed(org);

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "blocked",
        causes: [{ code: "earlier_support", facts: 1 }],
      });
    }),
  );

  it("calls the same gifts earlier as the posting of gifts does", () =>
    inWorld(async ({ early: org }) => {
      const days = [
        { at: LAST_SECOND_BEFORE, on: "2026-02-28", settled: "needs_opening" },
        { at: LAST_SECOND_BEFORE, on: "2026-03-01", settled: "needs_opening" },
        { at: FIRST_INSTANT, on: "2026-02-28", settled: "needs_opening" },
        { at: FIRST_INSTANT, on: "2026-03-01", settled: null },
      ];

      const gifts: string[] = [];

      for (const day of days) {
        const line = { fund: org.side.fund, amount: 700 };
        gifts.push((await posted(db, org, [line], day)).gift);
      }

      await startAt(db, FIRST_INSTANT, ZONE);

      const { rows } = await db.query(
        `SELECT private.settle_field_account_gift($1, g.id) AS settled,
                (SELECT count(*)::int
                   FROM private.field_account_earlier_facts($1, $2, 'usd', $4, $5) AS f
                   JOIN public.posted_gift_lines AS l ON l.id = f.fact_id
                  WHERE l.posted_gift_id = g.id AND f.family = 'gift_lines') AS earlier
           FROM unnest($3::uuid[]) WITH ORDINALITY AS g(id, place) ORDER BY g.place`,
        [org.tenant, org.entity, gifts, FIRST_DAY, ZONE],
      );

      expect(readRows(rows)).toEqual(
        days.map(({ settled }) => ({ settled, earlier: settled ? 1 : 0 })),
      );
    }));
});
