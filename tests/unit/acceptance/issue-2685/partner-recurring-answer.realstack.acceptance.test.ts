import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRowId } from "../../../fixtures/pg-results";
import { MissionarySupportLine } from "../../../../packages/api/src/donate/recurring-contract";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  inTx,
  person,
  requiredFixture,
  role,
  seedTwoTenants,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import { member } from "./al813-skip-harness";
import { commitment } from "./monthly-commitment-fixture";

import type { Side } from "../issue-2681/wp8a-rest1-harness";

type Caller = Awaited<ReturnType<typeof member>>;

type Line = { donor_id: string | null; amount_cents: number };

const PREFERENCES = {
  shown: { defaultAnonymousToRecipient: false },
  hidden: { defaultAnonymousToRecipient: true },
  unset: {},
  malformed: { defaultAnonymousToRecipient: "false" },
};

const LEVELS = ["standard", "sensitive", "restricted", "high_risk"] as const;

type PartnerInput = {
  assignedTo: string | null;
  preferences?: object;
  level?: (typeof LEVELS)[number];
};

async function partner(db: pg.Client, side: Side, input: PartnerInput) {
  await role(db, null);
  const party = randomUUID();
  const donor = randomUUID();
  await db.query(
    `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
     VALUES ($1, $2, 'Monthly giver', 'Giver alias', $3, 'manual')`,
    [party, side.tenant, input.level ?? "standard"],
  );
  await db.query(
    `INSERT INTO public.donors (id, tenant_id, party_id, name, ministry_assignment_id, giving_preferences)
     VALUES ($1, $2, $3, 'Monthly giver', $4, $5::jsonb)`,
    [
      donor,
      side.tenant,
      party,
      input.assignedTo,
      JSON.stringify(input.preferences ?? PREFERENCES.shown),
    ],
  );

  return donor;
}

async function missionary(db: pg.Client, side: Side) {
  const who = await person(db, side, { link: true, worker: true });

  return {
    caller: await member(db, side.tenant, who.user, "missionary"),
    worker: requiredFixture(who.worker),
  };
}

async function rawAnswer(
  db: pg.Client,
  who: Caller,
  donors: string[] | null,
  limit = 100,
) {
  const read = await asCaller(
    db,
    who,
    "SELECT public.missionary_recurring_support($1,$2,$3) AS r",
    [who.tenant, donors, limit],
  );

  expect(read, read.message).toMatchObject({ ok: true });

  return read.rows[0]?.r;
}

async function lines(
  db: pg.Client,
  who: Caller,
  donors: string[] | null = null,
  limit = 100,
): Promise<Line[]> {
  return MissionarySupportLine.array()
    .parse(await rawAnswer(db, who, donors, limit))
    .map(({ donor_id, amount_cents }) => ({ donor_id, amount_cents }))
    .sort((a, b) => a.amount_cents - b.amount_cents);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("the partner recurring reader", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  it(
    "answers every line, and gives a donor id only for a gift made by name from a partner the shared rule names to this worker",
    () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const me = await missionary(db, A);
        const colleague = await worker(db, A, "standard");

        const expected: Line[] = [];
        const donors: string[] = [];
        let cents = 1000;

        for (const assignedTo of [me.worker, colleague, null]) {
          for (const [choice, preferences] of Object.entries(PREFERENCES)) {
            for (const level of LEVELS) {
              const donor = await partner(db, A, {
                assignedTo,
                preferences,
                level,
              });

              donors.push(donor);

              const nameable =
                assignedTo === me.worker &&
                choice === "shown" &&
                (level === "standard" || level === "sensitive");

              for (const anonymous of [false, true]) {
                cents += 1;
                await commitment(db, A, {
                  donor,
                  worker: me.worker,
                  amount: cents,
                  anonymous,
                });
                expected.push({
                  donor_id: nameable && !anonymous ? donor : null,
                  amount_cents: cents,
                });
              }
            }
          }
        }

        await commitment(db, A, { worker: me.worker, amount: 9999 });
        expected.push({ donor_id: null, amount_cents: 9999 });

        const named = expected.filter((line) => line.donor_id !== null);

        const byRule = await db.query(
          `SELECT d.id FROM public.donors AS d
            WHERE d.id = ANY ($1) AND private.donor_named_to_worker(d, $2)`,
          [donors, me.worker],
        );

        expect(named).toHaveLength(2);
        expect(new Set(byRule.rows.map(readRowId))).toEqual(
          new Set(named.map((line) => line.donor_id)),
        );

        await expect(lines(db, me.caller, null, 500)).resolves.toEqual(
          expected,
        );
        await expect(lines(db, me.caller, donors, 500)).resolves.toEqual(named);

        for (const donor of donors) {
          await expect(lines(db, me.caller, [donor])).resolves.toEqual(
            named.filter((line) => line.donor_id === donor),
          );
        }
      }),
    120_000,
  );

  it("gives a line without a donor id nothing that points to the giver, the commitment or the provider", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const me = await missionary(db, A);
      const colleague = await worker(db, A, "standard");
      const elsewhere = await partner(db, A, { assignedTo: colleague });

      const gift = await commitment(db, A, {
        donor: elsewhere,
        worker: me.worker,
        status: "past_due",
        invoice: "payment_failed",
        amount: 4300,
      });

      const answer = await rawAnswer(db, me.caller, null);
      const nextDate: unknown = expect.any(String);

      expect(answer).toEqual([
        {
          donor_id: null,
          amount_cents: 4300,
          currency: "usd",
          status: "past_due",
          next_date: nextDate,
          skipped_next: null,
          skipped_dates: [],
          pause: null,
          invoice_status: "payment_failed",
        },
      ]);

      for (const id of [elsewhere, colleague, ...Object.values(gift)]) {
        expect(JSON.stringify(answer)).not.toContain(requiredFixture(id));
      }

      await expect(rawAnswer(db, me.caller, [elsewhere])).resolves.toEqual(
        await rawAnswer(db, me.caller, [randomUUID()]),
      );
    }));

  it("finds a partner's named gift behind newer gifts the same partner made without a name", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const me = await missionary(db, A);
      const donor = await partner(db, A, { assignedTo: me.worker });

      for (const [daysAgo, amount, anonymous] of [
        [30, 3100, false],
        [2, 3200, true],
        [1, 3300, true],
      ] as const) {
        const gift = await commitment(db, A, {
          donor,
          worker: me.worker,
          amount,
          anonymous,
        });

        await db.query(
          "UPDATE public.recurring_groups SET created_at = now() - make_interval(days => $2) WHERE id = $1",
          [gift.group, daysAgo],
        );
      }

      await expect(lines(db, me.caller, [donor], 1)).resolves.toEqual([
        { donor_id: donor, amount_cents: 3100 },
      ]);
    }));

  it("follows the partner's assignment and choice from one read to the next", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const me = await missionary(db, A);
      const colleague = await missionary(db, A);
      const donor = await partner(db, A, { assignedTo: me.worker });

      await commitment(db, A, { donor, worker: me.worker, amount: 4100 });
      await commitment(db, A, {
        donor,
        worker: colleague.worker,
        amount: 4200,
      });

      const mine = (donor_id: string | null) => ({
        donor_id,
        amount_cents: 4100,
      });

      const theirs = (donor_id: string | null) => ({
        donor_id,
        amount_cents: 4200,
      });

      const read = async () => ({
        me: await lines(db, me.caller),
        meAsking: await lines(db, me.caller, [donor]),
        colleague: await lines(db, colleague.caller),
        colleagueAsking: await lines(db, colleague.caller, [donor]),
      });

      await expect(read()).resolves.toEqual({
        me: [mine(donor)],
        meAsking: [mine(donor)],
        colleague: [theirs(null)],
        colleagueAsking: [],
      });

      await db.query(
        "UPDATE public.donors SET ministry_assignment_id = $2 WHERE id = $1",
        [donor, colleague.worker],
      );
      await expect(read()).resolves.toEqual({
        me: [mine(null)],
        meAsking: [],
        colleague: [theirs(donor)],
        colleagueAsking: [theirs(donor)],
      });

      await db.query(
        "UPDATE public.donors SET giving_preferences = $2::jsonb WHERE id = $1",
        [donor, JSON.stringify(PREFERENCES.hidden)],
      );
      await expect(read()).resolves.toEqual({
        me: [mine(null)],
        meAsking: [],
        colleague: [theirs(null)],
        colleagueAsking: [],
      });
    }));

  it("keeps each organization's lines to its own worker", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const mine = await missionary(db, A);
      const theirs = await missionary(db, B);
      const here = await partner(db, A, { assignedTo: mine.worker });
      const there = await partner(db, B, { assignedTo: theirs.worker });

      await commitment(db, A, {
        donor: here,
        worker: mine.worker,
        amount: 4100,
      });
      await commitment(db, B, {
        donor: there,
        worker: theirs.worker,
        amount: 4200,
      });

      await expect(lines(db, mine.caller)).resolves.toEqual([
        { donor_id: here, amount_cents: 4100 },
      ]);
      await expect(lines(db, theirs.caller)).resolves.toEqual([
        { donor_id: there, amount_cents: 4200 },
      ]);
      await expect(lines(db, mine.caller, [there])).resolves.toEqual([]);
    }));
});
