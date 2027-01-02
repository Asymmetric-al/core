import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import { AFTER_NEXT_OPENING, OPENING, dayAfter } from "./native-books-answers";
import {
  APPLIED,
  CHANGED,
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  disputed,
  noonFromOpening,
} from "./openings-disputes-harness";
import {
  PAID,
  REFUND,
  RETURNED,
  disputeCashKit,
} from "./openings-dispute-cash-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money left for a dispute at the opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const {
      giving,
      ready,
      listed,
      disputesOf,
      missing,
      above,
      opening,
      staffRefund,
      converge,
      legacyDebit,
    } = disputeCashKit(db);

    const aboveGift = (reference: string, left: number) =>
      left === 10_000 ? [] : [above(reference, 10_000 - left)];

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each([
      ["succeeded", LAST_MOMENT_BEFORE, PAID, 6000],
      ["succeeded", REFUND.at, FIRST_MOMENT, 6000],
      ["succeeded", REFUND.at, LAST_MOMENT_BEFORE, 10_000],
      ["succeeded", FIRST_MOMENT, PAID, 10_000],
      ["local_update_failed", LAST_MOMENT_BEFORE, PAID, 6000],
      ["failed", LAST_MOMENT_BEFORE, PAID, 10_000],
    ] as const)(
      "dates a staff refund (%s at %s) when the first signed message is a failure at %s",
      async (status, finalized, failed, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const id = await staffRefund(
            org.tenant,
            stage.donation,
            finalized,
            status,
          );

          const refunded = () =>
            giving.rows(
              "SELECT refund_amount::int AS cents FROM public.donations WHERE tenant_id = $1 AND id = $2",
              [org.tenant, stage.donation],
            );

          await expect(refunded()).resolves.toEqual([
            { cents: status === "succeeded" ? REFUND.cents : 0 },
          ]);
          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              status: "failed",
              id,
              at: failed,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(refunded()).resolves.toEqual([{ cents: 0 }]);
          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect
            .soft(
              giving.rows(
                "SELECT private.accounting_gift_changes_since($1, $2, $3) AS changed",
                [org.tenant, org.entity, OPENING],
              ),
            )
            .resolves.toEqual([
              { changed: status !== "failed" && failed !== LAST_MOMENT_BEFORE },
            ]);
          await expect(
            giving.dispute(org, stage, {
              ...disputed(10_000),
              at: noonFromOpening(-12),
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ amount: left }],
            },
          ]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, left, org.fund),
            ...aboveGift(stage.donation, left),
          ]);
        });
      },
    );

    it.each([
      ["succeeded", "failed"],
      ["succeeded", "succeeded", "failed"],
      ["local_update_failed", "failed"],
      ["local_update_failed", "succeeded", "failed"],
    ] as const)(
      "does not backdate a staff refund that went from pending to %s when the first message says %s",
      async (outcome, ...messages) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const id = await staffRefund(
            org.tenant,
            stage.donation,
            LAST_MOMENT_BEFORE,
            "pending",
          );

          await converge(org.tenant, id, outcome);
          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect
            .soft(
              giving.rows(
                `SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents,
                      private.accounting_gift_changes_since($1, $2, $3) AS changed`,
                [org.tenant, org.entity, OPENING, stage.donation],
              ),
            )
            .resolves.toEqual([{ cents: 10_000, changed: true }]);

          for (const [index, status] of messages.entries()) {
            await expect(
              giving.refund(org, stage, {
                ...REFUND,
                id,
                status,
                created: LAST_MOMENT_BEFORE,
                at: new Date(Date.now() + index * 1000).toISOString(),
              }),
            ).resolves.toMatchObject({
              outcome:
                status === "failed" ? "applied" : "awaiting_staff_posting",
            });
          }

          await expect(
            giving.dispute(org, stage, disputed(10_000)),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 0, parts: [{ amount: 10_000 }] },
          ]);
        });
      },
    );

    it.each(["local_update_failed", "pending", "requires_action"])(
      "keeps the paid date through recovery adoption and audit completion after %s",
      async (first) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const id = await staffRefund(
            org.tenant,
            stage.donation,
            LAST_MOMENT_BEFORE,
            first,
          );

          if (first !== "local_update_failed") {
            await converge(org.tenant, id, "local_update_failed");
          }

          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          const beforeReview = AFTER_NEXT_OPENING;

          const balance = (day: string) =>
            giving.rows(
              `SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents,
                      private.accounting_gift_changes_since($1, $2, $3) AS changed`,
              [org.tenant, org.entity, day, stage.donation],
            );

          const paid = [{ cents: 6000, changed: false }];
          const pending = [{ cents: 10_000, changed: true }];

          await expect(balance(beforeReview)).resolves.toEqual(paid);

          for (const auditPending of [true, false]) {
            await expect(
              giving.rows(
                `UPDATE public.contribution_refund_attempts
                    SET recovery_context = CASE WHEN $3::boolean
                          THEN COALESCE(recovery_context, '{}'::jsonb)
                               || '{"needsPerson":true,"auditPending":true}'::jsonb
                          ELSE recovery_context - 'auditPending' END,
                        updated_at = $4::timestamptz
                  WHERE tenant_id = $1 AND provider_reference_id = $2
                    AND state = 'finalized' AND provider_outcome ->> 'status' = 'local_update_failed'
                  RETURNING provider_reference_id AS id`,
                [
                  org.tenant,
                  id,
                  auditPending,
                  `${beforeReview}T05:00:0${auditPending ? 0 : 1}Z`,
                ],
              ),
            ).resolves.toEqual([{ id }]);
            await expect.soft(balance(beforeReview)).resolves.toEqual(paid);
            await expect
              .soft(balance(OPENING))
              .resolves.toEqual(
                first === "local_update_failed" ? paid : pending,
              );
          }
        });
      },
    );

    it("holds approval and reserves a legacy debit until its missing day is known", async () => {
      await inTx(db, async () => {
        const { balance } = await legacyDebit();
        await expect(balance(AFTER_NEXT_OPENING)).resolves.toEqual([
          { cents: 6000, changed: true },
        ]);
      });
    });

    it.each([
      ["succeeded", 10_000, 6000],
      ["failed", 6000, 10_000],
    ] as const)(
      "holds approval when the first signed message for a legacy debit says %s after the opening",
      async (status, before, after) => {
        await inTx(db, async () => {
          const { org, stage, id, balance } = await legacyDebit();

          const message = {
            ...REFUND,
            id,
            status,
            created: LAST_MOMENT_BEFORE,
          };

          await expect(
            giving.refund(org, stage, { ...message, at: PAID }),
          ).resolves.toMatchObject({
            outcome: status === "failed" ? "applied" : "awaiting_staff_posting",
          });
          await expect
            .soft(balance(OPENING))
            .resolves.toEqual([{ cents: before, changed: true }]);
          await expect
            .soft(balance(dayAfter(OPENING, 2)))
            .resolves.toEqual([{ cents: after, changed: false }]);
          await expect(
            giving.rows(
              `SELECT private.gift_refund_made_at(r) AS paid
                 FROM private.gift_refunds r WHERE r.tenant_id = $1 AND r.refund_id = $2`,
              [org.tenant, id],
            ),
          ).resolves.toEqual([
            { paid: status === "failed" ? null : new Date(PAID) },
          ]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      },
    );

    it.each([
      ["succeeded", 6000],
      ["failed", 10_000],
    ] as const)(
      "allows approval when a legacy debit %s before the opening and is reported again afterwards",
      async (status, cents) => {
        await inTx(db, async () => {
          const { org, stage, id, balance } = await legacyDebit();

          for (const at of [LAST_MOMENT_BEFORE, PAID]) {
            await giving.refund(org, stage, { ...REFUND, id, status, at });
          }

          await expect(balance(OPENING)).resolves.toEqual([
            { cents, changed: false },
          ]);
          await expect(opening(org)).resolves.toMatchObject(APPLIED);
        });
      },
    );

    it.each([
      ["undated", null, 6000],
      ["dated by a signed success", FIRST_MOMENT, 10_000],
    ] as const)(
      "keeps a legacy debit %s when a repeated failure adds a balance transaction ID",
      async (_kind, paidAt, cents) => {
        await inTx(db, async () => {
          const { org, stage, id, balance } = await legacyDebit();
          const refund = { ...REFUND, id, created: LAST_MOMENT_BEFORE };
          const failure = { ...refund, status: "failed", at: PAID };
          const before = [{ cents, changed: true }];

          if (paidAt) {
            await giving.refund(org, stage, { ...refund, at: paidAt });
          }

          await expect(
            giving.refund(org, stage, failure),
          ).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(balance(OPENING)).resolves.toEqual(before);
          await expect(
            giving.refund(org, stage, {
              ...failure,
              at: RETURNED,
              taken: true,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect.soft(balance(OPENING)).resolves.toEqual(before);
          await expect
            .soft(balance(dayAfter(OPENING, 1)))
            .resolves.toEqual([{ cents: 6000, changed: true }]);
          await expect(balance(dayAfter(OPENING, 2))).resolves.toEqual([
            { cents: 10_000, changed: false },
          ]);
          await expect
            .soft(
              giving.rows(
                `SELECT private.gift_refund_made_at(r) AS paid,
                        private.gift_refund_failed_at(r) AS returned
                   FROM private.gift_refunds r WHERE r.tenant_id = $1 AND r.refund_id = $2`,
                [org.tenant, id],
              ),
            )
            .resolves.toEqual([
              {
                paid: paidAt && new Date(paidAt),
                returned: new Date(failure.at),
              },
            ]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      },
    );

    it.each([
      ["failure", RETURNED, "applied"],
      ["success", RETURNED, "awaiting_staff_posting"],
      ["failure", PAID, "applied"],
    ] as const)(
      "keeps a legacy debit undated with %s delivered first and a success at %s no earlier than the return",
      async (first, successAt, outcome) => {
        await inTx(db, async () => {
          const { org, stage, id, balance } = await legacyDebit();
          const refund = { ...REFUND, id, created: LAST_MOMENT_BEFORE };
          const failure = { ...refund, status: "failed", at: PAID };
          const success = { ...refund, at: successAt };

          const [initial, next] =
            first === "failure" ? [failure, success] : [success, failure];

          await expect(
            giving.refund(org, stage, initial),
          ).resolves.toMatchObject({ outcome });
          await expect(giving.refund(org, stage, next)).resolves.toMatchObject(
            APPLIED,
          );
          await expect
            .soft(balance(OPENING))
            .resolves.toEqual([{ cents: 6000, changed: true }]);
          await expect
            .soft(balance(dayAfter(OPENING, 1)))
            .resolves.toEqual([{ cents: 6000, changed: true }]);
          await expect(balance(dayAfter(OPENING, 2))).resolves.toEqual([
            { cents: 10_000, changed: false },
          ]);
          await expect
            .soft(
              giving.rows(
                `SELECT r.state, private.gift_refund_made_at(r) AS paid,
                        private.gift_refund_failed_at(r) AS returned
                   FROM private.gift_refunds r WHERE r.tenant_id = $1 AND r.refund_id = $2`,
                [org.tenant, id],
              ),
            )
            .resolves.toEqual([
              { state: "failed", paid: null, returned: new Date(failure.at) },
            ]);
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      },
    );

    it("counts a different refund that succeeded after the legacy debit came back", async () => {
      await inTx(db, async () => {
        const { org, stage, id, balance } = await legacyDebit();
        await expect(
          giving.refund(org, stage, {
            ...REFUND,
            id,
            status: "failed",
            at: PAID,
          }),
        ).resolves.toMatchObject(APPLIED);

        const later = await giving.refund(org, stage, {
          ...REFUND,
          at: RETURNED,
        });

        expect(later).toMatchObject({ outcome: "awaiting_staff_posting" });
        expect(later.id).not.toBe(id);
        await expect(balance(OPENING)).resolves.toEqual([
          { cents: 6000, changed: true },
        ]);
        await expect(balance(dayAfter(OPENING, 2))).resolves.toEqual([
          { cents: 10_000, changed: true },
        ]);
        await expect(balance(dayAfter(OPENING, 3))).resolves.toEqual([
          { cents: 6000, changed: false },
        ]);
      });
    });

    it("uses a signed success that arrives after the return to date a legacy debit", async () => {
      await inTx(db, async () => {
        const { org, stage, id, balance } = await legacyDebit();
        const refund = { ...REFUND, id, created: LAST_MOMENT_BEFORE };

        await giving.refund(org, stage, {
          ...refund,
          status: "failed",
          at: RETURNED,
        });
        await expect(balance(OPENING)).resolves.toEqual([
          { cents: 6000, changed: true },
        ]);
        await expect(
          giving.refund(org, stage, { ...refund, at: PAID }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(balance(OPENING)).resolves.toEqual([
          { cents: 10_000, changed: true },
        ]);
        await expect(balance(dayAfter(OPENING, 2))).resolves.toEqual([
          { cents: 6000, changed: true },
        ]);
        await expect(balance(dayAfter(OPENING, 3))).resolves.toEqual([
          { cents: 10_000, changed: false },
        ]);
      });
    });

    it("counts one staff refund once when its signed confirmation also predates the opening", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const stage = await giving.given(org, GIVEN);

        const id = await staffRefund(
          org.tenant,
          stage.donation,
          REFUND.at,
          "succeeded",
        );

        await expect(
          giving.refund(org, stage, { ...REFUND, id, at: LAST_MOMENT_BEFORE }),
        ).resolves.toMatchObject({ outcome: "awaiting_staff_posting" });
        await expect(
          giving.refund(org, stage, {
            ...REFUND,
            status: "failed",
            id,
            at: PAID,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          giving.dispute(org, stage, disputed(10_000)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(listed(org, [])).resolves.toMatchObject([
          { amount: 10_000, beyond: 4000, parts: [{ amount: 6000 }] },
        ]);
      });
    });

    it.each([
      [PAID, 6000],
      [FIRST_MOMENT, 6000],
      [LAST_MOMENT_BEFORE, 10_000],
    ] as const)(
      "deducts a staged loss until its win at %s when sharing another dispute",
      async (wonAt, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const loss = await giving.dispute(org, stage, {
            ...disputed(4000, "lost"),
            at: noonFromOpening(-17),
          });

          expect(loss).toMatchObject(APPLIED);

          const other = {
            ...disputed(10_000),
            at: noonFromOpening(-12),
          };

          const { id } = await giving.dispute(org, stage, other);

          await expect(
            giving.dispute(org, stage, {
              ...disputed(4000, "won"),
              id: loss.id,
              at: wonAt,
            }),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            giving.dispute(org, stage, { ...other, id }),
          ).resolves.toMatchObject(APPLIED);
          await expect.soft(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ fund_id: org.fund, amount: left }],
            },
          ]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, left, org.fund),
            ...aboveGift(stage.donation, left),
          ]);
        });
      },
    );
  },
);
