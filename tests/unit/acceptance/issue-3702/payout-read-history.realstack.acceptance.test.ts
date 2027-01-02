import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  FAIL,
  accountId,
  answerOf,
  listed,
  nextOf,
  record,
  said,
  start,
  state,
} from "../issue-1080/settlement-kit";
import { dayIn } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { picker } from "./hard-close-harness";
import {
  bookedSteps,
  booksOpenedWith,
  fromTheStart,
  linkedChecking,
  paidOn,
  processorFor,
  releaseAll,
} from "./payouts-harness";
import { sqlOf } from "./posted-gifts-harness";
import { behindTheGuards } from "./restore-check-harness";

const OPENING = dayIn(-3, 1);
const HOUR = 60;
const MOVED = ["private.processor_payouts"];
const ANSWERS = ["good", "failed", "missing", "interrupted"] as const;

type Action = (typeof ANSWERS)[number] | "paid" | "after";

async function pair(db: Client) {
  const { org } = await booksOpenedWith(db, { transit: { water: 5700 } });
  const processor = processorFor(db, org);

  const mine = paidOn(dayIn(-4, 24), dayIn(-4, 26), 5000, {
    status: "in_transit",
  });

  const other = paidOn(dayIn(-4, 23), dayIn(-3, 5), 700, { status: "pending" });
  await processor.pays(other, [chargeOn(dayIn(-4, 18), 700, 0)]);
  await processor.pays(mine, [chargeOn(dayIn(-4, 19), 5000, 0)]);
  const account = await accountId(db, org.account);

  const { rows } = await db.query(
    "SELECT $1::date::timestamp AT TIME ZONE private.accounting_opening_zone($2,$3,$1) AS opening",
    [OPENING, org.tenant, org.entity],
  );

  const opening = readRow(rows[0]).opening;

  if (!(opening instanceof Date)) {
    throw new TypeError("Missing opening time");
  }

  const at = (minutes: number) =>
    new Date(opening.getTime() + minutes * 60_000);

  await behindTheGuards(
    db,
    MOVED,
    "UPDATE private.processor_payouts SET recorded_at=$2 WHERE tenant_id=$1",
    [org.tenant, at(-4320)],
  );
  await db.query(
    `UPDATE private.settlement_accounts SET payouts_complete_until=$2,
        open_payout_reads=(SELECT jsonb_object_agg(id,$2::timestamptz) FROM jsonb_object_keys(open_payout_reads) AS keys(id))
      WHERE tenant_id=$1`,
    [org.tenant, at(-4320)],
  );

  return { org, account, mine, other, at, processor };
}

type Pair = Awaited<ReturnType<typeof pair>>;

async function evidence(db: Client, { org, mine }: Pick<Pair, "org" | "mine">) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT d.arrived_before AS before, p.revision,
        (a.open_payout_reads->>p.payout_id)::timestamptz AS reading,
        p.open_read_until AS copied
       FROM private.settlement_accounts a JOIN private.processor_payouts p
         ON p.settlement_account_id=a.id
       CROSS JOIN LATERAL private.accounting_payout_days(
         p,'UTC',private.accounting_opening_zone($1,$2,$3),$3) d
      WHERE p.tenant_id=$1 AND p.payout_id=$4 ORDER BY p.revision DESC LIMIT 1`,
    [org.tenant, org.entity, OPENING, mine.id],
  );

  return readRow(rows[0]);
}

async function stopAfterOnePage(
  db: Client,
  { account, org, mine, other }: Pair,
  ticket: unknown,
  next: ReturnType<typeof nextOf>,
) {
  const saved = await record(
    db,
    account,
    ticket,
    listed(org.account, next, [mine], true),
  );

  expect(nextOf(saved).starting_after).toBe(mine.id);

  const stopped = await said(db, FAIL, [
    account,
    ticket,
    "read_failed",
    other.id,
  ]);

  expect(stopped.outcome).toBe("recorded");
}

async function read(
  db: Client,
  story: Pair,
  minute: number,
  action: Action,
  otherFails = false,
) {
  const { org, account, mine, other, at } = story;
  const listing = action === "interrupted";

  if (listing) {
    await fromTheStart(db, org);
  }

  const begun = await start(db, account);
  const { ticket } = begun;

  const balance = await record(
    db,
    account,
    ticket,
    listed(org.account, nextOf(begun), []),
  );

  const page = listing
    ? balance
    : await record(
        db,
        account,
        ticket,
        listed(org.account, nextOf(balance), []),
      );

  const next = nextOf(page);
  expect(next.stage).toBe(listing ? "payouts" : "payout_reads");
  await db.query(
    `UPDATE private.settlement_accounts
    SET last_read_at=$2,last_page_at=$3,pass_started_at=$4
    WHERE tenant_id=$1`,
    [
      org.tenant,
      at(minute - (listing ? 0 : 1)),
      at(minute - (listing ? 1 : 0)),
      at(minute - 2),
    ],
  );

  if (listing) {
    await stopAfterOnePage(db, story, ticket, next);

    return;
  }

  expect(next.payouts).toStrictEqual(
    action === "after" ? [other.id] : [mine.id, other.id].sort(),
  );

  const payout =
    action === "paid" || action === "after"
      ? { ...mine, status: "paid" }
      : mine;

  const answer = answerOf(org.account, next, {
    payouts: action === "missing" ? [other] : [payout, other],
    components: [],
    unread: [
      ...(action === "failed" ? [mine.id] : []),
      ...(otherFails ? [other.id] : []),
    ],
  });

  const saved = await record(db, account, ticket, answer);
  expect(saved.outcome).toBe("kept");
  expect(saved.unread).toBe(
    otherFails || action === "failed" ? "read_failed" : null,
  );
}

function orders() {
  const pick = picker(313);
  const unique = new Map<string, { action: Action; otherFails: boolean }[]>();

  while (unique.size < 100) {
    const payment = 1 + pick(4);

    const steps = Array.from(
      { length: Math.max(4, payment + 1) },
      (_, index) => {
        let action: Action = "paid";

        if (index < payment) {
          action = ANSWERS[pick(ANSWERS.length)] ?? "good";
        } else if (index > payment) {
          action = "after";
        }

        return {
          action,
          otherFails: action === "interrupted" || pick(2) === 1,
        };
      },
    );

    unique.set(JSON.stringify(steps), steps);
  }

  return unique.values();
}

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "AL-3702: each payout keeps its own observations",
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

    it.each(["good", "interrupted"] as const)(
      "books on the opening day when the other payout fails and this read is %s",
      (action) =>
        inTx(db, async () => {
          const story = await pair(db);
          await read(db, story, 1, action, true);
          await read(db, story, 61, "paid");
          await expect(evidence(db, story)).resolves.toMatchObject({
            before: false,
            copied: story.at(1),
            reading: null,
          });
          await linkedChecking(db, story.org);
          await releaseAll(db, story.org);
          await expect(bookedSteps(db, story.org)).resolves.toMatchObject([
            { payout: story.mine.id, date: OPENING, event: "payout_arrived" },
          ]);
        }),
    );

    it("keeps every hourly answer while another payout fails for two days", () =>
      inTx(db, async () => {
        const story = await pair(db);

        for (let hour = -24; hour < 24; hour++) {
          await read(db, story, hour * HOUR, "good", true);
          await expect(evidence(db, story)).resolves.toMatchObject({
            revision: 1,
            reading: story.at(hour * HOUR),
            before: hour < 0 ? null : false,
          });
        }

        await read(db, story, 24 * HOUR, "paid", true);
        await expect(evidence(db, story)).resolves.toMatchObject({
          before: false,
          copied: story.at(23 * HOUR),
          reading: null,
        });
      }));

    it("never loses a later answer to an older page, a failed or missing read, or a refused page", () =>
      inTx(db, async () => {
        const story = await pair(db);
        await read(db, story, 4, "good");
        await read(db, story, -1, "interrupted");
        await read(db, story, 64, "failed");
        await read(db, story, 124, "missing");
        const begun = await start(db, story.account);

        const wrong = await record(
          db,
          story.account,
          begun.ticket,
          listed(story.org.account, { ...nextOf(begun), stage: "payouts" }, [
            story.mine,
          ]),
        );

        expect(wrong.refused).toBe("22023");
        await expect(evidence(db, story)).resolves.toMatchObject({
          before: false,
          reading: story.at(4),
          copied: null,
        });
      }));

    it.each(["failed", "canceled"])(
      "forgets the active observation on %s without losing another payout",
      (status) =>
        inTx(db, async () => {
          const { org, processor, other, mine } = await pair(db);
          expect(
            Object.keys(
              readRow((await state(db, org.account)).open_payout_reads),
            ).sort(),
          ).toEqual([mine.id, other.id].sort());
          await processor.takesBack(other, dayIn(-3, 6), { status });
          expect(
            Object.keys(
              readRow((await state(db, org.account)).open_payout_reads),
            ),
          ).toEqual([mine.id]);
          await expect(
            evidence(db, { org, mine: other }),
          ).resolves.toMatchObject({ copied: null, reading: null });
        }),
    );

    it("refuses rollback while the only proof of a read is on the settlement account", () =>
      inTx(db, async () => {
        await pair(db);
        await role(db, null);
        await expect(
          attempt(db, sqlOf("rollback_20270357366922_al3702_late_payouts.sql")),
        ).resolves.toMatchObject({ ok: false, code: "23514" });
      }));

    it(
      "uses just this payout's successful reads in 100 distinct orders across midnight",
      () =>
        inTx(db, async () => {
          const story = await pair(db);
          await db.query("SAVEPOINT first_read");

          for (const order of orders()) {
            let known: boolean | null = null;

            for (const [index, { action, otherFails }] of order.entries()) {
              const minute = (index - 2) * HOUR;
              await read(db, story, minute, action, otherFails);

              if (
                (action === "good" || action === "interrupted") &&
                minute >= 0
              ) {
                known = false;
              }

              if (action === "paid" && minute < 0) {
                await behindTheGuards(
                  db,
                  MOVED,
                  "UPDATE private.processor_payouts SET recorded_at=$3 WHERE tenant_id=$1 AND payout_id=$2 AND status='paid'",
                  [story.org.tenant, story.mine.id, story.at(minute)],
                );
                known = true;
              }

              const { before } = await evidence(db, story);
              expect(before, JSON.stringify({ order, minute })).toBe(known);
            }

            await db.query("ROLLBACK TO SAVEPOINT first_read");
          }
        }),
      30_000,
    );
  },
);
