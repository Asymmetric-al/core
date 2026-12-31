import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  APPLIED,
  CHANGED,
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  OPENING,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  changeOfGift,
  packageAt,
  saved,
  secondsAt,
  simple,
} from "./openings-harness";

const REFUND = {
  at: "2025-08-01T12:00:00Z",
  cents: 4000,
  status: "succeeded",
};

const YEAR = Number(OPENING.slice(0, 4));
const PAID = `${YEAR}-01-02T12:00:00Z`;
const RETURNED = `${YEAR}-01-03T12:00:00Z`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: money left for a dispute at the opening",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const { giving, ready, listed, disputesOf, missing, holding, opening } =
      disputesKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function staffRefund(
      tenant: string,
      donation: string,
      finalized: string,
      status: string,
    ) {
      const key = randomUUID();
      const id = `re_${key.replaceAll("-", "")}`;

      await giving.machine(
        "SELECT to_jsonb(a) r FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4) a",
        [tenant, donation, REFUND.cents, key],
      );

      if (status === "succeeded") {
        await giving.rows(
          `UPDATE public.donations
              SET refund_amount = $3, refunded_at = $4, stripe_refund_ids = ARRAY[$5::text]
            WHERE tenant_id = $1 AND id = $2`,
          [tenant, donation, REFUND.cents, finalized, id],
        );
      }

      await expect(
        giving.machine(
          `SELECT to_jsonb(f) r FROM public.contribution_refund_attempts a
            CROSS JOIN LATERAL public.finalize_contribution_refund_attempt_locked(
              a.tenant_id, a.idempotency_key, a.updated_at, $2::jsonb, $3) f
            WHERE a.idempotency_key = $1`,
          [key, { status, referenceId: id }, id],
        ),
      ).resolves.toMatchObject({ applied: true });
      await giving.rows(
        `UPDATE public.contribution_refund_attempts
            SET claimed_at = $3::timestamptz - interval '1 second', finalized_at = $3, updated_at = $3
          WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenant, key, finalized],
      );

      return id;
    }

    async function converge(tenant: string, id: string, status: string) {
      await expect(
        giving.machine(
          `SELECT jsonb_build_object('converged', public.converge_contribution_refund_attempt_locked(
             a.tenant_id, a.id, $3::jsonb)) AS r
           FROM public.contribution_refund_attempts AS a
           WHERE a.tenant_id = $1 AND a.provider_reference_id = $2`,
          [tenant, id, { status, referenceId: id }],
        ),
      ).resolves.toEqual({ converged: true });
    }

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
              at: `${YEAR - 1}-12-20T12:00:00Z`,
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

          const beforeReview = `${YEAR + 2}-01-01`;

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

    async function legacyDebit() {
      const org = await ready();
      await saved(db, org, simple(org.fund), { attested: true });
      const stage = await giving.given(org, GIVEN);

      const id = await staffRefund(
        org.tenant,
        stage.donation,
        LAST_MOMENT_BEFORE,
        "pending",
      );

      await converge(org.tenant, id, "local_update_failed");
      await expect(
        giving.rows(
          `UPDATE public.contribution_corrections c SET failed_at = NULL
           FROM public.contribution_refund_attempts a
           WHERE a.tenant_id = $1 AND a.provider_reference_id = $2
             AND c.tenant_id = a.tenant_id AND c.id = a.correction_id
           RETURNING c.status`,
          [org.tenant, id],
        ),
      ).resolves.toEqual([{ status: "failed" }]);
      await giving.rows(
        `UPDATE public.contribution_refund_attempts
            SET recovery_context = recovery_context || '{"needsPerson":true}'::jsonb,
                updated_at = clock_timestamp()
          WHERE tenant_id = $1 AND provider_reference_id = $2`,
        [org.tenant, id],
      );
      await giving.rows(
        "SELECT set_config('app.current_tenant_id', $1, true)",
        [org.tenant],
      );

      const balance = (day: string) =>
        giving.rows(
          `SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents,
                  private.accounting_gift_changes_since($1, $2, $3) AS changed`,
          [org.tenant, org.entity, day, stage.donation],
        );

      return { org, stage, id, balance };
    }

    it("holds approval and reserves a legacy debit until its missing day is known", async () => {
      await inTx(db, async () => {
        const { balance } = await legacyDebit();
        await expect(balance(`${YEAR + 2}-01-01`)).resolves.toEqual([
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
            .soft(balance(`${YEAR}-01-03`))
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
            .soft(balance(`${YEAR}-01-02`))
            .resolves.toEqual([{ cents: 6000, changed: true }]);
          await expect(balance(`${YEAR}-01-03`)).resolves.toEqual([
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
            .soft(balance(`${YEAR}-01-02`))
            .resolves.toEqual([{ cents: 6000, changed: true }]);
          await expect(balance(`${YEAR}-01-03`)).resolves.toEqual([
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
        await expect(balance(`${YEAR}-01-03`)).resolves.toEqual([
          { cents: 10_000, changed: true },
        ]);
        await expect(balance(`${YEAR}-01-04`)).resolves.toEqual([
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
        await expect(balance(`${YEAR}-01-03`)).resolves.toEqual([
          { cents: 6000, changed: true },
        ]);
        await expect(balance(`${YEAR}-01-04`)).resolves.toEqual([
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
            at: `${YEAR - 1}-12-15T12:00:00Z`,
          });

          expect(loss).toMatchObject(APPLIED);

          const other = {
            ...disputed(10_000),
            at: `${YEAR - 1}-12-20T12:00:00Z`,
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
          ]);
        });
      },
    );

    describe("entries written before the decision date", () => {
      const cutoff = `${YEAR + 1}-01-01`;
      const midnight = `${cutoff}T05:00:00Z`;
      const justBefore = `${cutoff}T04:59:59Z`;
      const january2 = `${YEAR + 1}-01-02T12:00:00Z`;

      async function postedGift() {
        const org = await ready();
        const { gift, stage } = await giving.posted(org, GIVEN);

        async function balances() {
          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );

          return await giving.rows(
            `SELECT g.amount::int AS line,
                    private.accounting_dispute_cash($1, $2, day, $5)::int AS cash
               FROM unnest(ARRAY[$3::date, $3::date + 1, $3::date + 2]) AS day
              CROSS JOIN LATERAL private.accounting_gifts_left($1, $2, day, ARRAY[$4]::uuid[]) AS g
              ORDER BY day`,
            [org.tenant, org.entity, cutoff, gift, stage.donation],
          );
        }

        return { org, stage, gift, balances };
      }

      it.each([
        [january2, 6000, 6000],
        [midnight, 6000, 10_000],
        [justBefore, 10_000, 10_000],
      ] as const)(
        "restores the posted balance after the win at %s",
        async (at, openingBalance, nextBalance) => {
          await inTx(db, async () => {
            const { org, stage, balances } = await postedGift();

            const loss = await giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: `${YEAR}-12-20T12:00:00Z`,
            });

            expect(loss).toMatchObject(APPLIED);
            await expect(
              giving.dispute(org, stage, {
                ...disputed(4000, "won"),
                id: loss.id,
                at,
              }),
            ).resolves.toMatchObject(APPLIED);
            await expect(
              giving.dispute(org, stage, {
                ...disputed(10_000),
                at: `${YEAR}-12-27T12:00:00Z`,
              }),
            ).resolves.toMatchObject(APPLIED);
            await expect.soft(balances()).resolves.toEqual([
              { line: openingBalance, cash: openingBalance },
              { line: nextBalance, cash: nextBalance },
              { line: 10_000, cash: 10_000 },
            ]);

            const preparation = await saved(db, org, [], {
              answers: { opening_date: cutoff },
            });

            await expect(
              packageAt(db, org, preparation),
            ).resolves.toMatchObject({
              gifts_before: [{ amount: openingBalance }],
              open_disputes: [
                {
                  amount: 10_000,
                  beyond: 10_000 - openingBalance,
                  parts: [{ fund_id: org.fund, amount: openingBalance }],
                },
              ],
            });
          });
        },
      );

      it("deducts a posted loss only after its decision at local midnight", async () => {
        await inTx(db, async () => {
          const { org, stage, balances } = await postedGift();

          await expect(
            giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: midnight,
            }),
          ).resolves.toMatchObject(APPLIED);
          await expect(balances()).resolves.toEqual([
            { line: 10_000, cash: 10_000 },
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
          ]);
        });
      });

      it("uses the write date for dispute entries without matching evidence", async () => {
        await inTx(db, async () => {
          const { gift, balances } = await postedGift();

          await changeOfGift(db, gift, "dispute_reversal", -4000, justBefore);
          await changeOfGift(db, gift, "dispute_reinstatement", 4000, january2);
          await expect(balances()).resolves.toEqual([
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
            { line: 10_000, cash: 10_000 },
          ]);
        });
      });

      it("still counts a posted refund by its earlier write date", async () => {
        await inTx(db, async () => {
          const { org, stage, gift, balances } = await postedGift();

          await expect(
            giving.refund(org, stage, { ...REFUND, at: january2 }),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            giving.rows(
              `SELECT private.gift_change_happened_at(e) = e.effective_at AS at_write
                 FROM public.posted_gift_entries AS e
                WHERE e.tenant_id = $1 AND e.posted_gift_id = $2`,
              [org.tenant, gift],
            ),
          ).resolves.toEqual([{ at_write: true }]);
          await expect(balances()).resolves.toEqual([
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
            { line: 6000, cash: 6000 },
          ]);
        });
      });
    });

    it.each([
      ["after the win", 6000],
      ["between decisions", 6000],
      ["before the loss", 6000],
      ["between two disputes", 2000],
    ] as const)(
      "counts each loss once at the opening when the gift posts %s",
      async (when, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          async function post() {
            await giving.clearHolds(org.admin, stage.stageId);
            await giving.approve(stage);
          }

          async function loseThenWin() {
            const loss = await giving.dispute(org, stage, {
              ...disputed(4000, "lost"),
              at: `${YEAR - 1}-12-15T12:00:00Z`,
            });

            expect(loss).toMatchObject(APPLIED);

            if (when === "between decisions") {
              await post();
            }

            await expect(
              giving.dispute(org, stage, {
                ...disputed(4000, "won"),
                id: loss.id,
                at: PAID,
              }),
            ).resolves.toMatchObject(APPLIED);
          }

          if (when === "before the loss") {
            await post();
          }

          await loseThenWin();

          if (when === "after the win" || when === "between two disputes") {
            await post();
          }

          if (when === "between two disputes") {
            await loseThenWin();
          }

          await expect(
            giving.rows(
              `SELECT e.entry_kind, e.amount_delta_cents::int AS cents
                 FROM public.posted_gifts g JOIN public.posted_gift_entries e
                   ON e.tenant_id = g.tenant_id AND e.posted_gift_id = g.id
                WHERE g.tenant_id = $1 AND g.donation_id = $2 ORDER BY cents`,
              [org.tenant, stage.donation],
            ),
          ).resolves.toEqual(
            when === "after the win"
              ? []
              : [
                  { entry_kind: "dispute_reversal", cents: -4000 },
                  { entry_kind: "dispute_reinstatement", cents: 4000 },
                ],
          );
          await expect(
            giving.dispute(org, stage, {
              ...disputed(10_000),
              at: `${YEAR - 1}-12-20T12:00:00Z`,
            }),
          ).resolves.toMatchObject(APPLIED);

          await giving.rows(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect
            .soft(
              giving.rows(
                `SELECT d.share::int AS cents
                   FROM unnest(ARRAY[$3::date, $3::date + 1, $3::date + 2]) AS day
                  CROSS JOIN LATERAL private.native_package_disputes(
                    $1, $2, jsonb_build_object('opening_date', day, 'package', '{"lines":[]}'::jsonb)
                  ) AS d
                  WHERE d.reference = $4 ORDER BY day`,
                [org.tenant, org.entity, OPENING, stage.donation],
              ),
            )
            .resolves.toEqual([
              { cents: left },
              { cents: left },
              { cents: 10_000 },
            ]);
          await expect.soft(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ fund_id: org.fund, amount: left }],
            },
          ]);
          await expect
            .soft(disputesOf(org, []))
            .resolves.toEqual([missing(stage.donation, left, org.fund)]);
          await saved(
            db,
            org,
            holding(org.fund, left, {
              gift_reference: stage.donation,
            }),
            { attested: true },
          );
          await expect(opening(org)).resolves.toMatchObject(CHANGED);
        });
      },
    );

    it.each([
      ["stale", 4000, "applied", false],
      ["mismatched", 3999, "needs_review", false],
      ["stale", 4000, "applied", true],
      ["mismatched", 3999, "needs_review", true],
    ] as const)(
      "does not turn a plain win into a staged loss on a %s report of %i (%s, posted: %s)",
      async (_kind, amount, outcome, posted) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const win = await giving.dispute(org, stage, {
            ...disputed(4000, "won"),
            at: PAID,
          });

          expect(win).toMatchObject(APPLIED);

          if (posted) {
            await giving.clearHolds(org.admin, stage.stageId);
            await giving.approve(stage);
          }

          await expect(
            giving.dispute(org, stage, disputed(10_000)),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            giving.dispute(org, stage, {
              ...disputed(amount, "lost"),
              id: win.id,
            }),
          ).resolves.toMatchObject({ outcome });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 0, parts: [{ amount: 10_000 }] },
          ]);
        });
      },
    );

    it("checks the entered organization and the gift's Legal Entity before answering", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const other = await ready();
        const { donation } = await giving.given(org, GIVEN);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          org.tenant,
        ]);

        const cash = (tenant: string, entity: string) =>
          db.query(
            "SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents",
            [tenant, entity, OPENING, donation],
          );

        await expect(cash(org.tenant, org.entity)).resolves.toMatchObject({
          rows: [{ cents: 10_000 }],
        });
        await expect(cash(org.tenant, other.entity)).resolves.toMatchObject({
          rows: [{ cents: 0 }],
        });
        await expect(cash(other.tenant, other.entity)).rejects.toThrow(
          "accounting_dispute_cash: another organization is entered",
        );
      });
    });

    it("keeps an undated intake refund out of the allocation without counting an identified later refund twice", async () => {
      await inTx(db, async () => {
        const org = await ready();
        const { stage } = await giving.posted(org, GIVEN);
        await giving.dispute(org, stage, disputed(8000));
        await expect(
          giving.refund(org, stage, {
            ...REFUND,
            cents: 2000,
            at: FIRST_MOMENT,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await giving.rows(
          "UPDATE public.donations SET refund_amount = 5000 WHERE id = $1",
          [stage.donation],
        );
        await expect(listed(org, [])).resolves.toMatchObject([
          { amount: 8000, beyond: 1000, parts: [{ amount: 7000 }] },
        ]);
      });
    });

    it.each([
      ["a different currency", { currency: "eur" }, "needs_review", 10_000],
      ["a different amount", { cents: 3000 }, "needs_review", 10_000],
      ["another payment", {}, "needs_review", 10_000],
      ["an unprocessed message", { worked: false }, null, 10_000],
      ["an accepted earlier success", {}, "applied", 6000],
    ] as const)(
      "dates a staged refund by accepted evidence despite the same refund ID on %s",
      async (kind, change, outcome, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const { id } = await giving.refund(org, stage, {
            ...REFUND,
            at: PAID,
          });

          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              id,
              status: "failed",
              at: RETURNED,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(
            giving.dispute(org, stage, {
              ...disputed(10_000),
              at: `${YEAR - 1}-12-20T12:00:00Z`,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 0, parts: [{ amount: 10_000 }] },
          ]);

          const payment =
            kind === "another payment" ? await giving.given(org, GIVEN) : stage;

          await expect(
            giving.refund(org, payment, {
              ...REFUND,
              id,
              at: `${YEAR - 1}-12-29T12:00:00Z`,
              ...change,
            }),
          ).resolves.toMatchObject({ outcome });
          await expect(listed(org, [])).resolves.toMatchObject([
            {
              amount: 10_000,
              beyond: 10_000 - left,
              parts: [{ amount: left }],
            },
          ]);
          await expect(disputesOf(org, [])).resolves.toEqual([
            missing(stage.donation, left, org.fund),
          ]);
        });
      },
    );

    it.each([
      ["staged", false],
      ["posted", true],
    ] as const)(
      "keeps a %s debit when a rejected failure predates the actual return at midnight",
      async (_kind, posted) => {
        await inTx(db, async () => {
          const org = await ready();

          const stage = posted
            ? (await giving.posted(org, GIVEN)).stage
            : await giving.given(org, GIVEN);

          const { id } = await giving.refund(org, stage, REFUND);
          const failure = { ...REFUND, id, status: "failed", at: FIRST_MOMENT };
          await expect(
            giving.refund(org, stage, failure),
          ).resolves.toMatchObject({
            outcome: "applied",
          });
          await giving.dispute(org, stage, disputed(10_000));
          await expect(
            giving.refund(org, stage, {
              ...failure,
              at: LAST_MOMENT_BEFORE,
              cents: 3999,
            }),
          ).resolves.toMatchObject({ outcome: "needs_review" });
          await expect(listed(org, [])).resolves.toMatchObject([
            { amount: 10_000, beyond: 4000, parts: [{ amount: 6000 }] },
          ]);
        });
      },
    );

    it.each([
      ["pending", 10_000],
      ["succeeded", 6000],
    ] as const)(
      "uses only the accepted %s item when a charge list also contains a rejected success",
      async (status, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);

          const refund = {
            id: "re_listed",
            object: "refund",
            amount: REFUND.cents,
            currency: "usd",
            status,
          };

          const event = await storeEvent(db, org, {
            type: "charge.refunded",
            created: secondsAt(LAST_MOMENT_BEFORE),
            payload: (base) => ({
              ...base,
              data: {
                object: {
                  object: "charge",
                  id: "ch_listed",
                  payment_intent: stage.pi,
                  amount_refunded: REFUND.cents,
                  currency: "usd",
                  refunds: {
                    data: [
                      refund,
                      { ...refund, currency: "eur", status: "succeeded" },
                    ],
                    has_more: false,
                  },
                },
              },
            }),
          });

          await expect(giving.workedOff("refund", event.id)).resolves.toBe(
            "needs_review",
          );
          await expect(
            giving.refund(org, stage, {
              ...REFUND,
              id: refund.id,
              status: "failed",
              at: RETURNED,
            }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await role(db, null);
          await db.query(
            "SELECT set_config('app.current_tenant_id', $1, true)",
            [org.tenant],
          );
          await expect(
            db.query(
              "SELECT private.accounting_dispute_cash($1, $2, $3, $4)::int AS cents",
              [org.tenant, org.entity, OPENING, stage.donation],
            ),
          ).resolves.toMatchObject({ rows: [{ cents: left }] });
        });
      },
    );

    it.each([
      [LAST_MOMENT_BEFORE, 10_000],
      [FIRST_MOMENT, 6000],
    ] as const)(
      "uses the day the staged refund came back (%s), even when the dispute message arrived last",
      async (at, left) => {
        await inTx(db, async () => {
          const org = await ready();
          const stage = await giving.given(org, GIVEN);
          const { id } = await giving.refund(org, stage, REFUND);
          await expect(
            giving.refund(org, stage, { ...REFUND, status: "failed", at, id }),
          ).resolves.toMatchObject({ outcome: "applied" });
          await expect(
            giving.dispute(org, stage, disputed(10_000)),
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
          ]);

          const lines = holding(org.fund, left, {
            gift_reference: stage.donation,
          });

          await expect(disputesOf(org, lines)).resolves.toEqual([]);
        });
      },
    );
  },
);
