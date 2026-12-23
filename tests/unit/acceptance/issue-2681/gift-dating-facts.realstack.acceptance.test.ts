import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  US_GIFT_DATING_POLICY,
  resolveGiftDating,
} from "../../../../packages/api/src/receipts/gift-dating";
import type { GiftDatingInput } from "../../../../packages/api/src/receipts/gift-dating";
import {
  SETTLEMENT_CASES,
  SOURCE_DATE_CASES,
} from "../../packages/api/receipts/gift-dating-cases";
import { giftRow, setupPostingSuite } from "../issue-2686/wp13-3-harness";
import { readRow, readRows, readStagedGift, readText } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import { unwindGiftDateAtPayment } from "./wp8a-p2r1a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const NEW_YORK = "America/New_York";
const NEW_YEARS_EVE = SETTLEMENT_CASES[0];

const FACT_SQL = `
  SELECT f.revision, f.supersedes_dating_fact_id, f.gift_method, f.delivery_basis,
         f.policy_identity, f.policy_version, f.policy_digest, f.time_zone,
         pg_catalog.to_char(f.settlement_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS settlement_at,
         f.evidence_ref, f.gift_date::text AS gift_date, f.tax_year,
         f.corrected_by_user_id, f.correction_reason,
         f.gift_date = p.gift_date AS as_posted
    FROM public.contribution_dating_facts AS f
    JOIN public.posted_gifts AS p ON p.tenant_id = f.tenant_id AND p.id = f.posted_gift_id`;

function expectedFact(
  input: GiftDatingInput,
  gift_method: string | null,
  settlement_at: string | null,
) {
  const dating = resolveGiftDating(input);

  if (dating.status === "blocked") {
    throw new Error(
      `the resolver blocked a posted gift: ${dating.reason_code}`,
    );
  }

  const { policy, time_zone, evidence_ref } = dating.source_pins;

  return {
    revision: 1,
    supersedes_dating_fact_id: null,
    gift_method,
    delivery_basis: dating.delivery_basis,
    policy_identity: policy?.identity ?? null,
    policy_version: policy?.version ?? null,
    policy_digest: policy?.digest ?? null,
    time_zone,
    settlement_at,
    evidence_ref,
    gift_date: dating.gift_date,
    tax_year: dating.tax_year,
    corrected_by_user_id: null,
    correction_reason: null,
    as_posted: true,
  };
}

describe.skipIf(!ADMIN_URL)(
  "AL-573: a posted online gift stores how its date was decided (real stack, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in AL-573 dating test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function world() {
      const { A, B } = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = ANY($1)",
        [[A.entity, B.entity]],
      );

      return { A, B, admin: await staff(db, A, "admin") };
    }

    async function setZone(entity: string, zone: string | null) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_time_zone = $2 WHERE id = $1",
        [entity, zone],
      );
    }

    async function paidGift(
      side: Side,
      settledAt: string,
      methodTypes: string[] | null = ["card"],
    ) {
      const last = `Giver${randomUUID().slice(0, 8)}`;
      const email = `${randomUUID()}@example.test`;
      await existingDonor(db, side, { name: `Ada ${last}`, email });

      const intake = await giftIntake(db, side, {
        lines: [{ amount: 12_500 }],
        contact: { email, first: "Ada", last },
      });

      const pi = `pi_${randomUUID().replaceAll("-", "")}`;
      await recordReference(db, intake.donationId, pi);

      const event = await storeEvent(db, side, {
        pi,
        amount: intake.amount,
        created: Date.parse(settledAt) / 1000,
        payload: (payload) => {
          const data = readRow(payload.data);

          return methodTypes === null
            ? payload
            : {
                ...payload,
                data: {
                  ...data,
                  object: {
                    ...readRow(data.object),
                    payment_method_types: methodTypes,
                  },
                },
              };
        },
      });

      await work(db, event.id);

      return {
        staged: readStagedGift(await giftOf(db, intake.donationId)).id,
        eventId: event.stripeEventId,
      };
    }

    async function approve(who: Staff, stagedId: string) {
      await role(db, null);

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
              [stagedId],
            )
          ).rows[0],
        ).rev,
      );

      return await asCaller(
        db,
        who,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
        [who.tenant, stagedId, revision, randomUUID(), "Post after review"],
      );
    }

    async function posted(who: Staff, side: Side) {
      const gift = await paidGift(side, NEW_YEARS_EVE.settled_at);
      const approval = await approve(who, gift.staged);
      expect(approval.ok, approval.message).toBe(true);

      return gift;
    }

    async function factsOf(stagedId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `${FACT_SQL} WHERE p.staged_gift_id = $1 ORDER BY f.revision`,
            [stagedId],
          )
        ).rows,
      );
    }

    it.each(SETTLEMENT_CASES)(
      "stores what the resolver answers: $name",
      (example) =>
        inTx(db, async () => {
          const w = await world();
          await setZone(w.A.entity, example.time_zone);
          const gift = await paidGift(w.A, example.settled_at);
          const approval = await approve(w.admin, gift.staged);
          expect(approval.ok, approval.message).toBe(true);

          const [fact, ...others] = await factsOf(gift.staged);
          expect(others).toEqual([]);
          expect(fact).toMatchObject({
            gift_date: example.gift_date,
            tax_year: example.tax_year,
            delivery_basis: "settlement",
          });
          expect(fact).toEqual(
            expectedFact(
              {
                origin: "core",
                issuer_country_code: "US",
                issuer_tax_time_zone: example.time_zone,
                gift_method: "card",
                settlement: { at: example.settled_at, ref: gift.eventId },
              },
              "card",
              example.settled_at,
            ),
          );
        }),
    );

    it.each([
      [["card"], "card"],
      [["us_bank_account"], "ach"],
      [["card", "link"], null],
      [["cashapp"], null],
      [null, null],
    ] as const)(
      "a payment whose event names %j has gift method %s and still posts",
      (types, method) =>
        inTx(db, async () => {
          const w = await world();
          await setZone(w.A.entity, NEW_YORK);

          const gift = await paidGift(
            w.A,
            NEW_YEARS_EVE.settled_at,
            types && [...types],
          );

          const approval = await approve(w.admin, gift.staged);
          expect(approval.ok, approval.message).toBe(true);
          await expect(factsOf(gift.staged)).resolves.toMatchObject([
            {
              gift_method: method,
              delivery_basis: "settlement",
              gift_date: "2025-12-31",
              tax_year: 2025,
            },
          ]);
        }),
    );

    it.each([
      [{ payment_method_types: ["card"] }, "card"],
      [{ payment_settings: { payment_method_types: ["card"] } }, "card"],
      [
        { payment_settings: { payment_method_types: ["us_bank_account"] } },
        "ach",
      ],
      [{ payment_settings: { payment_method_types: null } }, null],
      [{}, null],
    ])("reads the gift method of %j as %s", async (object, method) => {
      await role(db, null);
      await expect(
        db.query(
          "SELECT private.provider_gift_method($1::jsonb) AS gift_method",
          [JSON.stringify(object)],
        ),
      ).resolves.toMatchObject({ rows: [{ gift_method: method }] });
    });

    it("automatic posting stores the fact too, and a later zone change alters nothing", () =>
      inTx(db, async () => {
        const w = await world();
        await setZone(w.A.entity, NEW_YORK);
        outcomeOf(
          await asCaller(
            db,
            w.admin,
            "SELECT public.set_auto_posting_enabled($1, true, 'Configure the posting lane') AS r",
            [w.A.tenant],
          ),
        );

        const gift = await paidGift(w.A, NEW_YEARS_EVE.settled_at);
        await db.query(
          "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
        );
        await role(db, "service_role");

        const answer = await attempt(
          db,
          "SELECT public.auto_post_staged_gift($1::uuid) AS r",
          [gift.staged],
        );

        expect(outcomeOf(answer)).toMatchObject({ outcome: "posted" });
        const stored = await factsOf(gift.staged);
        expect(stored).toMatchObject([
          { gift_date: "2025-12-31", time_zone: NEW_YORK },
        ]);

        await setZone(w.A.entity, "Pacific/Kiritimati");
        await expect(factsOf(gift.staged)).resolves.toEqual(stored);
      }));

    it("tells blocked from not recorded: an undatable gift is not posted and says why, a gift posted before the facts has no row", () =>
      inTx(db, async () => {
        const w = await world();
        await setZone(w.A.entity, null);
        const waiting = await paidGift(w.A, NEW_YEARS_EVE.settled_at);
        await expect(approve(w.admin, waiting.staged)).resolves.toMatchObject({
          ok: false,
          message: "staged_gift_issuer_tax_time_zone_missing",
        });

        await setZone(w.A.entity, NEW_YORK);
        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_record_dating_fact",
        );
        const early = await posted(w.admin, w.A);
        await setZone(w.A.entity, null);
        const blocked = await paidGift(w.A, NEW_YEARS_EVE.settled_at);

        await role(db, null);

        const states = await db.query(
          `SELECT s.id, p.id IS NOT NULL AS posted, s.gift_date IS NOT NULL AS dated,
                  f.id IS NOT NULL AS recorded
             FROM public.staged_gifts AS s
             LEFT JOIN public.posted_gifts AS p ON p.staged_gift_id = s.id
             LEFT JOIN public.contribution_dating_facts AS f ON f.posted_gift_id = p.id
            WHERE s.id = ANY($1)`,
          [[early.staged, blocked.staged]],
        );

        expect(readRows(states.rows)).toEqual(
          expect.arrayContaining([
            { id: early.staged, posted: true, dated: true, recorded: false },
            {
              id: blocked.staged,
              posted: false,
              dated: false,
              recorded: false,
            },
          ]),
        );
      }));

    it("never stops a gift: under the posting rules from before the tax time zone it still posts, and reads as not recorded", () =>
      inTx(db, async () => {
        const w = await world();
        await setZone(w.A.entity, NEW_YORK);
        const gift = await paidGift(w.A, NEW_YEARS_EVE.settled_at);
        await role(db, null);
        await unwindGiftDateAtPayment(db);

        const approval = await approve(w.admin, gift.staged);
        expect(approval.ok, approval.message).toBe(true);
        await expect(factsOf(gift.staged)).resolves.toEqual([]);
      }));

    it("writes the fact in the gift's own transaction: when the fact cannot be stored, the gift is not posted", () =>
      inTx(db, async () => {
        const w = await world();
        await setZone(w.A.entity, NEW_YORK);
        const gift = await paidGift(w.A, NEW_YEARS_EVE.settled_at);
        await role(db, null);
        await db.query(
          "ALTER TABLE public.contribution_dating_facts ADD CONSTRAINT refuse_all CHECK (false) NOT VALID",
        );
        expect((await approve(w.admin, gift.staged)).ok).toBe(false);
        await role(db, null);
        await expect(
          db.query(
            "SELECT 1 FROM public.posted_gifts WHERE staged_gift_id = $1",
            [gift.staged],
          ),
        ).resolves.toMatchObject({ rowCount: 0 });
      }));

    describe("the chain of revisions", () => {
      const CORRECTION = {
        revision: 2,
        delivery_basis: "settlement",
        corrected_by_user_id: randomUUID(),
        corrected_by_assignment_id: randomUUID(),
        correction_reason: "The office's time zone was set wrongly",
      };

      async function headOf(stagedId: string) {
        await role(db, null);

        const head = await db.query(
          `SELECT f.id, f.posted_gift_id FROM public.contribution_dating_facts AS f
             JOIN public.posted_gifts AS p ON p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1 ORDER BY f.revision DESC LIMIT 1`,
          [stagedId],
        );

        const row = readRow(head.rows[0]);

        return { id: readText(row.id), gift: readText(row.posted_gift_id) };
      }

      const append = async (from: string, change: JsonObject) => {
        await role(db, null);

        return await attempt(
          db,
          `INSERT INTO public.contribution_dating_facts
           SELECT (pg_catalog.jsonb_populate_record(f, $2::jsonb)).*
             FROM public.contribution_dating_facts AS f WHERE f.id = $1
           RETURNING id::text AS id`,
          [
            from,
            JSON.stringify({
              id: randomUUID(),
              idempotency_key: randomUUID(),
              supersedes_dating_fact_id: from,
              ...change,
            }),
          ],
        );
      };

      async function chain() {
        const w = await world();
        await setZone(w.A.entity, NEW_YORK);
        const gift = await posted(w.admin, w.A);

        return { w, gift, first: await headOf(gift.staged) };
      }

      it("takes one successor for each revision, and a second one from the same revision is refused", () =>
        inTx(db, async () => {
          const { gift, first } = await chain();

          const second = await append(first.id, {
            ...CORRECTION,
            time_zone: "Pacific/Kiritimati",
            gift_date: "2026-01-01",
            tax_year: 2026,
          });

          expect(second.ok, second.message).toBe(true);
          await expect(append(first.id, CORRECTION)).resolves.toMatchObject({
            ok: false,
            code: "23505",
          });

          const third = await append((await headOf(gift.staged)).id, {
            ...CORRECTION,
            revision: 3,
          });

          expect(third.ok, third.message).toBe(true);
          await expect(factsOf(gift.staged)).resolves.toMatchObject([
            { revision: 1 },
            { revision: 2 },
            { revision: 3 },
          ]);
        }));

      it("gives every revision its own digest, whatever digest the writer sends", () =>
        inTx(db, async () => {
          const { first } = await chain();
          await append(first.id, CORRECTION);

          const digests = await db.query(
            `SELECT count(DISTINCT source_digest)::int AS digests
               FROM public.contribution_dating_facts WHERE posted_gift_id = $1`,
            [first.gift],
          );

          expect(digests.rows).toEqual([{ digests: 2 }]);
        }));

      it.each([
        ["skips a revision", { revision: 3 }],
        ["repeats the first revision", { revision: 1 }],
        ["follows nothing", { supersedes_dating_fact_id: null }],
        ["changes the tender", { gift_method: "ach" }],
        ["names no person", { corrected_by_user_id: null }],
        ["gives no reason", { correction_reason: null }],
        ["has a tax year that is not the date's", { tax_year: 2024 }],
        ["names another issuer", { legal_entity_id: randomUUID() }],
        [
          "dates a card by postmark",
          { delivery_basis: "postmark", settlement_at: null },
        ],
        ["settles without a payment time", { settlement_at: null }],
        ["names no rule", { policy_identity: null }],
        ["names no time zone", { time_zone: null }],
      ])("refuses a successor that %s", (_what, change) =>
        inTx(db, async () => {
          const { first } = await chain();
          const refused = await append(first.id, { ...CORRECTION, ...change });
          expect(refused.ok).toBe(false);
          expect(refused.code).toMatch(/^23/u);
        }),
      );

      it("refuses a successor to another gift's fact", () =>
        inTx(db, async () => {
          const { w, first } = await chain();
          const other = await headOf((await posted(w.admin, w.A)).staged);
          await expect(
            append(first.id, {
              ...CORRECTION,
              supersedes_dating_fact_id: other.id,
            }),
          ).resolves.toMatchObject({ ok: false, code: "23514" });
        }));

      async function appendToManualGift(
        first: { id: string; gift: string },
        change: JsonObject,
      ) {
        await role(db, null);

        const manual = await db.query(
          `INSERT INTO public.posted_gifts (tenant_id, source_occurrence_key, posting_kind, donor_id,
             legal_entity_id, amount, currency, gift_date, receipt_eligibility, posted_by_mode)
           SELECT tenant_id, $2, 'manual', donor_id, legal_entity_id, amount, currency,
                  '2025-12-30', 'eligible', 'human'
             FROM public.posted_gifts WHERE id = $1 RETURNING id::text AS id`,
          [first.gift, `manual:${randomUUID()}`],
        );

        return await append(first.id, {
          supersedes_dating_fact_id: null,
          posted_gift_id: readText(readRow(manual.rows[0]).id),
          settlement_at: null,
          evidence_ref: "scan-1",
          gift_date: "2025-12-30",
          tax_year: 2025,
          ...change,
        });
      }

      it.each([
        ["check", "postmark"],
        ["check", "mailing_attestation"],
        ["check", "received"],
        ["church_remittance", "postmark"],
        ["cash", "received"],
        ["in_kind", "received"],
        ["securities", "received"],
        ["securities", "postmark"],
        ["securities", "settlement"],
      ])("has room for a %s gift dated by %s", (gift_method, delivery_basis) =>
        inTx(db, async () => {
          const { first } = await chain();

          const stored = await appendToManualGift(first, {
            gift_method,
            delivery_basis,
            settlement_at:
              delivery_basis === "settlement" ? "2025-12-30T15:00:00Z" : null,
          });

          expect(stored.ok, stored.message).toBe(true);
        }),
      );

      const SOURCE_RECORDED = {
        delivery_basis: "source_recorded",
        policy_identity: null,
        policy_version: null,
        policy_digest: null,
        time_zone: null,
      };

      it.each([
        [
          "an unknown method",
          { ...SOURCE_RECORDED, gift_method: "bitcoin" },
          "contribution_dating_facts_gift_method_check",
        ],
        [
          "an unknown basis",
          { gift_method: "check", delivery_basis: "written_date" },
          "contribution_dating_facts_delivery_basis_check",
        ],
      ])("has no room for %s", (_what, change, constraint) =>
        inTx(db, async () => {
          const { first } = await chain();

          const refused = await appendToManualGift(first, change);
          expect(refused).toMatchObject({ ok: false, code: "23514" });
          expect(refused.message).toContain(constraint);
        }),
      );

      it("refuses every change, also by the table's owner", () =>
        inTx(db, async () => {
          const { first } = await chain();

          for (const sql of [
            "UPDATE public.contribution_dating_facts SET gift_date = gift_date WHERE id = $1",
            "DELETE FROM public.contribution_dating_facts WHERE id = $1",
          ]) {
            await role(db, null);
            await expect(attempt(db, sql, [first.id])).resolves.toMatchObject({
              ok: false,
              code: "23514",
              message: "posted_fact_immutable",
            });
          }

          await expect(
            attempt(db, "TRUNCATE public.contribution_dating_facts", []),
          ).resolves.toMatchObject({ ok: false });
        }));

      it("gives no request role a write, shows signed-in people nothing, and keeps tenant_guard inside its own organization", () =>
        inTx(db, async () => {
          const { w, first } = await chain();
          const table = "public.contribution_dating_facts";

          for (const name of ["service_role", "tenant_guard"]) {
            for (const sql of [
              `INSERT INTO ${table} DEFAULT VALUES`,
              `UPDATE ${table} SET tax_year = 2020`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table}`,
            ]) {
              await enterAs(db, name, w.A.tenant);
              await expect(attempt(db, sql, [])).resolves.toMatchObject({
                ok: false,
                code: "42501",
              });
            }
          }

          await expect(
            asCaller(db, w.admin, `SELECT id FROM ${table}`, []),
          ).resolves.toMatchObject({ ok: false, code: "42501" });

          const read = `SELECT id::text AS id FROM ${table} WHERE posted_gift_id = $1`;
          await enterAs(db, "tenant_guard", w.A.tenant);
          await expect(attempt(db, read, [first.gift])).resolves.toMatchObject({
            ok: true,
            rows: [{ id: first.id }],
          });
          await enterAs(db, "tenant_guard", w.B.tenant);
          await expect(attempt(db, read, [first.gift])).resolves.toMatchObject({
            ok: true,
            rows: [],
          });
          await role(db, null);
        }));
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-573: an imported gift stores that its date is the source's own (real stack)",
  () => {
    const { db, fresh, importFile } = setupPostingSuite();

    it("claims no rule, time zone or tender, also when the issuer has no time zone", async () => {
      const { w, targets } = await fresh();

      const files = SOURCE_DATE_CASES.map((example, index) =>
        giftRow("legacy_crm", `al573-${index}`, targets, {
          date: example.source_date,
        }),
      );

      const sealed = await importFile(w.A.admin, "legacy_crm", files);
      await db.query("RESET ROLE");

      const stored = await db.query(
        `${FACT_SQL} WHERE p.import_batch_id = $1 ORDER BY p.source_occurrence_key`,
        [sealed.batchId],
      );

      expect(readRows(stored.rows)).toEqual(
        SOURCE_DATE_CASES.map((example, index) =>
          expectedFact(
            {
              origin: "recorded_outside_asym",
              source: {
                date: example.source_date,
                ref: `legacy_crm:al573-${index}`,
              },
            },
            null,
            null,
          ),
        ),
      );
      expect(stored.rows.map((fact) => readRow(fact).tax_year)).toEqual(
        SOURCE_DATE_CASES.map((example) => example.tax_year),
      );
    });

    it("the database names the same rule set as the code", async () => {
      await db.query("RESET ROLE");

      const source = await db.query(
        "SELECT pg_catalog.pg_get_functiondef('private.posted_gifts_record_dating_fact()'::regprocedure) AS body",
      );

      expect(readText(readRow(source.rows[0]).body)).toContain(
        US_GIFT_DATING_POLICY.digest,
      );
    });
  },
);
