import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { BOOKS_TIME_ZONE, OPENING } from "./native-books-answers";
import {
  APPLIED,
  CHANGED,
  EARLY,
  FIRST_MOMENT,
  GIVEN,
  HELD,
  INCOMPLETE,
  LAST_MOMENT_BEFORE,
  LATER,
  UNFINISHED,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  BANK,
  carried,
  findingsOf,
  packageAt,
  rowsIn,
  saved,
  secondsAt,
  simple,
} from "./openings-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: an opening goes by the day the provider's money moved",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { giving, ready, opening, withoutGift, abandoned } = disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function withGift(isPosted: boolean) {
      const org = await ready();

      const preparation = await saved(db, org, simple(org.fund), {
        attested: true,
      });

      const stage = isPosted
        ? (await giving.posted(org, GIVEN)).stage
        : await giving.given(org, GIVEN);

      const giftsBefore = async () =>
        rowsIn((await packageAt(db, org, preparation)).gifts_before).map(
          ({ amount }) => amount,
        );

      return { org, stage, giftsBefore };
    }

    const either = [
      ["posted", true],
      ["not posted yet", false],
    ] as const;

    describe("a refund that waited as pending", () => {
      const waiting = {
        status: "pending",
        cents: 3000,
        created: LAST_MOMENT_BEFORE,
        at: LAST_MOMENT_BEFORE,
      };

      it.each([
        [
          "the provider paid it since the opening, from later income",
          false,
          [10_000],
          CHANGED,
        ],
        ["the provider took the money at once", true, [7000], APPLIED],
      ] as const)(
        "stops the opening while it waits, and then counts from the day its money left: %s",
        async (_name, taken, left, answer) => {
          await inTx(db, async () => {
            const { org, stage, giftsBefore } = await withGift(true);

            const { id } = await giving.refund(org, stage, {
              ...waiting,
              taken,
            });

            await db.query("SAVEPOINT waiting");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT waiting");
            await giving.refund(org, stage, {
              ...waiting,
              id,
              taken,
              status: "succeeded",
              at: FIRST_MOMENT,
            });
            await expect(giftsBefore()).resolves.toEqual(left);
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("counts from that day also when Giving worked off the later message first", async () => {
        await inTx(db, async () => {
          const { org, stage, giftsBefore } = await withGift(true);

          const { id } = await giving.refund(org, stage, {
            ...waiting,
            status: "succeeded",
            at: FIRST_MOMENT,
          });

          await expect(giftsBefore()).resolves.toEqual([7000]);
          await giving.refund(org, stage, { ...waiting, id });
          await expect(giftsBefore()).resolves.toEqual([10_000]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      });

      it("stops the opening while the message about it waits too", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          await giving.refund(org, stage, { ...waiting, worked: false });
          await expect(opening(org)).resolves.toEqual(UNFINISHED);
        });
      });

      describe.each(either)("of a gift that is %s", (_gift, isPosted) => {
        it.each([
          ["never left", false, APPLIED],
          ["had left before the opening", true, CHANGED],
        ] as const)(
          "when it fails since the opening, counts money that %s",
          async (_name, taken, answer) => {
            await inTx(db, async () => {
              const { org, stage } = await withGift(isPosted);

              const { id } = await giving.refund(org, stage, {
                ...waiting,
                taken,
              });

              await giving.refund(org, stage, {
                ...waiting,
                id,
                status: "failed",
                at: FIRST_MOMENT,
              });
              await expect(opening(org)).resolves.toMatchObject(answer);
            });
          },
        );
      });

      it("finds the messages about it through their own index", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          const { id } = await giving.refund(org, stage, waiting);
          await giving.refund(org, stage, {
            ...waiting,
            id,
            status: "succeeded",
            at: FIRST_MOMENT,
          });
          await role(db, null);
          await db.query(
            `INSERT INTO public.stripe_connect_events
               (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
                payload_sha256, raw_payload, processing_status, processing_outcome)
             SELECT $1::uuid, 'evt_' || md5($1::text || n), 'refund.updated', false, $2, now(), repeat('a', 64),
                    jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', 're_other' || n))),
                    'processed', '{}'
               FROM generate_series(1, 2000) AS n`,
            [org.tenant, org.account],
          );
          await db.query("ANALYZE public.stripe_connect_events");
          await db.query("DISCARD PLANS");

          const entries = async () => {
            const { rows } = await db.query(
              `SELECT pg_stat_get_xact_tuples_returned(
                        'public.stripe_connect_events_reversal_messages_idx'::regclass)::int AS read,
                      pg_stat_get_xact_tuples_returned('public.stripe_connect_events'::regclass)::int AS scanned`,
            );

            const { read, scanned } = readRow(rows[0]);

            return [readInteger(read), readInteger(scanned)];
          };

          const [read = 0, scanned = 0] = await entries();

          const { rows } = await db.query(
            "SELECT private.gift_refund_made_at(r) AS day FROM private.gift_refunds AS r WHERE r.refund_id = $1",
            [id],
          );

          expect(rows).toEqual([{ day: new Date(FIRST_MOMENT) }]);
          const [readNow = 0, scannedNow = 0] = await entries();
          expect(readNow - read).toBeGreaterThan(0);
          expect(readNow - read).toBeLessThan(100);
          expect(scannedNow - scanned).toBe(0);
        });
      });
    });

    it("asks for a day only when nothing cheaper has answered", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(true);
        const refund = { status: "succeeded", cents: 3000, at: EARLY };
        await giving.refund(org, stage, refund);
        await giving.chargeRefunded(org, stage, 4000, EARLY);
        const { id } = await giving.dispute(org, stage, disputed(1000));
        await giving.dispute(org, stage, { ...disputed(1000, "won"), id });
        const unposted = await giving.given(org, GIVEN);
        await giving.refund(org, unposted, refund);
        await role(db, null);
        await db.query("SET LOCAL track_functions = 'all'");
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const calls = async () => {
          const { rows } = await db.query(
            `SELECT COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_refund_made_at'), 0)::int AS refunds,
                    COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_dispute_days'), 0)::int AS disputes,
                    COALESCE(sum(calls) FILTER (WHERE funcname = 'gift_refund_answers'), 0)::int AS answers
               FROM pg_stat_xact_user_functions`,
          );

          const { refunds, disputes, answers } = readRow(rows[0]);

          return [refunds, disputes, answers].map(readInteger);
        };

        const asking = async (question: string) => {
          const before = await calls();
          await db.query(question, [org.tenant, org.entity]);

          return (await calls()).map(
            (count, place) => count - (before[place] ?? 0),
          );
        };

        const since =
          "SELECT private.accounting_gift_changes_since($1, $2, '2999-01-01')";

        await expect(asking(since)).resolves.toEqual([1, 0, 1]);

        const unfinished = (from: string) =>
          `SELECT * FROM private.accounting_gift_changes_unfinished($1, $2, ${from}, NULL)`;

        await expect(asking(unfinished("'2999-01-01'"))).resolves.toEqual([
          0, 0, 0,
        ]);
        await expect(asking(unfinished("NULL"))).resolves.toEqual([0, 0, 1]);
      });
    });

    it("doesn't forget the money of a refund that came back since the opening when the gift is posted after that", async () => {
      await inTx(db, async () => {
        const { org, stage } = await withGift(false);
        const refund = { status: "succeeded", cents: 3000 };

        const { id } = await giving.refund(org, stage, {
          ...refund,
          at: LAST_MOMENT_BEFORE,
        });

        const { event } = await giving.refund(org, stage, {
          ...refund,
          id,
          status: "failed",
          at: FIRST_MOMENT,
        });

        await db.query("SAVEPOINT returned");
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
        await db.query("ROLLBACK TO SAVEPOINT returned");
        await giving.rows(
          `UPDATE public.mission_control_tasks AS t SET status = 'completed', completed_at = now()
             FROM public.stripe_connect_events AS e
            WHERE e.id = $1 AND t.id = (e.processing_outcome ->> 'task_id')::uuid`,
          [event],
        );
        await giving.approve(stage);
        await expect(opening(org)).resolves.toMatchObject(CHANGED);
      });
    });

    describe("a dispute", () => {
      it.each([
        ["since the opening", FIRST_MOMENT, INCOMPLETE],
        ["before it", LAST_MOMENT_BEFORE, APPLIED],
      ] as const)(
        "that the provider called off %s gave its money back on that day",
        async (_name, at, answer) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);
            const { id } = await giving.dispute(org, stage, disputed(1000));
            await giving.dispute(org, stage, {
              ...disputed(1000, "prevented"),
              id,
              at,
            });
            await expect(opening(org)).resolves.toMatchObject(answer);
          });
        },
      );

      it("that the provider prevented before it became one held no money", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);
          await giving.dispute(org, stage, {
            ...disputed(1000, "prevented"),
            at: FIRST_MOMENT,
          });
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });

      it.each(["lost", "won"])(
        "was %s on the day the provider first said so, whichever message Giving worked off first",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage, giftsBefore } = await withGift(true);
            const { id } = await giving.dispute(org, stage, disputed(1000));
            const ended = { ...disputed(1000, status), id, created: EARLY };

            const applied = await giving.dispute(org, stage, {
              ...ended,
              at: LATER,
            });

            const earlier = await giving.dispute(org, stage, {
              ...ended,
              at: LAST_MOMENT_BEFORE,
            });

            await role(db, null);

            const history = await db.query(
              `select s.kind,s.event_id,extract(epoch from s.happened_at)::int as at
                 from private.effective_gift_dispute_steps s
                where s.tenant_id=$1 and s.step=2`,
              [org.tenant],
            );

            expect(history.rows).toEqual([
              {
                kind: status,
                event_id: earlier.event,
                at: secondsAt(LAST_MOMENT_BEFORE),
              },
            ]);
            expect(applied.event).not.toBe(earlier.event);

            const held = await db.query(
              `SELECT EXISTS (
                        SELECT 1 FROM private.gift_dispute_open_at(d, $3, $4, e.updated_at)
                      ) AS before_reduction,
                      EXISTS (
                        SELECT 1 FROM private.gift_dispute_open_at(
                          d, $3, $4, e.updated_at + interval '1 microsecond')
                      ) AS after_reduction
                 FROM public.gift_disputes d
                 JOIN public.stripe_connect_events e ON e.tenant_id = d.tenant_id
                WHERE d.tenant_id = $1 AND e.id = $2`,
              [org.tenant, earlier.event, OPENING, BOOKS_TIME_ZONE],
            );

            expect(held.rows).toEqual([
              { before_reduction: true, after_reduction: false },
            ]);
            await expect(giftsBefore()).resolves.toEqual([
              status === "lost" ? 9000 : 10_000,
            ]);
            await expect(opening(org)).resolves.toMatchObject(
              status === "lost" ? CHANGED : APPLIED,
            );
          });
        },
      );

      it("was lost on that day for a gift that isn't posted too", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(false);
          const { id } = await giving.dispute(org, stage, disputed(1000));
          const lost = { ...disputed(1000, "lost"), id, created: EARLY };
          await giving.dispute(org, stage, { ...lost, at: LATER });
          await giving.dispute(org, stage, { ...lost, at: LAST_MOMENT_BEFORE });
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const { rows } = await db.query(
            "SELECT amount::int FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[$4]::uuid[])",
            [org.tenant, org.entity, OPENING, stage.donation],
          );

          expect(rows).toEqual([{ amount: 9000 }]);
        });
      });

      it.each(["warning_needs_response", "warning_under_review"])(
        "that is only an inquiry stops nothing while its message waits: %s",
        async (status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            for (const at of [EARLY, LATER]) {
              await giving.dispute(org, stage, {
                ...disputed(1000, status),
                at,
                worked: false,
              });
            }

            await withoutGift(org, disputed(1000, status));
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );
    });

    describe("a dispute of a payment that Core has no gift for", () => {
      it.each(["lost", "won", "prevented"])(
        "stops the opening, once Giving gave up, only while the provider holds the money: %s",
        async (status) => {
          await inTx(db, async () => {
            const { org } = await withGift(true);
            const { id } = await abandoned(org, disputed(1000));
            await db.query("SAVEPOINT held");
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await db.query("ROLLBACK TO SAVEPOINT held");
            const ended = { ...disputed(1000, status), id };
            await db.query("SAVEPOINT unended");
            await abandoned(org, { ...ended, at: FIRST_MOMENT });
            await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
            await db.query("ROLLBACK TO SAVEPOINT unended");
            await abandoned(org, { ...ended, at: LAST_MOMENT_BEFORE });
            await expect(findingsOf(db, org, [])).resolves.toEqual([
              { reason: "lines_missing" },
            ]);
            await saved(db, org, simple(org.fund), { attested: true });
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it("isn't ended by the end of another one", async () => {
        await inTx(db, async () => {
          const { org } = await withGift(true);
          await abandoned(org, disputed(1000));
          await abandoned(org, {
            ...disputed(1000, "won"),
            at: LAST_MOMENT_BEFORE,
          });
          await expect(opening(org)).resolves.toMatchObject(INCOMPLETE);
        });
      });
    });

    describe("what the comparison with the provider found", () => {
      type Item = {
        kind: "refund" | "dispute";
        status: string;
        created: string;
        id?: string;
        cents?: number;
      };

      async function compared(
        org: Books,
        pi: string,
        { kind, status, created, id, cents = 1000 }: Item,
      ) {
        await role(db, null);

        const { rows } = await db.query(
          "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
          [org.tenant, org.account],
        );

        const item: JsonObject = {
          id:
            id ??
            `${kind === "refund" ? "re" : "dp"}_${randomUUID().replaceAll("-", "")}`,
          object: kind,
          status,
          amount: cents,
          currency: "usd",
          payment_intent: pi,
          created: secondsAt(created),
          ...(kind === "dispute" && { livemode: false }),
        };

        const answer = await giving.machine(
          "select public.compare_provider_reversals($1,$2::jsonb) r",
          [
            readRowId(rows[0]),
            JSON.stringify({
              kind,
              items: [item],
              complete: true,
              next_cursor: null,
              listed_at: Date.now() / 1000,
              created_gte: secondsAt(GIVEN),
              starting_after: null,
            }),
          ],
        );

        await role(db, null);

        return readRows(z.array(z.unknown()).parse(answer.opened)).map(
          (found) => ({
            kind: readText(found.kind),
            id: readText(found.case_id),
          }),
        );
      }

      const settle = async (org: Books, found: string) => {
        outcomeOf(
          await asCaller(
            db,
            org.admin,
            "select public.resolve_parked_provider_work('event_case',$1,0,'abandon','Reviewed at the provider',true) r",
            [found],
          ),
        );
        await role(db, null);
      };

      it.each([
        ["refund", "succeeded", LAST_MOMENT_BEFORE],
        ["refund", "succeeded", FIRST_MOMENT],
        ["dispute", "needs_response", LAST_MOMENT_BEFORE],
        ["dispute", "needs_response", FIRST_MOMENT],
        ["dispute", "won", LAST_MOMENT_BEFORE],
      ] as const)(
        "stops the opening until somebody settles it, as nobody can say when the money moved: a %s that is %s, made at %s",
        async (kind, status, created) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            const [found] = await compared(org, stage.pi, {
              kind,
              status,
              created,
            });

            expect(found?.kind).toBe(`${kind}_missing_in_core`);
            await db.query("SAVEPOINT found");
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
            await db.query("ROLLBACK TO SAVEPOINT found");
            await expect(
              findingsOf(db, org, [
                carried(BANK, org.fund, 100),
                carried(HELD, org.fund, -100, {
                  gift_reference: stage.donation,
                }),
              ]),
            ).resolves.toEqual([{ reason: "gift_change_unfinished", line: 2 }]);
            await saved(db, org, simple(org.fund), { attested: true });
            await settle(org, readText(found?.id));
            await expect(opening(org)).resolves.toMatchObject(APPLIED);
          });
        },
      );

      it.each([
        ["refund", "succeeded", "failed"],
        ["dispute", "won", "lost"],
      ] as const)(
        "stops it too when a %s that Core has as %s is %s at the provider",
        async (kind, recorded, status) => {
          await inTx(db, async () => {
            const { org, stage } = await withGift(true);

            const { id } = await giving[kind](org, stage, {
              status: recorded,
              cents: 1000,
              at: LAST_MOMENT_BEFORE,
            });

            const found = await compared(org, stage.pi, {
              kind,
              status,
              id,
              created: LAST_MOMENT_BEFORE,
            });

            expect(found).toMatchObject([{ kind: `${kind}_mismatch` }]);
            await expect(opening(org)).resolves.toEqual(UNFINISHED);
          });
        },
      );

      it("stops nothing for an inquiry, which holds no money", async () => {
        await inTx(db, async () => {
          const { org, stage } = await withGift(true);

          const found = await compared(org, stage.pi, {
            kind: "dispute",
            status: "warning_needs_response",
            created: FIRST_MOMENT,
          });

          expect(found).toHaveLength(1);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      });
    });
  },
);
