import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  existingDonor,
  giftOf,
  holdsOf,
  inTx,
  outcomeOf,
  reasons,
  role,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";
import {
  CORE_DONOR_NAME,
  actorOf,
  answer,
  giver,
  settledDonor,
  world,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import type {
  Giver,
  Side,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import {
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const TAX_ID = "99-0011223";

describe.skipIf(!ADMIN_URL)(
  "AL-2681: signed-in unlinked checkout collects legal name and auto-post guards missing donor legal name (real stack, single session, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in AL-2681 acceptance test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function asService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const res = await attempt(db, sql, params);
      await role(db, null);

      return res;
    }

    async function enableAutoPost(admin: Staff) {
      return outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, true, 'Enable auto-posting for AL-2681') AS r",
          [admin.tenant],
        ),
      );
    }

    async function signedInConfig(
      anchor: { fund: string } | { missionary: string },
      who: Giver,
      sourceSite: string | null = null,
    ) {
      const target =
        "fund" in anchor
          ? { fund_id: anchor.fund }
          : { missionary_id: anchor.missionary };

      const sql =
        "fund" in anchor
          ? "SELECT public.signed_in_gift_for_fund($1::uuid, 'config', $2::jsonb) AS r"
          : "SELECT public.signed_in_gift_for_worker($1::uuid, 'config', $2::jsonb) AS r";

      const id = "fund" in anchor ? anchor.fund : anchor.missionary;

      return answer(
        await asService(sql, [
          id,
          JSON.stringify({
            host: CORE_DONOR_NAME,
            actor: actorOf(who),
            targets: [target],
            source_site: sourceSite,
          }),
        ]),
      );
    }

    async function signedInBegin(
      side: Side,
      who: Giver,
      options: {
        contact: {
          email: string;
          first_name?: string | null;
          last_name?: string | null;
        };
        amount?: number;
        isAnonymous?: boolean;
      },
    ) {
      const amount = options.amount ?? 5000;

      const req = {
        host: CORE_DONOR_NAME,
        key: randomUUID(),
        lines: [{ fund_id: side.fund, amount }],
        fee_cover: 0,
        payment_method: "card",
        is_anonymous: options.isAnonymous ?? false,
        source_code: null,
        contact: {
          email: options.contact.email,
          first_name: options.contact.first_name ?? null,
          last_name: options.contact.last_name ?? null,
          address: null,
        },
        actor: actorOf(who),
        source_site: null,
        address: "203.0.113.7",
      };

      return answer(
        await asService(
          "SELECT public.signed_in_gift_for_fund($1::uuid, 'begin', $2::jsonb) AS r",
          [side.fund, JSON.stringify(req)],
        ),
      );
    }

    async function linkDonorToLogin(
      side: Side,
      userId: string,
      donorName: string | null,
      email: string,
    ) {
      const donorId = await existingDonor(db, side, {
        name: donorName ?? "Placeholder",
        email,
      });

      await role(db, null);

      if (donorName === null || donorName.trim() === "") {
        await db.query("UPDATE public.donors SET name = $2 WHERE id = $1", [
          donorId,
          donorName,
        ]);
      }

      const partyId = readText(
        readRow(
          (
            await db.query("SELECT party_id FROM public.donors WHERE id = $1", [
              donorId,
            ])
          ).rows[0],
        ).party_id,
      );

      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'account_claim')`,
        [side.tenant, userId, partyId],
      );

      return { donorId, partyId };
    }

    async function autoPost(stagedGiftId: string) {
      return outcomeOf(
        await asService("SELECT public.auto_post_staged_gift($1::uuid) AS r", [
          stagedGiftId,
        ]),
      );
    }

    async function dueAutoPost() {
      const listed = await asService(
        "SELECT d.id FROM public.money_due_work(NULL) AS d WHERE d.kind = 'auto_post'",
        [],
      );

      if (!listed.ok) {
        throw new Error(
          `money_due_work refused: ${listed.code} ${listed.message}`,
        );
      }

      return listed.rows.map((r) => readRowId(r));
    }

    async function postedAndFacts(stagedGiftId: string) {
      await role(db, null);

      const posted = readRows(
        (
          await db.query(
            `SELECT id, donor_id, receipt_eligibility, receipt_ineligibility_reason
             FROM public.posted_gifts
            WHERE staged_gift_id = $1`,
            [stagedGiftId],
          )
        ).rows,
      );

      const facts = readRows(
        (
          await db.query(
            `SELECT f.id, f.receipt_number, f.donor_legal_name
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gifts AS p ON p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1`,
            [stagedGiftId],
          )
        ).rows,
      );

      return { posted, facts };
    }

    it("config reports needs_legal_name strictly from the login's own linked donor row without enumerating unclaimed donors", () =>
      inTx(db, async () => {
        const w = await world(db);

        const freshUnlinked = await giver(db, [w.A, w.B]);
        await expect(
          signedInConfig({ fund: w.A.fund }, freshUnlinked),
        ).resolves.toEqual({
          connected_account_id: w.A.account,
          way_back_host: null,
          recipient_name: "R1a fund",
          needs_legal_name: true,
          fund_terms: [],
          card_fee: { choice: "optional_opt_out", rate_bps: 290 },
        });
        await expect(
          signedInConfig({ missionary: w.workerA }, freshUnlinked),
        ).resolves.toEqual({
          connected_account_id: w.A.account,
          way_back_host: null,
          recipient_name: "Field partner",
          needs_legal_name: true,
          fund_terms: [],
          card_fee: { choice: "optional_opt_out", rate_bps: 290 },
        });

        const unclaimedEmail = uniqueEmail("unclaimed-unlinked");
        await existingDonor(db, w.A, {
          name: "Ada Lovelace",
          email: unclaimedEmail,
        });

        const unlinkedMatchingEmail = await giver(db, [w.A], [], {
          email: unclaimedEmail,
        });

        const unclaimedConfig = await signedInConfig(
          { fund: w.A.fund },
          unlinkedMatchingEmail,
        );

        expect(unclaimedConfig).toEqual({
          connected_account_id: w.A.account,
          way_back_host: null,
          recipient_name: "R1a fund",
          needs_legal_name: true,
          fund_terms: [],
          card_fee: { choice: "optional_opt_out", rate_bps: 290 },
        });
        expect(JSON.stringify(unclaimedConfig)).not.toContain("Ada");

        const linkedInAOnly = await giver(db, [w.A, w.B]);
        await linkDonorToLogin(
          w.A,
          linkedInAOnly.user,
          "Grace Hopper",
          linkedInAOnly.email,
        );
        await expect(
          signedInConfig({ fund: w.A.fund }, linkedInAOnly),
        ).resolves.toEqual({
          connected_account_id: w.A.account,
          way_back_host: null,
          recipient_name: "R1a fund",
          needs_legal_name: false,
          fund_terms: [],
          card_fee: { choice: "optional_opt_out", rate_bps: 290 },
        });
        await expect(
          signedInConfig({ fund: w.B.fund }, linkedInAOnly),
        ).resolves.toEqual({
          connected_account_id: w.B.account,
          way_back_host: null,
          recipient_name: "R1a fund",
          needs_legal_name: true,
          fund_terms: [],
          card_fee: { choice: "optional_opt_out", rate_bps: 290 },
        });

        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [w.A.entity, TAX_ID],
        );
        const adminA = await staff(db, w.A, "admin");
        await enableAutoPost(adminA);

        for (const blankName of [null, "   ", " \t\u00A0 "]) {
          const linkedUnnamed = await giver(db, [w.A]);

          const { donorId } = await linkDonorToLogin(
            w.A,
            linkedUnnamed.user,
            blankName,
            linkedUnnamed.email,
          );

          await expect(
            signedInConfig({ fund: w.A.fund }, linkedUnnamed),
            JSON.stringify(blankName),
          ).resolves.toMatchObject({ needs_legal_name: false });

          const begun = await signedInBegin(w.A, linkedUnnamed, {
            contact: { email: linkedUnnamed.email },
            amount: 3100,
            isAnonymous: false,
          });

          const settled = await settledDonor(db, w.A, begun);
          expect(settled.outcome).toBe("applied");
          expect(settled.donor).toBe(donorId);

          const staged = readStagedGift(
            await giftOf(db, readText(begun.donation_id)),
          );

          await expect(
            autoPost(staged.id),
            JSON.stringify(blankName),
          ).resolves.toMatchObject({
            outcome: "held",
            recorded: ["donor_legal_name_missing"],
            staged_gift_id: staged.id,
          });
          expect(
            reasons(await holdsOf(db, staged.id)),
            JSON.stringify(blankName),
          ).toEqual(["donor_legal_name_missing"]);
        }
      }));

    it("Case A: an unlinked signed-in giver matching an unclaimed named donor avoids a spurious name_mismatch hold and auto-posts eligible when supplying legal name", () =>
      inTx(db, async () => {
        const w = await world(db);
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [w.A.entity, TAX_ID],
        );
        const adminA = await staff(db, w.A, "admin");
        await enableAutoPost(adminA);

        const email = uniqueEmail("case-a-unlinked");

        const existingId = await existingDonor(db, w.A, {
          name: "Ada Lovelace",
          email,
        });

        const g = await giver(db, [w.A], [], { email });

        await expect(
          signedInConfig({ fund: w.A.fund }, g),
        ).resolves.toMatchObject({
          needs_legal_name: true,
        });

        const begun = await signedInBegin(w.A, g, {
          contact: { email, first_name: "Ada", last_name: "Lovelace" },
          amount: 4500,
        });

        const settled = await settledDonor(db, w.A, begun);
        expect(settled.outcome).toBe("applied");
        expect(settled.donor).toBe(existingId);

        const staged = readStagedGift(
          await giftOf(db, readText(begun.donation_id)),
        );

        expect(staged.donor_match_status).toBe("matched");
        await expect(holdsOf(db, staged.id)).resolves.toEqual([]);

        const posted = await autoPost(staged.id);
        expect(posted).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
          receipt_number: 1,
        });
        const result = await postedAndFacts(staged.id);
        expect(result.posted).toHaveLength(1);
        expect(result.facts).toEqual([
          expect.objectContaining({
            receipt_number: "1",
            donor_legal_name: "Ada Lovelace",
          }),
        ]);

        const mismatchedBegun = await signedInBegin(w.A, g, {
          contact: { email, first_name: "Grace", last_name: "Hopper" },
          amount: 4600,
        });

        await settledDonor(db, w.A, mismatchedBegun);

        const mismatchedStaged = readStagedGift(
          await giftOf(db, readText(mismatchedBegun.donation_id)),
        );

        expect(reasons(await holdsOf(db, mismatchedStaged.id))).toEqual([
          "name_mismatch",
        ]);
      }));

    it("Case B: a first-time unlinked signed-in giver supplying legal name populates donors.name and auto-posts eligible with an official receipt fact", () =>
      inTx(db, async () => {
        const w = await world(db);
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [w.A.entity, TAX_ID],
        );
        const adminA = await staff(db, w.A, "admin");
        await enableAutoPost(adminA);

        const g = await giver(db, [w.A]);
        await expect(
          signedInConfig({ fund: w.A.fund }, g),
        ).resolves.toMatchObject({
          needs_legal_name: true,
        });

        const begun = await signedInBegin(w.A, g, {
          contact: {
            email: g.email,
            first_name: "Grace",
            last_name: "Hopper",
          },
          amount: 7500,
        });

        const settled = await settledDonor(db, w.A, begun);
        expect(settled.outcome).toBe("applied");
        expect(settled.donor).not.toBeNull();

        await role(db, null);

        const donorRow = readRow(
          (
            await db.query("SELECT name FROM public.donors WHERE id = $1", [
              settled.donor,
            ])
          ).rows[0],
        );

        expect(donorRow.name).toBe("Grace Hopper");

        const staged = readStagedGift(
          await giftOf(db, readText(begun.donation_id)),
        );

        await expect(holdsOf(db, staged.id)).resolves.toEqual([]);

        const posted = await autoPost(staged.id);
        expect(posted).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
          receipt_number: 1,
        });
        const result = await postedAndFacts(staged.id);
        expect(result.posted).toHaveLength(1);
        expect(result.facts).toEqual([
          expect.objectContaining({
            receipt_number: "1",
            donor_legal_name: "Grace Hopper",
          }),
        ]);
      }));

    it("auto_post_staged_gift holds non-anonymous gifts with NULL or blank donors.name instead of permanently posting donor_legal_name_missing, lets staff supply name and post eligible, and still auto-posts anonymous gifts", () =>
      inTx(db, async () => {
        const w = await world(db);
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [w.A.entity, TAX_ID],
        );
        const adminA = await staff(db, w.A, "admin");
        const financeA = await staff(db, w.A, "finance");
        await enableAutoPost(adminA);

        for (const blankCase of [
          { label: "null name", storedName: null },
          { label: "spaces only", storedName: "   " },
          { label: "unicode whitespace", storedName: " \t\u00A0 " },
        ]) {
          const g = await giver(db, [w.A]);

          const begun = await signedInBegin(w.A, g, {
            contact: { email: g.email },
            amount: 3500,
            isAnonymous: false,
          });

          const settled = await settledDonor(db, w.A, begun);
          await role(db, null);

          if (blankCase.storedName !== null) {
            await db.query("UPDATE public.donors SET name = $2 WHERE id = $1", [
              settled.donor,
              blankCase.storedName,
            ]);
          }

          const staged = readStagedGift(
            await giftOf(db, readText(begun.donation_id)),
          );

          await expect(holdsOf(db, staged.id)).resolves.toEqual([]);

          const firstRun = await autoPost(staged.id);
          expect(firstRun, blankCase.label).toMatchObject({
            outcome: "held",
            recorded: ["donor_legal_name_missing"],
            staged_gift_id: staged.id,
          });

          const holds = await holdsOf(db, staged.id);
          expect(holds, blankCase.label).toHaveLength(1);
          expect(holds[0]).toMatchObject({
            reason: "donor_legal_name_missing",
            details: { donor_id: settled.donor },
            resolved_at: null,
          });
          await expect(postedAndFacts(staged.id)).resolves.toEqual({
            posted: [],
            facts: [],
          });
          await expect(dueAutoPost()).resolves.not.toContain(staged.id);

          await expect(autoPost(staged.id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });

          await role(db, null);
          await db.query(
            "UPDATE public.donors SET name = 'Clara Barton' WHERE id = $1",
            [settled.donor],
          );
          outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
              [
                financeA.tenant,
                readRow(holds[0]).id,
                "Donor legal name recorded before posting",
              ],
            ),
          );
          await role(db, null);

          const rev = readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                  [staged.id],
                )
              ).rows[0],
            ).updated_at,
          );

          const approved = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                financeA.tenant,
                staged.id,
                rev,
                randomUUID(),
                "Approved after donor legal name added",
              ],
            ),
          );

          expect(approved).toMatchObject({
            receipt_eligibility: "eligible",
          });
          const afterStaff = await postedAndFacts(staged.id);
          expect(afterStaff.facts).toEqual([
            expect.objectContaining({ donor_legal_name: "Clara Barton" }),
          ]);
        }

        const anonGiver = await giver(db, [w.A]);

        const anonBegun = await signedInBegin(w.A, anonGiver, {
          contact: { email: anonGiver.email },
          amount: 2500,
          isAnonymous: true,
        });

        await settledDonor(db, w.A, anonBegun);

        const anonStaged = readStagedGift(
          await giftOf(db, readText(anonBegun.donation_id)),
        );

        const anonPosted = await autoPost(anonStaged.id);
        expect(anonPosted).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "donor_legal_name_missing",
          receipt_fact_id: null,
          receipt_number: null,
        });
        await expect(holdsOf(db, anonStaged.id)).resolves.toEqual([]);
      }));

    it("rollback completes cleanly even when an immutable donor_legal_name_missing hold row exists", () =>
      inTx(db, async () => {
        const w = await world(db);
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [w.A.entity, TAX_ID],
        );
        const adminA = await staff(db, w.A, "admin");
        const financeA = await staff(db, w.A, "finance");
        await enableAutoPost(adminA);

        const g = await giver(db, [w.A]);

        const begun = await signedInBegin(w.A, g, {
          contact: { email: g.email },
          amount: 4200,
          isAnonymous: false,
        });

        await settledDonor(db, w.A, begun);

        const staged = readStagedGift(
          await giftOf(db, readText(begun.donation_id)),
        );

        await expect(autoPost(staged.id)).resolves.toMatchObject({
          outcome: "held",
          recorded: ["donor_legal_name_missing"],
        });
        const holds = await holdsOf(db, staged.id);
        expect(holds).toHaveLength(1);
        outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              financeA.tenant,
              readRow(holds[0]).id,
              "Resolved historical hold before rollback",
            ],
          ),
        );

        await role(db, null);

        const rollbackPath = path.resolve(
          process.cwd(),
          "supabase/migrations/rollback_20270161010000_al2681_unlinked_checkout_legal_name.sql",
        );

        const rollbackSql = readFileSync(rollbackPath, "utf-8")
          .replace(/^\s*BEGIN;\s*$/m, "")
          .replace(/^\s*COMMIT;\s*$/m, "");

        await db.query(rollbackSql);

        const constraint = readRow(
          (
            await db.query(
              `SELECT c.convalidated,
                    pg_catalog.pg_get_constraintdef(c.oid) AS def
               FROM pg_catalog.pg_constraint AS c
              WHERE c.conrelid = 'public.staged_gift_holds'::regclass
                AND c.conname = 'staged_gift_holds_reason_check'`,
            )
          ).rows[0],
        );

        expect(constraint.convalidated).toBe(true);
        expect(constraint.def).toContain("donor_legal_name_missing");
        expect(reasons(await holdsOf(db, staged.id))).toEqual([
          "donor_legal_name_missing",
        ]);

        const freshUnlinked = await giver(db, [w.A]);

        const afterRollbackConfig = await signedInConfig(
          { fund: w.A.fund },
          freshUnlinked,
        );

        expect(afterRollbackConfig).not.toHaveProperty("needs_legal_name");
      }));
  },
);
