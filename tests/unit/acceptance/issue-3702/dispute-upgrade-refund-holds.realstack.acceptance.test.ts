import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  createStripeProviderFake,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
import { settle } from "../issue-1041/accounting-release-harness";
import {
  ADMIN_URL,
  asCaller,
  claim,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  makeDue,
  outcomeOf,
  replica,
  report,
  windowEndsIn,
} from "../issue-2681/wp8a-rest2a-harness";
import { runWorker } from "../issue-2681/wp8a-p2r2a-worker";
import {
  readInteger,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { filesFrom, undoing } from "./books-files";
import { disputeKit, STEPS_MIGRATION } from "./dispute-steps-harness";
import { sqlOf } from "./posted-gifts-harness";
import { reference } from "./settle-message-harness";

const JANUARY = Date.UTC(2026, 0, 1) / 1000;
const FEBRUARY = Date.UTC(2026, 1, 1) / 1000;

const FREE = [3000, 2000];
const HELD = [1667, 3333];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702 a staff refund that set lines aside when a dispute opened, across an upgrade",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = disputeKit(db);
    const since = filesFrom(STEPS_MIGRATION);

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

    async function migrate(files: readonly string[]) {
      await settle(db);

      for (const file of files) {
        await db.query(sqlOf(file));
        await db.query("reset search_path");
      }

      await settle(db);
    }

    async function committed<T>(act: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const result = await act();
        await db.query("COMMIT");

        return result;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function history(tenant: string) {
      const { rows } = await db.query(
        `select to_jsonb(s) as facts from private.gift_dispute_steps s
          where tenant_id=$1 order by gift_dispute_id,step`,
        [tenant],
      );

      return readRows(rows);
    }

    async function unknown(tenant: string) {
      const { rows } = await db.query(
        `select s.kind, s.shares_unknown as unknown from private.gift_dispute_steps s
          where s.tenant_id=$1 order by s.step`,
        [tenant],
      );

      return readRows(rows);
    }

    async function requested(f: Gift) {
      await db.query(
        "insert into private.staff_refund_activation(tenant_id) values($1) on conflict do nothing",
        [f.A.tenant],
      );
      const gift = await kit.postedGift(f);

      const { rows } = await db.query(
        "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number limit 1",
        [gift],
      );

      const answer = outcomeOf(
        await asCaller(
          db,
          f.finance,
          "select public.request_gift_refund($1,4000,$2,$3,'Donor asked for part of it back',true) r",
          [gift, JSON.stringify({ [readRowId(rows[0])]: 4000 }), randomUUID()],
        ),
      );

      return readText(answer.id);
    }

    async function sent(operation: string) {
      const answer = await claim(db, operation, 900);
      expect(answer.outcome).toBe("claimed");

      return readInteger(answer.attempt);
    }

    async function refused(operation: string) {
      await expect(
        report(db, operation, await sent(operation), {
          result: "refused",
          error_code: "charge_already_refunded",
        }),
      ).resolves.toMatchObject({ outcome: "refused" });
    }

    async function deadLettered(operation: string) {
      await replica(
        db,
        "update public.donation_saga_outbox set max_attempts=1 where id=$1",
        [operation],
      );
      await expect(
        report(db, operation, await sent(operation), {
          result: "not_performed",
          retry_delay_seconds: 30,
        }),
      ).resolves.toMatchObject({ outcome: "dead_letter" });
    }

    async function parked(operation: string) {
      await report(db, operation, await sent(operation), {
        result: "unknown",
        retry_delay_seconds: 30,
      });
      await makeDue(db, operation);
      await windowEndsIn(db, operation, -1);
      await expect(claim(db, operation, 900)).resolves.toMatchObject({
        outcome: "parked",
      });
    }

    const listed = (f: Gift, operation: string, status: string) => ({
      object: "refund",
      id: reference("re"),
      amount: 4000,
      currency: "usd",
      status,
      payment_intent: f.pi,
      metadata: { asym_operation: operation, asym_intake: f.id },
    });

    async function read(operation: string, refunds: unknown[]) {
      const provider = createStripeProviderFake();
      provider.script(refundPage(refunds));
      await runWorker(db, operation, provider);
    }

    async function abandoned(f: Gift, operation: string) {
      const found = (await kit.items(f.finance)).find(
        ({ id }) => id === operation,
      );

      expect(
        outcomeOf(
          await asCaller(
            db,
            f.finance,
            "select public.resolve_parked_provider_work('operation',$1,$2,'abandon','Reviewed refund listing',true) r",
            [operation, readInteger(found?.generation)],
          ),
        ).outcome,
      ).toBe("abandoned");
    }

    type Act = (f: Gift, operation: string) => Promise<void>;

    const none: Act[] = [];

    const refuse: Act = (_f, operation) => refused(operation);

    const stop: Act = (_f, operation) => deadLettered(operation);

    const park: Act = (_f, operation) => parked(operation);

    const readFailed: Act = (f, operation) =>
      read(operation, [listed(f, operation, "failed")]);

    const readAbsent: Act = (_f, operation) => read(operation, []);

    it.each([
      ["was refused before", [refuse], none, FREE],
      ["was refused after", none, [refuse], HELD],
      ["was dead-lettered before", [stop], none, FREE],
      ["was dead-lettered after", none, [stop], HELD],
      [
        "was dead-lettered before and given up before",
        [stop, abandoned],
        none,
        FREE,
      ],
      [
        "was dead-lettered before and given up after",
        [stop],
        [abandoned],
        FREE,
      ],
      ["was dead-lettered and given up after", none, [stop, abandoned], HELD],
      ["was found failed by a read before", [park, readFailed], none, FREE],
      ["was found failed by a read after", [park], [readFailed], HELD],
      [
        "was found absent and given up after",
        [park, readAbsent],
        [abandoned],
        HELD,
      ],
      ["is still parked", [park], none, HELD],
    ] as const)(
      "rebuilds the split of an opening when the refund %s",
      async (_when, before, after, lines) => {
        const f = await committed(() =>
          kit.gift({ post: true, lines: [6000, 4000] }),
        );

        const operation = await committed(() => requested(f));

        for (const act of before) {
          await committed(() => act(f, operation));
        }

        const id = reference("dp");

        const event = await committed(() =>
          kit.send(
            f,
            "charge.dispute.updated",
            { object: "dispute", id, amount: 5000, status: "needs_response" },
            { created: JANUARY },
          ),
        );

        await expect(committed(() => kit.run(event))).resolves.toMatchObject({
          outcome: "applied",
        });

        for (const act of after) {
          await committed(() => act(f, operation));
        }

        await inTx(db, async () => {
          await expect(kit.steps(f, id)).resolves.toMatchObject([
            { kind: "opened", gift: 5000, lines },
          ]);
          const live = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(live);
        });
      },
    );

    it.each(["open", "lost", "won"] as const)(
      "marks the split as unknown when a refused refund was found at the provider after the opening, and the dispute is %s",
      (state) =>
        inTx(db, async () => {
          await migrate(undoing(since));
          const f = await kit.gift({ post: true, lines: [6000, 4000] });
          const operation = await requested(f);
          await refused(operation);
          const dispute = { id: reference("dp"), amount: 5000 };
          await kit.dispute(f, dispute, JANUARY);
          await expect(
            kit.refund(f, listed(f, operation, "pending"), FEBRUARY),
          ).resolves.toMatchObject({ outcome: "applied" });

          if (state !== "open") {
            await kit.dispute(f, { ...dispute, status: state }, FEBRUARY + 1);
          }

          await migrate(since);
          await expect(unknown(f.A.tenant)).resolves.toEqual([
            { kind: "opened", unknown: true },
            ...(state === "open" ? [] : [{ kind: state, unknown: false }]),
          ]);
          const rebuilt = await kit.steps(f, dispute.id);
          expect(rebuilt[0]).toMatchObject({ gift: 5000, lines: null });

          if (state === "open") {
            await kit.tell(f, dispute.id, "lost", 5000, FEBRUARY + 1);
          }

          const [loss] = await kit.entries(f, dispute.id);
          const [, decided] = await kit.steps(f, dispute.id);
          expect(decided).toMatchObject({
            kind: state === "won" ? "won" : "lost",
            lines: Array.isArray(loss?.cents)
              ? loss.cents.map((cents) => -readInteger(cents))
              : null,
          });
          expect(loss === undefined).toBe(state === "won");
          const before = await history(f.A.tenant);
          await migrate(undoing(since));
          await migrate(since);
          await expect(history(f.A.tenant)).resolves.toEqual(before);
        }),
    );
  },
);
