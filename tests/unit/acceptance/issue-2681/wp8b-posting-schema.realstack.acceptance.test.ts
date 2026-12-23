import { readRow, readRows, readText, readStagedGift } from "./postgres-result";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  POSTED_IMMUTABLE_TABLES,
  buildPostedImmutabilityProbe,
  evaluateTenantRlsCatalog,
  queryTenantRlsCatalog,
} from "../../../../scripts/verify/tenant-rls-catalog.mjs";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "./wp8a-rest1-harness";

function isText(value: unknown): value is string {
  return typeof value === "string";
}

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe("WP8b PR 2a Plan 431 amendment and seed tax ID check", () => {
  it("appends the exact ruling sentence to Plan line 431 after 'cleared only by a person'", () => {
    const planLines = readFileSync(
      path.join(
        REPO_ROOT,
        "docs/audits/core-crm-cms-database-target-architecture.md",
      ),
      "utf-8",
    ).split(/\r?\n/);

    expect(planLines[430]).toContain(
      "cleared only by a person; a gift once sent to review for a reason only a person clears stays there until a person approves it, even if the reason ceases.",
    );
  });

  it("gives exactly one demo legal entity a placeholder tax_id in supabase/seed.sql while other entities keep none", () => {
    const seed = readFileSync(
      path.join(REPO_ROOT, "supabase/seed.sql"),
      "utf-8",
    );

    expect(seed).toMatch(
      /UPDATE public\.legal_entities[\s\S]*SET tax_id = '00-0000001'[\s\S]*WHERE tenant_id = '00000000-0000-0000-0000-000000000001'/,
    );
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2a: posted tables immutability, ready_to_post retirement, open-hold guard, no-cascade (real stack, single-session rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function seedPostedFixture() {
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '00-1234567' WHERE id = $1",
        [fx.A.entity],
      );

      const donorId = await existingDonor(db, fx.A, {
        name: "Grace Hopper",
        email: uniqueEmail("hopper"),
        address: { street: "10 Navy Way", city: "Arlington", zip: "22201" },
      });

      const intake = await giftIntake(db, fx.A, {
        lines: [{ amount: 5000 }],
        contact: {
          email: uniqueEmail("grace"),
          first: "Grace",
          last: "Hopper",
        },
      });

      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));
      const postedGiftId = randomUUID();
      const postedLineId = randomUUID();
      const postedEntryId = randomUUID();
      const receiptFactId = randomUUID();

      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gifts
           (id, tenant_id, donation_id, staged_gift_id, source_occurrence_key, posting_kind,
            donor_id, legal_entity_id, payment_account_binding_id, is_anonymous,
            amount, fee_cover_amount_cents, currency, gift_date, gift_date_time_zone,
            recorded_outside_asym, receipt_eligibility, posted_by_mode)
         SELECT $1, $2, $3, $4, $5, 'online_intake',
                $6, $7, $8, false,
                5000, 0, 'usd', sg.gift_date, sg.gift_date_time_zone,
                false, 'eligible', 'human'
           FROM public.staged_gifts AS sg
          WHERE sg.id = $4`,
        [
          postedGiftId,
          fx.A.tenant,
          intake.donationId,
          gift.id,
          `donation:${intake.donationId}`,
          donorId,
          fx.A.entity,
          fx.A.binding,
        ],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines
           (id, tenant_id, posted_gift_id, legal_entity_id, currency,
            line_number, fund_id, is_fee_cover, amount)
         VALUES ($1, $2, $3, $4, 'usd', 1, $5, false, 5000)`,
        [postedLineId, fx.A.tenant, postedGiftId, fx.A.entity, fx.A.fund],
      );
      await db.query(
        `INSERT INTO public.posted_gift_entries
           (id, tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
            entry_kind, amount_delta_cents, source_key)
         VALUES ($1, $2, $3, $4, $5, 'usd', 'correction_delta', -100, 'test:entry:1')`,
        [postedEntryId, fx.A.tenant, postedGiftId, postedLineId, fx.A.entity],
      );
      await db.query(
        `INSERT INTO public.gift_receipt_facts
           (id, tenant_id, posted_gift_id, legal_entity_id, donor_id,
            receipt_number, facts_version, fact_reason,
            donor_legal_name, donor_address,
            issuer_legal_name, issuer_country_code, issuer_tax_id,
            currency, gift_date, total_amount_cents, tax_deductible_amount_cents,
            lines_snapshot)
         VALUES ($1, $2, $3, $4, $5,
                 1, 1, 'initial',
                 'Grace Hopper', '{"city":"Arlington"}'::jsonb,
                 'R1a Legal Inc.', 'US', '00-1234567',
                 'usd', (SELECT pg.gift_date FROM public.posted_gifts AS pg WHERE pg.id = $3), 5000, 5000,
                 '[{"line_number":1,"amount_cents":5000,"is_fee_cover":false}]'::jsonb)`,
        [receiptFactId, fx.A.tenant, postedGiftId, fx.A.entity, donorId],
      );

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");

      return {
        fx,
        donorId,
        intake,
        gift,
        postedGiftId,
        postedLineId,
        postedEntryId,
        receiptFactId,
      };
    }

    it("attaches ENABLE ALWAYS (tgenabled = 'A') triggers refusing UPDATE, DELETE and TRUNCATE on every immutable posted table", () =>
      inTx(db, async () => {
        for (const table of POSTED_IMMUTABLE_TABLES) {
          const triggers = (
            await db.query<{ tgname: string; tgenabled: string; def: string }>(
              `SELECT t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) AS def
                 FROM pg_trigger AS t
                 JOIN pg_class AS c ON c.oid = t.tgrelid
                 JOIN pg_namespace AS n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'
                  AND c.relname = $1
                  AND NOT t.tgisinternal
                ORDER BY t.tgname`,
              [table],
            )
          ).rows;

          const mutate = triggers.find((t) =>
            /BEFORE (?:UPDATE OR DELETE|DELETE OR UPDATE)/i.test(t.def),
          );

          const trunc = triggers.find((t) => /BEFORE TRUNCATE/i.test(t.def));
          expect(mutate, `${table} row refusal trigger`).toBeDefined();
          expect(readRow(mutate).tgenabled).toBe("A");
          expect(trunc, `${table} truncate refusal trigger`).toBeDefined();
          expect(readRow(trunc).tgenabled).toBe("A");
        }
      }));

    it("keeps one initial receipt per number in a legal entity and one terminal outcome per provider payment as valid unique indexes (AL-2671 FR-23)", async () => {
      const indexes = await db.query<{
        name: string;
        on: string;
        unique: boolean;
        usable: boolean;
        keys: string[];
        predicate: string;
      }>(
        `SELECT i.relname AS name, x.indrelid::regclass::text AS on, x.indisunique AS unique,
                x.indisvalid AND x.indisready AND x.indislive AS usable,
                ARRAY(SELECT pg_get_indexdef(x.indexrelid, k, true) FROM generate_series(1, x.indnkeyatts) AS k ORDER BY k) AS keys,
                pg_get_expr(x.indpred, x.indrelid) AS predicate
           FROM pg_index AS x
           JOIN pg_class AS i ON i.oid = x.indexrelid
           JOIN pg_namespace AS n ON n.oid = i.relnamespace
          WHERE n.nspname = 'public'
            AND i.relname IN ('gift_receipt_facts_initial_number_unique', 'payment_observations_terminal_key')
          ORDER BY i.relname COLLATE "C"`,
      );

      expect(indexes.rows).toEqual([
        {
          name: "gift_receipt_facts_initial_number_unique",
          on: "gift_receipt_facts",
          unique: true,
          usable: true,
          keys: ["tenant_id", "legal_entity_id", "receipt_number"],
          predicate: "(facts_version = 1)",
        },
        {
          name: "payment_observations_terminal_key",
          on: "payment_observations",
          unique: true,
          usable: true,
          keys: ["provider_account_ref", "livemode", "payment_object_id"],
          predicate:
            "(effect_kind = ANY (ARRAY['succeeded'::text, 'canceled'::text]))",
        },
      ]);
    });

    it("refuses UPDATE, DELETE and TRUNCATE on all four immutable tables for every runtime role and for postgres in origin and replica modes", () =>
      inTx(db, async () => {
        const seeded = await seedPostedFixture();

        const cases: {
          table: string;
          id: string;
          updateSql: string;
        }[] = [
          {
            table: "public.posted_gifts",
            id: seeded.postedGiftId,
            updateSql:
              "UPDATE public.posted_gifts SET amount = 1 WHERE id = $1",
          },
          {
            table: "public.posted_gift_lines",
            id: seeded.postedLineId,
            updateSql:
              "UPDATE public.posted_gift_lines SET amount = 1 WHERE id = $1",
          },
          {
            table: "public.posted_gift_entries",
            id: seeded.postedEntryId,
            updateSql:
              "UPDATE public.posted_gift_entries SET amount_delta_cents = -1 WHERE id = $1",
          },
          {
            table: "public.gift_receipt_facts",
            id: seeded.receiptFactId,
            updateSql:
              "UPDATE public.gift_receipt_facts SET donor_legal_name = 'Tampered' WHERE id = $1",
          },
        ];

        for (const r of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ] as const) {
          await role(db, r);

          for (const c of cases) {
            const u = await attempt(db, c.updateSql, [c.id]);
            expect(u.ok, `${r} UPDATE ${c.table}`).toBe(false);
            expect(u.code).toBe("42501");

            const d = await attempt(
              db,
              `DELETE FROM ${c.table} WHERE id = $1`,
              [c.id],
            );

            expect(d.ok, `${r} DELETE ${c.table}`).toBe(false);
            expect(d.code).toBe("42501");
            const t = await attempt(db, `TRUNCATE TABLE ${c.table}`);
            expect(t.ok, `${r} TRUNCATE ${c.table}`).toBe(false);
            expect(t.code).toBe("42501");
          }

          await role(db, null);
        }

        for (const mode of ["origin", "replica"] as const) {
          await db.query(`SET LOCAL session_replication_role = ${mode}`);

          for (const c of cases) {
            const u = await attempt(db, c.updateSql, [c.id]);
            expect(u.ok, `postgres ${mode} UPDATE ${c.table}`).toBe(false);
            expect(u.code).toBe("23514");

            const d = await attempt(
              db,
              `DELETE FROM ${c.table} WHERE id = $1`,
              [c.id],
            );

            expect(d.ok, `postgres ${mode} DELETE ${c.table}`).toBe(false);
            expect(d.code).toBe("23514");
            const t = await attempt(db, `TRUNCATE TABLE ${c.table} CASCADE`);
            expect(t.ok, `postgres ${mode} TRUNCATE ${c.table}`).toBe(false);
            expect(t.code).toBe("23514");
          }

          await db.query("SET LOCAL session_replication_role = origin");
        }
      }));

    it("blocks cascades and deletes of referenced parents, refuses open holds, legacy intakes, and recorded_outside_asym without import_batch_id", () =>
      inTx(db, async () => {
        const seeded = await seedPostedFixture();

        for (const [label, sql, params] of [
          [
            "donor delete",
            "DELETE FROM public.donors WHERE id = $1",
            [seeded.donorId],
          ],
          [
            "legal_entity delete",
            "DELETE FROM public.legal_entities WHERE id = $1",
            [seeded.fx.A.entity],
          ],
          [
            "fund delete",
            "DELETE FROM public.funds WHERE id = $1",
            [seeded.fx.A.fund],
          ],
          [
            "tenant delete",
            "DELETE FROM public.tenants WHERE id = $1",
            [seeded.fx.A.tenant],
          ],
        ] as const) {
          const r = await attempt(db, sql, [...params]);
          expect(r.ok, label).toBe(false);
          expect(r.code).toBe("23503");
        }

        const outsideNoBatch = await attempt(
          db,
          `INSERT INTO public.posted_gifts
             (tenant_id, source_occurrence_key, posting_kind,
              donor_id, legal_entity_id, is_anonymous,
              amount, fee_cover_amount_cents, currency, gift_date,
              recorded_outside_asym, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
           VALUES ($1, 'import:missing-batch', 'import',
                   $2, $3, false,
                   2500, 0, 'usd', CURRENT_DATE,
                   true, 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
          [seeded.fx.A.tenant, seeded.donorId, seeded.fx.A.entity],
        );

        expect(outsideNoBatch.ok).toBe(false);
        expect(outsideNoBatch.code).toBe("23514");

        const missingIneligibilityReason = await attempt(
          db,
          `INSERT INTO public.posted_gifts
             (tenant_id, source_occurrence_key, posting_kind,
              donor_id, legal_entity_id, is_anonymous,
              amount, fee_cover_amount_cents, currency, gift_date,
              recorded_outside_asym, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
           VALUES ($1, 'manual:missing-reason', 'manual',
                   $2, $3, false,
                   2500, 0, 'usd', CURRENT_DATE,
                   false, 'issuer_tax_id_missing', NULL, 'human')`,
          [seeded.fx.A.tenant, seeded.donorId, seeded.fx.A.entity],
        );

        expect(missingIneligibilityReason.ok).toBe(false);
        expect(missingIneligibilityReason.code).toBe("23514");
        expect(missingIneligibilityReason.constraint).toBe(
          "posted_gifts_eligibility_reason_check",
        );

        const heldEmail = uniqueEmail("held");
        await existingDonor(db, seeded.fx.A, {
          name: "Ann Lee",
          email: heldEmail,
        });

        const heldIntake = await giftIntake(db, seeded.fx.A, {
          lines: [{ amount: 3000 }],
          contact: { email: heldEmail, first: "Bob", last: "Lee" },
        });

        await pay(db, heldIntake);

        const heldGift = readStagedGift(
          await giftOf(db, heldIntake.donationId),
        );

        await role(db, null);

        const openHoldInsert = await attempt(
          db,
          `INSERT INTO public.posted_gifts
             (tenant_id, donation_id, staged_gift_id, source_occurrence_key, posting_kind,
              donor_id, legal_entity_id, payment_account_binding_id, is_anonymous,
              amount, fee_cover_amount_cents, currency, gift_date,
              recorded_outside_asym, receipt_eligibility, posted_by_mode)
           VALUES ($1, $2, $3, $4, 'online_intake',
                   $5, $6, $7, false,
                   3000, 0, 'usd', CURRENT_DATE,
                   false, 'eligible', 'human')`,
          [
            seeded.fx.A.tenant,
            heldIntake.donationId,
            heldGift.id,
            `donation:${heldIntake.donationId}`,
            heldGift.donor_id,
            seeded.fx.A.entity,
            seeded.fx.A.binding,
          ],
        );

        expect(openHoldInsert.ok).toBe(false);
        expect(openHoldInsert.code).toBe("23514");
        expect(openHoldInsert.message).toBe("posted_gift_open_hold_refused");

        const legacyDonationId = randomUUID();
        const legacyStagedId = randomUUID();
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, amount, currency, status)
           VALUES ($1, $2, 2100, 'usd', 'completed')`,
          [legacyDonationId, seeded.fx.A.tenant],
        );
        await db.query(
          `INSERT INTO public.staged_gifts (id, tenant_id, donation_id, amount, currency, status)
           VALUES ($1, $2, $3, 2100, 'usd', 'needs_review')`,
          [legacyStagedId, seeded.fx.A.tenant, legacyDonationId],
        );

        const legacyInsert = await attempt(
          db,
          `INSERT INTO public.posted_gifts
             (tenant_id, donation_id, staged_gift_id, source_occurrence_key, posting_kind,
              donor_id, legal_entity_id, payment_account_binding_id, is_anonymous,
              amount, fee_cover_amount_cents, currency, gift_date,
              recorded_outside_asym, receipt_eligibility, posted_by_mode)
           VALUES ($1, $2, $3, $4, 'online_intake',
                   $5, $6, $7, false,
                   2100, 0, 'usd', CURRENT_DATE,
                   false, 'eligible', 'human')`,
          [
            seeded.fx.A.tenant,
            legacyDonationId,
            legacyStagedId,
            `donation:${legacyDonationId}`,
            seeded.donorId,
            seeded.fx.A.entity,
            seeded.fx.A.binding,
          ],
        );

        expect(legacyInsert.ok).toBe(false);
        expect(legacyInsert.code).toBe("23514");
        expect(legacyInsert.message).toBe("posted_gift_legacy_staged_refused");
      }));

    it("refuses ready_to_post on line_based staged_gifts (23514), keeps legacy ready_to_post intact, and migration count gate raises 55000 with count only", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 4000 }],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        await role(db, null);

        const moveLineBased = await attempt(
          db,
          "UPDATE public.staged_gifts SET status = 'ready_to_post' WHERE id = $1",
          [gift.id],
        );

        expect(moveLineBased.ok).toBe(false);
        expect(moveLineBased.code).toBe("23514");

        const legacyDonationId = randomUUID();
        const legacyStagedId = randomUUID();
        await db.query(
          `INSERT INTO public.donations (id, tenant_id, amount, currency, status)
           VALUES ($1, $2, 2000, 'usd', 'completed')`,
          [legacyDonationId, fx.A.tenant],
        );

        const legacyReady = await attempt(
          db,
          `INSERT INTO public.staged_gifts (id, tenant_id, donation_id, amount, currency, status)
           VALUES ($1, $2, $3, 2000, 'usd', 'ready_to_post')`,
          [legacyStagedId, fx.A.tenant, legacyDonationId],
        );

        expect(legacyReady.ok).toBe(true);

        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          "ALTER TABLE public.staged_gifts DROP CONSTRAINT staged_gifts_line_based_no_ready_to_post",
        );
        await db.query(
          "UPDATE public.staged_gifts SET status = 'ready_to_post' WHERE id = $1",
          [gift.id],
        );

        const migrationSql = readFileSync(
          path.join(
            REPO_ROOT,
            "supabase/migrations/20261130051000_wp8b_2a_posted_tables_and_ready_to_post.sql",
          ),
          "utf-8",
        );

        const gateBlock = /\nDO \$\$[\s\S]*?ready_to_post[\s\S]*?\$\$;/i.exec(
          migrationSql,
        );

        expect(
          gateBlock,
          "55000 count gate block in 20261130051000",
        ).not.toBeNull();

        const gateRun = await attempt(db, readText(gateBlock?.[0]));
        expect(gateRun.ok).toBe(false);
        expect(gateRun.code).toBe("55000");
        expect(gateRun.message).toMatch(/[=]1\b/);
        expect(gateRun.message).not.toContain(gift.id);
      }));

    it("A2 Part 1 (realstack): narrowed UPDATE OF amount trigger, WHEN trigger, and renamed posted table are caught by catalog check and every-column owner probe", () =>
      inTx(db, async () => {
        const readSnapshot = async () => {
          const { rows } = readRow(await queryTenantRlsCatalog(db));

          if (!Array.isArray(rows)) {
            throw new TypeError("Expected catalog rows");
          }

          const raw = Object.values(readRow(rows[0]))[0];

          return readRow(isText(raw) ? JSON.parse(raw) : raw);
        };

        const probeBody = buildPostedImmutabilityProbe()
          .replace(/^\s*BEGIN;\s*/i, "")
          .replace(/\s*ROLLBACK;\s*$/i, "");

        await role(db, null);

        const cleanProbe = await attempt(db, probeBody);
        expect(cleanProbe.ok, cleanProbe.message ?? "").toBe(true);

        await db.query("SAVEPOINT search_path_private");
        await db.query("SET LOCAL search_path = private, public");
        const privatePathSnap = await readSnapshot();

        const { posted_triggers: triggers } = privatePathSnap;

        if (!Array.isArray(triggers)) {
          throw new TypeError("Expected a catalog of posted triggers");
        }

        const privatePathTriggers = readRows(triggers)
          .filter(
            (t) =>
              readText(t.trigger).endsWith("_no_mutate") ||
              readText(t.trigger).endsWith("_no_truncate"),
          )
          .map((t) => t.function);

        expect(privatePathTriggers).toHaveLength(
          2 * POSTED_IMMUTABLE_TABLES.length,
        );

        for (const fn of privatePathTriggers) {
          expect(fn).toBe("private.refuse_posted_fact_mutation()");
        }

        const privatePathVerdict = evaluateTenantRlsCatalog(
          privatePathSnap,
          { entries: [] },
          { entries: [] },
        );

        expect(
          privatePathVerdict.failures
            .map((f: { code: string }) => f.code)
            .filter((code: string) => code.startsWith("POSTED_IMMUTABILITY_")),
        ).toEqual([]);
        await db.query("ROLLBACK TO SAVEPOINT search_path_private");

        await db.query("SAVEPOINT narrowed_col");
        await db.query(
          "DROP TRIGGER posted_gifts_no_mutate ON public.posted_gifts",
        );
        await db.query(
          `CREATE TRIGGER posted_gifts_no_mutate
             BEFORE UPDATE OF amount OR DELETE ON public.posted_gifts
             FOR EACH ROW
             EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        );
        await db.query(
          "ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_mutate",
        );

        const narrowedSnap = await readSnapshot();

        const narrowedVerdict = evaluateTenantRlsCatalog(
          narrowedSnap,
          { entries: [] },
          { entries: [] },
        );

        expect(
          narrowedVerdict.failures.map((f: { code: string; table?: string }) =>
            `${f.code} ${f.table ?? ""}`.trim(),
          ),
        ).toContain("POSTED_IMMUTABILITY_TRIGGER_NARROWED posted_gifts");

        const narrowedProbe = await attempt(db, probeBody);
        expect(narrowedProbe.ok).toBe(false);
        expect(narrowedProbe.message).toMatch(/posted_gifts\./);
        await db.query("ROLLBACK TO SAVEPOINT narrowed_col");

        await db.query("SAVEPOINT narrowed_when");
        await db.query(
          "DROP TRIGGER posted_gifts_no_mutate ON public.posted_gifts",
        );
        await db.query(
          `CREATE TRIGGER posted_gifts_no_mutate
             BEFORE UPDATE OR DELETE ON public.posted_gifts
             FOR EACH ROW
             WHEN (pg_catalog.current_setting('app.bypass_posted', true) IS DISTINCT FROM 'on')
             EXECUTE FUNCTION private.refuse_posted_fact_mutation()`,
        );
        await db.query(
          "ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_mutate",
        );

        const whenSnap = await readSnapshot();

        const whenVerdict = evaluateTenantRlsCatalog(
          whenSnap,
          { entries: [] },
          { entries: [] },
        );

        expect(
          whenVerdict.failures.map((f: { code: string; table?: string }) =>
            `${f.code} ${f.table ?? ""}`.trim(),
          ),
        ).toContain("POSTED_IMMUTABILITY_TRIGGER_NARROWED posted_gifts");
        await db.query("ROLLBACK TO SAVEPOINT narrowed_when");

        await db.query("SAVEPOINT renamed_tbl");
        await db.query(
          "ALTER TABLE public.posted_gifts RENAME TO posted_gifts_renamed_probe",
        );
        const renamedSnap = await readSnapshot();

        const renamedVerdict = evaluateTenantRlsCatalog(
          renamedSnap,
          { entries: [] },
          { entries: [] },
        );

        const renamedCodes = renamedVerdict.failures.map(
          (f: { code: string; table?: string }) =>
            `${f.code} ${f.table ?? ""}`.trim(),
        );

        expect(renamedCodes).toContain(
          "POSTED_IMMUTABILITY_TABLE_MOVED posted_gifts",
        );
        expect(renamedCodes).toContain(
          "POSTED_IMMUTABILITY_TABLE_MISSING posted_gifts",
        );
        await db.query("ROLLBACK TO SAVEPOINT renamed_tbl");
      }));
  },
);
