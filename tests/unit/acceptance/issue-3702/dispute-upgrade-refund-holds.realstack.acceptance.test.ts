import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  createStripeProviderFake,
  refundPage,
} from "../../../fixtures/stripe-provider-fake";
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
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { runWorker } from "../issue-2681/wp8a-p2r2a-worker";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { undoing } from "./books-files";
import { reference } from "./settle-message-harness";

import { FEBRUARY, JANUARY, upgradeKit } from "./dispute-upgrade-harness";

const FREE = [3000, 2000];
const HELD = [1667, 3333];
const HOUR = 3600;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702 a staff refund that set lines aside when a dispute opened, across an upgrade",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = upgradeKit(db);
    const { since, migrate, history, committed } = kit;

    beforeAll(() => db.connect());

    afterAll(() => endClean(db));

    type Gift = Awaited<ReturnType<typeof kit.gift>>;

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

    async function startedBefore(
      operation: string,
      requestedSeconds: number,
      stoppedSeconds = requestedSeconds,
    ) {
      await replica(
        db,
        `with task as (
           update public.mission_control_task_links set created_at=now()-make_interval(secs=>$3)
            where record_id=$1::text and relationship='provider_request_dead_letter')
         update public.donation_saga_outbox set created_at=now()-make_interval(secs=>$2) where id=$1::uuid`,
        [operation, requestedSeconds, stoppedSeconds],
      );
    }

    async function rebuiltOpening(f: Gift) {
      await db.query("select set_config('app.current_tenant_id',$1,false)", [
        f.A.tenant,
      ]);

      try {
        const { rows } = await db.query(
          `select (select jsonb_agg(coalesce((o.shares->>l.id::text)::int,0) order by l.line_number)
                     from public.posted_gift_lines l
                    where l.posted_gift_id=g.id and o.shares is not null) as lines
             from public.gift_disputes d
             join public.posted_gifts g on g.tenant_id=d.tenant_id and g.donation_id=d.donation_id
             join private.gift_dispute_steps s on s.gift_dispute_id=d.id and s.step=1
             join public.stripe_connect_events e on e.id=s.event_id
            cross join lateral (select private.gift_dispute_opening_shares(d,g.id,e) as shares) o
            where d.tenant_id=$1`,
          [f.A.tenant],
        );

        return readRow(rows[0]).lines;
      } finally {
        await db.query("select set_config('app.current_tenant_id','',false)");
      }
    }

    async function opened(f: Gift) {
      const id = reference("dp");

      const event = await kit.send(
        f,
        "charge.dispute.updated",
        { object: "dispute", id, amount: 5000, status: "needs_response" },
        { created: JANUARY },
      );

      await expect(kit.run(event)).resolves.toMatchObject({
        outcome: "applied",
      });

      return id;
    }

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

        await committed(() => startedBefore(operation, 2 * HOUR));

        const id = await committed(() => opened(f));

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

    it.each([
      ["refund request", "more", HOUR + 1, HELD],
      ["refund request", "less", HOUR - 1, null],
      ["dead letter", "more", HOUR + 1, FREE],
      ["dead letter", "less", HOUR - 1, null],
      ["older correction", "more", HOUR + 1, [2500, 2500]],
      ["older correction", "less", HOUR - 1, null],
    ] as const)(
      "takes the start of the transaction of the %s as proof of an earlier time only %s than an hour before the opening arrived",
      async (what, _side, seconds, lines) => {
        await inTx(db, async () => {
          const f = await kit.gift({ post: true, lines: [6000, 4000] });

          if (what === "older correction") {
            await db.query(
              `insert into public.posted_gift_entries
                 (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
                  amount_delta_cents,source_key,effective_at,created_at)
               select tenant_id,posted_gift_id,id,legal_entity_id,currency,'correction_delta',-2000,
                      gen_random_uuid()::text,now()-make_interval(secs=>$2),now()-make_interval(secs=>$2)
                 from public.posted_gift_lines where posted_gift_id=$1 and line_number=1`,
              [await kit.postedGift(f), seconds],
            );
            await opened(f);
          } else {
            const operation = await requested(f);

            if (what === "dead letter") {
              await deadLettered(operation);
            }

            await (what === "dead letter"
              ? startedBefore(operation, 2 * HOUR, seconds)
              : startedBefore(operation, seconds));
            await opened(f);

            if (what === "dead letter") {
              await abandoned(f, operation);
            }
          }

          await expect(rebuiltOpening(f)).resolves.toEqual(lines);
        });
      },
    );

    it("never takes the start of a transaction that stopped a refund after the opening as proof that the lines were free", async () => {
      const f = await committed(() =>
        kit.gift({ post: true, lines: [6000, 4000] }),
      );

      const other = new Client({ connectionString: ADMIN_URL });

      try {
        await other.connect();
        const operation = await committed(() => requested(f));
        await committed(() => startedBefore(operation, 2 * HOUR));
        await committed(() =>
          replica(
            db,
            "update public.donation_saga_outbox set max_attempts=1 where id=$1",
            [operation],
          ),
        );
        const attempt = await committed(() => sent(operation));
        await other.query("BEGIN");
        await other.query("select now()");
        const id = await committed(() => opened(f));
        await expect(
          report(other, operation, attempt, {
            result: "not_performed",
            retry_delay_seconds: 30,
          }),
        ).resolves.toMatchObject({ outcome: "dead_letter" });
        await other.query("COMMIT");

        await expect(kit.steps(f, id)).resolves.toMatchObject([
          { kind: "opened", lines: HELD },
        ]);
        await expect(rebuiltOpening(f)).resolves.toEqual(HELD);
        await committed(() => abandoned(f, operation));
        await expect(rebuiltOpening(f)).resolves.toBeNull();
      } finally {
        await other.end();
        await removeTenantsAndLogins(db, {
          tenants: [f.A.tenant],
          users: [],
        });
      }
    });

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
