import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  UNNAMED,
  booked,
  booksWithAnOpening,
  dayIn,
  giftOn,
  refundBooks,
  refunded,
  releaseRefunds,
  standingOf,
  stateOf,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  RECEIVABLE,
  disputeTold,
  owedByTheProvider,
  paymentOf,
  stepsBooked,
} from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { released } from "./posted-gifts-harness";
import { faultsIn } from "./restore-check-harness";
import { reference } from "./settle-message-harness";

const GIVEN = dayIn(-3, 10);

const OPENED = dayIn(-2, 12);

const CALLED_OFF = dayIn(-2, 15);

const LOST = dayIn(-2, 20);

const CENTS = 4000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: a dispute that goes on after the provider called it off",
  () => {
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

    const line = (account: string, { fund }: Books, cents: number) => [
      account,
      fund,
      cents,
      account === "contribution_income"
        ? "without_donor_restrictions"
        : "not_applicable",
    ];

    const opening = (org: Books) => ({
      event: "dispute_opened",
      date: OPENED,
      lines: [
        line(RECEIVABLE, org, -CENTS),
        line("processor_clearing", org, CENTS),
      ],
    });

    const callOff = (org: Books) => ({
      event: "dispute_called_off",
      date: CALLED_OFF,
      lines: [
        line(RECEIVABLE, org, CENTS),
        line("processor_clearing", org, -CENTS),
      ],
    });

    const lossFromClearing = (org: Books) => ({
      event: "dispute_lost",
      date: LOST,
      lines: [
        line("contribution_income", org, -CENTS),
        line("processor_clearing", org, CENTS),
      ],
    });

    async function told(
      org: Books,
      gift: Gift,
      steps: [status: DisputeStatus, on: string][],
      releases = false,
    ) {
      let id: string | undefined;

      for (const [status, on] of steps) {
        id = await disputeTold(db, org, gift, { status, cents: CENTS, on, id });

        if (releases) {
          await releaseRefunds(db, org);
        }
      }
    }

    const THEN_LOST: [DisputeStatus, string][] = [
      ["needs_response", OPENED],
      ["prevented", CALLED_OFF],
      ["lost", LOST],
    ];

    const endOf = async (org: Books, { gift }: Gift) => ({
      steps: await stepsBooked(db, gift),
      owed: await owedByTheProvider(db, org),
      standing: await standingOf(db, org, gift),
      waiting: await stateOf(db, org),
      faults: await faultsIn(db, org),
    });

    const lost = (org: Books) => ({
      steps: [opening(org), callOff(org), lossFromClearing(org)],
      owed: [],
      standing: [["revenue", 6000]],
      waiting: [],
      faults: [],
    });

    it.each([
      ["in one release", false],
      ["step by step", true],
    ])(
      "takes a loss after it from the money at the provider, %s",
      (_, releases) =>
        inTx(db, async () => {
          const org = await refundBooks(db);
          const gift = await booked(db, org, GIVEN);
          await told(org, gift, THEN_LOST, releases);

          if (!releases) {
            await releaseRefunds(db, org);
          }

          await expect(endOf(org, gift)).resolves.toStrictEqual(lost(org));
        }),
    );

    it("keeps nobody from releasing a refund of another gift in the same month", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await giftOn(db, org, GIVEN);
        const other = await giftOn(db, org, GIVEN);
        await released(db, org, {}, month(-3));
        await told(org, gift, THEN_LOST);
        await refunded(db, org, other, 1000, dayIn(-2, 22));
        await releaseRefunds(db, org);
        await expect(standingOf(db, org, other.gift)).resolves.toStrictEqual([
          ["revenue", 9000],
        ]);
        await expect(endOf(org, gift)).resolves.toStrictEqual(lost(org));
      }));

    it("clears what the provider owes when it was opened again before it was lost", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await told(org, gift, [
          ["needs_response", OPENED],
          ["prevented", CALLED_OFF],
          ["needs_response", dayIn(-2, 17)],
          ["lost", LOST],
        ]);
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toStrictEqual([
          opening(org),
          callOff(org),
          { ...opening(org), date: dayIn(-2, 17) },
          {
            event: "dispute_lost",
            date: LOST,
            lines: [
              line("contribution_income", org, -CENTS),
              line(RECEIVABLE, org, CENTS),
            ],
          },
        ]);
        await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
        await expect(faultsIn(db, org)).resolves.toStrictEqual([]);
      }));

    it("stays won when the provider says after the win that it was lost", () =>
      inTx(db, async () => {
        const org = await refundBooks(db);
        const gift = await booked(db, org, GIVEN);
        await told(org, gift, [
          ["needs_response", OPENED],
          ["won", CALLED_OFF],
          ["lost", LOST],
        ]);
        await releaseRefunds(db, org);
        await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject([
          { event: "dispute_opened" },
          { event: "dispute_won" },
        ]);
        await expect(stateOf(db, org)).resolves.toStrictEqual([]);
        await expect(standingOf(db, org, gift.gift)).resolves.toStrictEqual([
          ["revenue", 10_000],
        ]);
      }));

    it.each<[string, [DisputeStatus, string][], string[]]>([
      ["lost", [["lost", LOST]], ["dispute_lost"]],
      [
        "opened again and lost",
        [
          ["needs_response", CALLED_OFF],
          ["lost", LOST],
        ],
        ["dispute_opened", "dispute_lost"],
      ],
    ])(
      "is booked when it was called off before the opening and %s after it",
      (_, after, events) =>
        inTx(db, async () => {
          const id = reference("dp");

          const { org, gift } = await booksWithAnOpening(
            db,
            async (owner, key) => {
              const prior = { stage: { pi: await paymentOf(db, key) } };
              await disputeTold(db, owner, prior, {
                id,
                cents: CENTS,
                status: "needs_response",
                on: dayIn(-4, 15),
              });
              await disputeTold(db, owner, prior, {
                id,
                cents: CENTS,
                status: "prevented",
                on: dayIn(-4, 20),
              });

              return UNNAMED(owner);
            },
          );

          const faults = await faultsIn(db, org);
          await expect(stateOf(db, org)).resolves.toStrictEqual([]);

          for (const [status, on] of after) {
            await disputeTold(db, org, gift, { id, cents: CENTS, status, on });
          }

          await releaseRefunds(db, org);
          await expect(stepsBooked(db, gift.gift)).resolves.toMatchObject(
            events.map((event) => ({ event })),
          );
          await expect(owedByTheProvider(db, org)).resolves.toStrictEqual([]);
          await expect(faultsIn(db, org)).resolves.toStrictEqual(faults);
        }),
    );
  },
);
