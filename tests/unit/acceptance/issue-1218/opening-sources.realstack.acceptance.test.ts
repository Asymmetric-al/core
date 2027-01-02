import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { source } from "../issue-1144/support-sources-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  giftIntake,
  guardUpdate,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import {
  comparisonCase,
  eventCase,
  recurringCase,
  stagedThenFailed,
} from "../issue-3702/held-payments-harness";
import { payOnline, postOnline } from "../issue-3702/native-books-harness";
import {
  FIRST_INSTANT,
  LAST_SECOND_BEFORE,
  givingOrg,
  link,
  look,
  oldPayment,
  oneWorld,
  openEuroAccount,
  posted,
  tellAt,
} from "./opening-harness";
import type { GivingOrg } from "./opening-harness";

const HALF_PAST_MIDNIGHT = "2026-03-01T05:30:00Z";
const LATER = "2026-03-09T12:00:00Z";
const nothing = { outcome: "reviewed", leftOut: [] };

const once = (code: string) => ({
  outcome: "blocked",
  causes: [{ code, facts: 1, earliestOn: "2026-02-28" }],
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-1218 what counts from each source", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const inWorld = oneWorld(db, async () => {
    const org = await givingOrg(db);
    await link(db, org, org.x, source("fund", org.side.fund));

    return org;
  });

  const told = async (
    side: Side,
    status: string,
    { outcome = {}, pi }: { outcome?: JsonObject; pi?: string } = {},
  ) => {
    const { id } = await storeEvent(db, side, {
      ...(pi && { pi }),
      created: Date.parse(LAST_SECOND_BEFORE) / 1000,
    });

    await role(db, null);
    await db.query(
      `UPDATE public.stripe_connect_events
          SET processing_status = $2, processing_outcome = $3::jsonb,
              lease_expires_at = CASE WHEN $2 = 'processing' THEN now() END,
              dead_letter_at = CASE WHEN $2 = 'dead_letter' THEN now() END
        WHERE id = $1`,
      [id, status, JSON.stringify(outcome)],
    );
  };

  const caseClosed = async ({ side, finance }: GivingOrg) => {
    const closed = await guardUpdate(
      db,
      side.tenant,
      `UPDATE public.payment_event_cases
          SET resolution = 'dismissed', resolution_reason = 'Not a gift', resolved_by = $2,
              resolved_assignment_id = $3, resolved_at = now(), resolution_details = '{}'
        WHERE tenant_id = $1`,
      [side.tenant, finance.user, finance.assignment],
    );

    if (!closed.ok) {
      throw new Error(closed.message);
    }
  };

  it.each(["processing", "failed", "dead_letter"])(
    "stops for a payment message that is %s",
    (status) =>
      inWorld(async (org) => {
        await told(org.side, status);

        await expect(look(db, org)).resolves.toEqual(once("payment_open"));
      }),
  );

  const noMoney: { what: string; seed: (org: GivingOrg) => Promise<void> }[] = [
    ...[null, "pending", "processing", "failed", "abandoned"].map((status) => ({
      what: `a payment whose status is ${status}`,
      seed: async ({ tenant }: GivingOrg) =>
        await oldPayment(db, tenant, status),
    })),
    {
      what: "a staged gift whose payment failed",
      async seed({ side }) {
        await stagedThenFailed(db, side);
        await db.query(
          "UPDATE public.staged_gifts SET created_at = $2 WHERE tenant_id = $1",
          [side.tenant, LAST_SECOND_BEFORE],
        );
      },
    },
    {
      what: "a failed payment in an open case",
      async seed({ side }) {
        await eventCase(
          db,
          side,
          "unmatched_payment",
          "payment_intent.payment_failed",
        );
        await tellAt(db, side, LAST_SECOND_BEFORE);
      },
    },
    {
      what: "a payment that the provider doesn't know",
      seed: async ({ side }) =>
        await comparisonCase(
          db,
          side,
          "effect_missing_at_provider",
          LAST_SECOND_BEFORE,
        ),
    },
    {
      what: "a monthly case without any money",
      seed: async ({ side }) =>
        await recurringCase(db, side, 0, {
          paidAt: LAST_SECOND_BEFORE,
          received: LATER,
        }),
    },
    {
      what: "a case from a message that staff closed",
      async seed(org) {
        await eventCase(db, org.side, "unmatched_payment");
        await tellAt(db, org.side, LAST_SECOND_BEFORE);
        await caseClosed(org);
      },
    },
    {
      what: "a case from the comparison that staff closed",
      async seed(org) {
        await comparisonCase(
          db,
          org.side,
          "unmatched_payment",
          LAST_SECOND_BEFORE,
        );
        await caseClosed(org);
      },
    },
    {
      what: "a monthly case that staff closed",
      async seed({ side }) {
        await recurringCase(db, side, 400, {
          paidAt: LAST_SECOND_BEFORE,
          received: LATER,
        });
        await db.query(
          "UPDATE public.recurring_invoice_cases SET resolved_at = now(), res_outcome = 'dismissed' WHERE tenant_id = $1",
          [side.tenant],
        );
      },
    },
    {
      what: "a payment message that was applied",
      seed: async ({ side }) =>
        await told(side, "processed", {
          outcome: { effect: "succeeded", outcome: "applied" },
        }),
    },
  ];

  it.each(noMoney)("counts nothing for $what", ({ seed }) =>
    inWorld(async (org) => {
      await seed(org);

      await expect(look(db, org)).resolves.toMatchObject(nothing);
    }),
  );

  const twoTraces: {
    what: string;
    code: string;
    seed: (org: GivingOrg) => Promise<void>;
  }[] = [
    {
      what: "a second message that was given to the case of the first",
      code: "payment_open",
      async seed({ side }) {
        await eventCase(db, side, "operation_contradiction");
        await tellAt(db, side, LAST_SECOND_BEFORE);

        const { rows } = await db.query(
          "SELECT id FROM public.payment_event_cases WHERE tenant_id = $1",
          [side.tenant],
        );

        await told(side, "dead_letter", {
          outcome: {
            outcome: "operation_contradiction",
            case_id: readText(readRow(rows[0]).id),
          },
        });
      },
    },
    {
      what: "a message that came again after its gift was staged",
      code: "gift_not_posted",
      async seed({ side }) {
        const { pi } = await payOnline(db, side, LAST_SECOND_BEFORE);
        await told(side, "received", { pi });
      },
    },
    {
      what: "a payment whose gift was posted without staging",
      code: "earlier_support",
      async seed(org) {
        const { donationId, amount } = await giftIntake(db, org.side);
        await db.query(
          "UPDATE public.donations SET status = 'completed', gift_date = '2026-02-28' WHERE id = $1",
          [donationId],
        );
        await posted(db, org, [{ fund: org.side.fund, amount }], {
          on: "2026-02-28",
          donation: donationId,
        });
      },
    },
  ];

  it.each(twoTraces)("counts once $what", ({ code, seed }) =>
    inWorld(async (org) => {
      await seed(org);

      await expect(look(db, org)).resolves.toEqual(once(code));
    }),
  );

  it.each([
    { what: "staged", code: "gift_not_posted", pay: payOnline },
    { what: "posted", code: "earlier_support", pay: postOnline },
  ])(
    "dates a $what gift in the time zone that the legal entity has now",
    ({ code, pay }) =>
      inWorld(async (org) => {
        await pay(db, org.side, HALF_PAST_MIDNIGHT);
        await expect(look(db, org)).resolves.toMatchObject(nothing);

        await setZone(db, org.entity, "America/Chicago");
        await expect(look(db, org)).resolves.toEqual(once(code));
      }),
  );

  it("dates a refund that Core misses by its gift, not by the day it was found", () =>
    inWorld(async (org) => {
      await comparisonCase(
        db,
        org.side,
        "refund_missing_in_core",
        FIRST_INSTANT,
      );
      await expect(look(db, org)).resolves.toMatchObject(nothing);

      await db.query(
        "UPDATE public.donations SET gift_date = '2026-02-28' WHERE tenant_id = $1",
        [org.tenant],
      );
      await expect(look(db, org)).resolves.toEqual(once("payment_open"));
    }));

  it("counts the money of one currency only", () =>
    inWorld(async (org) => {
      await openEuroAccount(db, org.x);
      await posted(db, org, [{ fund: org.side.fund, amount: 700 }]);
      await payOnline(db, org.side, LAST_SECOND_BEFORE);
      await oldPayment(db, org.tenant, "completed");

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "blocked",
        causes: [
          { code: "earlier_support", facts: 1 },
          { code: "gift_not_posted", facts: 2 },
        ],
      });
      await expect(look(db, org, { currency: "eur" })).resolves.toMatchObject(
        nothing,
      );
    }));

  it("keeps out a gift that came while its fund was stopped, even once the fund counts again", () =>
    inWorld(async (org) => {
      const { fund } = org.side;
      await link(db, org, null, source("fund", fund, 1));
      await posted(db, org, [{ fund, amount: 700 }]);
      await link(db, org, org.x, source("fund", fund, 2));

      await expect(look(db, org)).resolves.toMatchObject({
        outcome: "reviewed",
        leftOut: [
          {
            reason: "link_stopped",
            fundId: fund,
            facts: 1,
            amountMinor: "700",
          },
        ],
      });
    }));
});
