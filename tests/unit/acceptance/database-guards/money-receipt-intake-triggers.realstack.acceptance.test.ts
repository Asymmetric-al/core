import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { insertPostedGift, seedTenant } from "./harness";
import type { GiftLine, Tenant } from "./harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  enterAs,
  inTx,
  refusal,
  role,
} from "../issue-2681/wp8a-p2r1a-harness";
import type { Attempt } from "../issue-2681/wp8a-p2r1a-harness";
import {
  asCaller,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";

const hex64 = () => randomUUID().replaceAll("-", "").repeat(2);
const STEP_REFUSAL = "receipt_sequence_must_advance_by_exactly_one";

const UPDATERS = [
  {
    role: "postgres",
    deleteCode: "23514",
    deleteMessage: "receipt_sequence_immutable",
  },
  {
    role: "tenant_guard",
    deleteCode: "42501",
    deleteMessage: "permission denied for table legal_entity_receipt_sequences",
  },
] as const;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "money, receipt and intake triggers refuse the write they exist to stop (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    const refusalMessage = (a: Attempt, code: string) => {
      expect(a.ok, `expected refusal (${code}), got accepted`).toBe(false);
      expect(a.code, a.message).toBe(code);

      return a.message;
    };

    const accepted = (
      a: Attempt,
      why: string,
      expected?:
        | { correction_id: string }
        | { next_number: string }
        | { process_attempts: number },
    ) => {
      expect(a.ok, `${why}: ${refusal(a)}`).toBe(true);
      expect(a.rows, `${why} must write exactly one row`).toHaveLength(1);

      if (expected) {
        expect(
          a.rows[0],
          `${why} must persist the written value`,
        ).toMatchObject(expected);
      }
    };

    async function legacyDonation(side: Tenant) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status)
           VALUES ($1, $2, 4000, 'usd', 'processing') RETURNING id`,
            [side.tenant, side.donor],
          )
        ).rows[0],
      );
    }

    async function correction(side: Tenant, donation: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.contribution_corrections
             (tenant_id, donation_id, correction_type, reason, source_surface)
           VALUES ($1, $2, 'refund', 'Database guard refund', 'contribution_hub') RETURNING id`,
            [side.tenant, donation],
          )
        ).rows[0],
      );
    }

    describe("private.posted_gift_lines_balance_check (posted_gifts_lines_balance and posted_gift_lines_balance)", () => {
      const post = async (
        side: Tenant,
        amount: number,
        feeCoverCents: number,
        lines: GiftLine[],
      ) => {
        const gift = await insertPostedGift(db, side, {
          amount,
          feeCoverCents,
          lines,
        });

        const checked = await attempt(db, "SET CONSTRAINTS ALL IMMEDIATE");

        return checked.ok
          ? await attempt(
              db,
              "SELECT id FROM public.posted_gifts WHERE id = $1",
              [gift],
            )
          : checked;
      };

      it.each([
        ["no lines", 1000, 0, []],
        ["lines summing below the gift amount", 1000, 0, [{ amount: 900 }]],
        [
          "lines summing above the gift amount",
          1000,
          0,
          [{ amount: 600 }, { amount: 500 }],
        ],
        [
          "a fee-cover amount with no fee-cover line",
          1100,
          100,
          [{ amount: 1100 }],
        ],
        [
          "a fee-cover line on a gift that records no fee cover",
          1100,
          0,
          [{ amount: 1000 }, { amount: 100, feeCover: true }],
        ],
        [
          "a fee-cover line that differs from the recorded fee cover",
          1100,
          100,
          [{ amount: 1040 }, { amount: 60, feeCover: true }],
        ],
      ] as const)(
        "refuses a posted gift with %s (posted_gift_lines_unbalanced)",
        (_label, amount, fee, lines) =>
          inTx(db, async () => {
            const side = await seedTenant(db, "balance");
            expect(
              refusalMessage(
                await post(side, amount, fee, [...lines]),
                "23514",
              ),
            ).toBe("posted_gift_lines_unbalanced");
          }),
      );

      it.each([
        [
          "lines that sum to the gift amount",
          1000,
          0,
          [{ amount: 600 }, { amount: 400 }],
        ],
        [
          "a fee-cover line equal to the recorded fee cover",
          1100,
          100,
          [{ amount: 1000 }, { amount: 100, feeCover: true }],
        ],
      ] as const)(
        "accepts a posted gift with %s (control)",
        (_label, amount, fee, lines) =>
          inTx(db, async () => {
            const side = await seedTenant(db, "balance");
            const posted = await post(side, amount, fee, [...lines]);
            const why = "control: a balanced posted gift";
            expect(posted.ok, `${why}: ${refusal(posted)}`).toBe(true);
            expect(
              posted.rows,
              `${why} must write exactly one row`,
            ).toHaveLength(1);
          }),
      );

      it("refuses a line added to a posted gift after it balanced (posted_gift_lines_balance on posted_gift_lines)", () =>
        inTx(db, async () => {
          const side = await seedTenant(db, "balance");
          const posted = await post(side, 1000, 0, [{ amount: 1000 }]);
          accepted(posted, "control: the one-line gift balances");
          expect(
            refusalMessage(
              await attempt(
                db,
                `INSERT INTO public.posted_gift_lines
                 (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, is_fee_cover, amount)
               VALUES ($1, $2, $3, 'usd', 2, $4, false, 100)`,
                [
                  side.tenant,
                  readRowId(posted.rows[0]),
                  side.entity,
                  side.fund,
                ],
              ),
              "23514",
            ),
          ).toBe("posted_gift_lines_unbalanced");
        }));
    });

    describe("public.enforce_contribution_refund_attempt_tenant_ref", () => {
      const insertAttempt = (
        tenant: string,
        donation: string,
        correctionId: string | null,
      ) =>
        attempt(
          db,
          `INSERT INTO public.contribution_refund_attempts
             (tenant_id, donation_id, idempotency_key, requested_amount, correction_id)
           VALUES ($1, $2, $3, 1000, $4) RETURNING id, correction_id`,
          [tenant, donation, `guard-${randomUUID()}`, correctionId],
        );

      it("accepts an attempt whose donation and correction belong to its organization, and refuses one whose donation or correction does not", () =>
        inTx(db, async () => {
          const A = await seedTenant(db, "A");
          const B = await seedTenant(db, "B");
          const donationA = await legacyDonation(A);
          const otherDonationA = await legacyDonation(A);
          const donationB = await legacyDonation(B);
          const correctionA = await correction(A, donationA);
          const correctionOnOtherA = await correction(A, otherDonationA);
          const correctionB = await correction(B, donationB);

          accepted(
            await insertAttempt(A.tenant, donationA, null),
            "control: an attempt on the organization's own donation",
          );
          accepted(
            await insertAttempt(A.tenant, donationA, correctionA),
            "control: an attempt with the organization's own correction for that donation",
            { correction_id: correctionA },
          );
          expect(
            refusalMessage(
              await insertAttempt(A.tenant, donationB, null),
              "23503",
            ),
          ).toBe("contribution refund attempt donation tenant mismatch");
          expect(
            refusalMessage(
              await insertAttempt(A.tenant, donationA, correctionB),
              "23503",
            ),
          ).toBe("contribution refund attempt correction tenant mismatch");
          expect(
            refusalMessage(
              await insertAttempt(A.tenant, donationA, correctionOnOtherA),
              "23503",
            ),
          ).toBe("contribution refund attempt correction tenant mismatch");
        }));

      it("refuses an UPDATE that moves an attempt onto another organization's donation, correction or tenant", () =>
        inTx(db, async () => {
          const A = await seedTenant(db, "A");
          const B = await seedTenant(db, "B");
          const donationA = await legacyDonation(A);
          const donationB = await legacyDonation(B);
          const correctionA = await correction(A, donationA);
          const correctionB = await correction(B, donationB);
          const created = await insertAttempt(A.tenant, donationA, null);
          accepted(created, "fixture attempt");
          const id = readRowId(created.rows[0]);

          const update = (set: string, value: string) =>
            attempt(
              db,
              `UPDATE public.contribution_refund_attempts SET ${set} = $2 WHERE id = $1 RETURNING id, correction_id`,
              [id, value],
            );

          accepted(
            await update("correction_id", correctionA),
            "control: linking the organization's own correction",
            { correction_id: correctionA },
          );
          expect(
            refusalMessage(await update("donation_id", donationB), "23503"),
          ).toBe("contribution refund attempt donation tenant mismatch");
          expect(
            refusalMessage(await update("correction_id", correctionB), "23503"),
          ).toBe("contribution refund attempt correction tenant mismatch");
          expect(
            refusalMessage(await update("tenant_id", B.tenant), "23503"),
          ).toBe("contribution refund attempt donation tenant mismatch");
        }));
    });

    describe("private.receipt_sequence_monotonic (legal_entity_receipt_sequences)", () => {
      async function sequence(side: Tenant, next: number) {
        await role(db, null);
        await db.query(
          `INSERT INTO public.legal_entity_receipt_sequences (tenant_id, legal_entity_id, next_number)
           VALUES ($1, $2, $3)`,
          [side.tenant, side.entity, next],
        );
      }

      it("accepts next_number advanced by one and refuses a repeat, a decrease, a move even by one, a delete and a truncate", () =>
        inTx(db, async () => {
          const side = await seedTenant(db, "receipts");
          const other = await seedTenant(db, "receipts-other");
          const secondEntity = randomUUID();
          await db.query(
            `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
             VALUES ($1, $2, 'Second guard entity', 'US', 'usd', 'Second Guard Inc.')`,
            [secondEntity, side.tenant],
          );
          await sequence(side, 5);
          const where = `WHERE tenant_id = '${side.tenant}' AND legal_entity_id = '${side.entity}'`;
          const write = (sql: string) => attempt(db, sql);

          accepted(
            await write(
              `UPDATE public.legal_entity_receipt_sequences SET next_number = 6 ${where} RETURNING next_number`,
            ),
            "control: advancing the receipt number by one",
            { next_number: "6" },
          );
          expect(
            refusalMessage(
              await write(
                `UPDATE public.legal_entity_receipt_sequences SET next_number = 6 ${where}`,
              ),
              "23514",
            ),
          ).toBe(STEP_REFUSAL);
          expect(
            refusalMessage(
              await write(
                `UPDATE public.legal_entity_receipt_sequences SET next_number = 3 ${where}`,
              ),
              "23514",
            ),
          ).toBe(STEP_REFUSAL);
          expect(
            refusalMessage(
              await write(
                `UPDATE public.legal_entity_receipt_sequences SET legal_entity_id = '${secondEntity}', next_number = 7 ${where}`,
              ),
              "23514",
            ),
          ).toBe(STEP_REFUSAL);
          expect(
            refusalMessage(
              await write(
                `UPDATE public.legal_entity_receipt_sequences SET tenant_id = '${other.tenant}', legal_entity_id = '${other.entity}', next_number = 7 ${where}`,
              ),
              "23514",
            ),
          ).toBe(STEP_REFUSAL);
          expect(
            refusalMessage(
              await write(
                `DELETE FROM public.legal_entity_receipt_sequences ${where}`,
              ),
              "23514",
            ),
          ).toBe("receipt_sequence_immutable");
          expect(
            refusalMessage(
              await write("TRUNCATE public.legal_entity_receipt_sequences"),
              "23514",
            ),
          ).toBe("receipt_sequence_immutable");
        }));

      it("leaves UPDATE of next_number to the table's owner and tenant_guard alone", () =>
        inTx(db, async () => {
          await role(db, null);

          const holders = readRows(
            (
              await db.query(
                `SELECT pg_catalog.pg_get_userbyid(c.relowner) AS holder
                 FROM pg_catalog.pg_class c
                WHERE c.oid = 'public.legal_entity_receipt_sequences'::regclass
               UNION
               SELECT pg_catalog.pg_get_userbyid(acl.grantee)
                 FROM pg_catalog.pg_class c, pg_catalog.aclexplode(c.relacl) acl
                WHERE c.oid = 'public.legal_entity_receipt_sequences'::regclass
                  AND acl.privilege_type = 'UPDATE'
               UNION
               SELECT pg_catalog.pg_get_userbyid(acl.grantee)
                 FROM pg_catalog.pg_attribute a, pg_catalog.aclexplode(a.attacl) acl
                WHERE a.attrelid = 'public.legal_entity_receipt_sequences'::regclass
                  AND a.attname = 'next_number'
                  AND acl.privilege_type = 'UPDATE'
                ORDER BY 1`,
              )
            ).rows,
          ).map((r) => readText(r.holder));

          expect(
            holders,
            "every role that can move the counter is exercised below",
          ).toEqual(UPDATERS.map((u) => u.role));
        }));

      it.each(UPDATERS)(
        "as $role, refuses next_number + 2 and + 1000 (23514), accepts + 1, and still refuses the same value, a lower value and a delete ($deleteCode)",
        ({ role: who, deleteCode, deleteMessage }) =>
          inTx(db, async () => {
            const side = await seedTenant(db, `receipts-${who}`);
            await sequence(side, 41);
            await enterAs(db, who, side.tenant);
            const key = [side.tenant, side.entity];

            const set = (value: string) =>
              attempt(
                db,
                `UPDATE public.legal_entity_receipt_sequences SET next_number = ${value}
                  WHERE tenant_id = $1 AND legal_entity_id = $2 RETURNING next_number`,
                key,
              );

            expect(refusalMessage(await set("next_number + 2"), "23514")).toBe(
              STEP_REFUSAL,
            );
            expect(
              refusalMessage(await set("next_number + 1000"), "23514"),
            ).toBe(STEP_REFUSAL);
            accepted(
              await set("next_number + 1"),
              `control: ${who} advancing the receipt number by one`,
              { next_number: "42" },
            );
            expect(refusalMessage(await set("next_number"), "23514")).toBe(
              STEP_REFUSAL,
            );
            expect(refusalMessage(await set("next_number - 1"), "23514")).toBe(
              STEP_REFUSAL,
            );
            expect(
              refusalMessage(
                await attempt(
                  db,
                  "DELETE FROM public.legal_entity_receipt_sequences WHERE tenant_id = $1 AND legal_entity_id = $2",
                  key,
                ),
                deleteCode,
              ),
            ).toBe(deleteMessage);
            await role(db, null);
            expect(
              (
                await db.query(
                  "SELECT next_number FROM public.legal_entity_receipt_sequences WHERE tenant_id = $1 AND legal_entity_id = $2",
                  key,
                )
              ).rows,
              "only the step of one moved the counter",
            ).toEqual([{ next_number: "42" }]);
          }),
      );

      it("approve and post still takes the entity's next number, from a counter that starts above one, and moves it by one", () =>
        inTx(db, async () => {
          const fx = await seedTwoTenants(db);
          const finance = await staff(db, fx.A, "finance");
          await role(db, null);
          await db.query(
            "UPDATE public.legal_entities SET tax_id = '98-7654321' WHERE id = $1",
            [fx.A.entity],
          );
          await db.query(
            `INSERT INTO public.legal_entity_receipt_sequences (tenant_id, legal_entity_id, next_number)
             VALUES ($1, $2, 41), ($3, $4, 41)`,
            [fx.A.tenant, fx.A.entity, fx.B.tenant, fx.B.entity],
          );

          const intake = await giftIntake(db, fx.A, {
            lines: [{ amount: 4150 }],
          });

          await pay(db, intake);
          const gift = await giftOf(db, intake.donationId);
          const giftId = readRowId(gift);
          await role(db, null);

          const revision = readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                  [giftId],
                )
              ).rows[0],
            ).updated_at,
          );

          const posted = outcomeOf(
            await asCaller(
              db,
              finance,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                giftId,
                revision,
                randomUUID(),
                "Posting to check the receipt counter",
              ],
            ),
          );

          expect(posted).toMatchObject({
            receipt_eligibility: "eligible",
            receipt_number: 41,
            duplicate: false,
          });

          await role(db, null);
          expect(
            (
              await db.query(
                "SELECT receipt_number FROM public.gift_receipt_facts WHERE id = $1",
                [posted.receipt_fact_id],
              )
            ).rows,
          ).toEqual([{ receipt_number: "41" }]);
          expect(
            (
              await db.query(
                `SELECT tenant_id, next_number FROM public.legal_entity_receipt_sequences
                  WHERE tenant_id = ANY($1::uuid[]) ORDER BY tenant_id = $2 DESC`,
                [[fx.A.tenant, fx.B.tenant], fx.A.tenant],
              )
            ).rows,
            "the posting organization's counter moved by one and the other organization's did not",
          ).toEqual([
            { tenant_id: fx.A.tenant, next_number: "42" },
            { tenant_id: fx.B.tenant, next_number: "41" },
          ]);
        }));
    });

    describe("private.gift_receipt_facts_insert_guard", () => {
      const fact = (
        side: Tenant,
        gift: string,
        overrides: {
          reason?: string;
          lines?: unknown;
          receiptNumber?: number;
        } = {},
      ) =>
        attempt(
          db,
          `INSERT INTO public.gift_receipt_facts
             (tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version,
              fact_reason, donor_legal_name, issuer_legal_name, issuer_country_code, issuer_tax_id,
              currency, gift_date, total_amount_cents, tax_deductible_amount_cents, lines_snapshot)
           VALUES ($1, $2, $3, $4, $5, 1, $6, 'Pat Donor', 'Guard Entity Inc.', 'US', '12-3456789',
                   'usd', current_date, 2500, 2500, $7::jsonb)
           RETURNING id`,
          [
            side.tenant,
            gift,
            side.entity,
            side.donor,
            overrides.receiptNumber ?? 1,
            overrides.reason ?? "initial",
            JSON.stringify(
              overrides.lines ?? [{ line_number: 1, amount_cents: 2500 }],
            ),
          ],
        );

      it("accepts initial facts for an eligible gift and refuses a non-initial reason, a memo or non-object line, and an ineligible gift", () =>
        inTx(db, async () => {
          const side = await seedTenant(db, "receipt-facts");

          const eligible = await insertPostedGift(db, side, {
            amount: 2500,
            lines: [{ amount: 2500 }],
          });

          const ineligible = await insertPostedGift(db, side, {
            amount: 2500,
            eligibility: "issuer_tax_id_missing",
            lines: [{ amount: 2500 }],
          });

          await role(db, null);

          expect(
            refusalMessage(
              await fact(side, eligible, { reason: "correction" }),
              "23514",
            ),
          ).toBe("receipt_fact_initial_reason_required");
          expect(
            refusalMessage(
              await fact(side, eligible, {
                lines: [
                  { line_number: 1, amount_cents: 2500, memo: "In memory of" },
                ],
              }),
              "23514",
            ),
          ).toBe("receipt_fact_memo_forbidden");
          expect(
            refusalMessage(
              await fact(side, eligible, { lines: ["line 1"] }),
              "23514",
            ),
          ).toBe("receipt_fact_memo_forbidden");
          expect(refusalMessage(await fact(side, ineligible), "23514")).toBe(
            "receipt_fact_ineligible_gift",
          );
          accepted(
            await fact(side, eligible),
            "control: initial facts for an eligible posted gift",
          );
        }));
    });

    describe("private.donation_intake_requests_sealed", () => {
      it("accepts a new intake request key and refuses changing, deleting or truncating one", () =>
        inTx(db, async () => {
          const side = await seedTenant(db, "intake");
          const donation = await legacyDonation(side);
          const key = hex64();
          await role(db, null);
          accepted(
            await attempt(
              db,
              `INSERT INTO public.donation_intake_requests (tenant_id, key_digest, request_digest, donation_id)
               VALUES ($1, $2, $3, $4) RETURNING key_digest`,
              [side.tenant, key, hex64(), donation],
            ),
            "control: recording a new intake request key",
          );
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          const where = [side.tenant, key];
          expect(
            refusalMessage(
              await attempt(
                db,
                "UPDATE public.donation_intake_requests SET request_digest = $3 WHERE tenant_id = $1 AND key_digest = $2",
                [...where, hex64()],
              ),
              "23514",
            ),
          ).toBe("donation_intake_request_sealed");
          expect(
            refusalMessage(
              await attempt(
                db,
                "DELETE FROM public.donation_intake_requests WHERE tenant_id = $1 AND key_digest = $2",
                where,
              ),
              "23514",
            ),
          ).toBe("donation_intake_request_sealed");
          expect(
            refusalMessage(
              await attempt(db, "TRUNCATE public.donation_intake_requests"),
              "23514",
            ),
          ).toBe("donation_intake_request_sealed");
        }));
    });

    describe("private.enforce_stripe_connect_events_monotonic_attempts", () => {
      it("accepts keeping or raising process_attempts and refuses lowering it", () =>
        inTx(db, async () => {
          await role(db, null);

          const id = readRowId(
            (
              await db.query(
                `INSERT INTO public.stripe_connect_events
                 (stripe_event_id, event_type, livemode, event_created_at, payload_sha256, raw_payload,
                  processing_status, process_attempts)
               VALUES ($1, 'account.updated', false, now(), $2, '{}'::jsonb, 'ignored', 3)
               RETURNING id`,
                [`evt_guard_${randomUUID().replaceAll("-", "")}`, hex64()],
              )
            ).rows[0],
          );

          const setAttempts = (n: number) =>
            attempt(
              db,
              "UPDATE public.stripe_connect_events SET process_attempts = $2 WHERE id = $1 RETURNING process_attempts",
              [id, n],
            );

          accepted(await setAttempts(3), "control: rewriting the same count");
          accepted(await setAttempts(4), "control: counting one more attempt", {
            process_attempts: 4,
          });
          expect(refusalMessage(await setAttempts(2), "23514")).toBe(
            "stripe_connect_events.process_attempts cannot decrease (old=4, new=2)",
          );
        }));
    });
  },
);
