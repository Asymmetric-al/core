import { readFileSync, readdirSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { defined } from "../../../../packages/api/tests/fixtures/defined";
import { readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  inTx,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import { commitment } from "./monthly-commitment-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const COMMITMENT_NAMES = "20270357366776_al625_commitment_names.sql";

const FILE = defined(
  readdirSync("supabase/migrations").find((name) =>
    /^\d+_al2671_monthly_commitments\.sql$/.test(name),
  ),
);

const pageSchema = z.looseObject({
  rows: z.array(
    z.looseObject({
      id: z.string(),
      displayName: z.string(),
      donorId: z.string().nullable(),
      status: z.string().nullable(),
      commitmentAmountCents: z.number().nullable(),
    }),
  ),
  totalCount: z.number(),
  report: z.looseObject({
    activeCommitments: z.strictObject({
      pledgeCount: z.number(),
      monthlyGiftCount: z.number(),
      monthlyByCurrency: z.array(
        z.strictObject({
          currency: z.string(),
          monthlyCents: z.number(),
          pledgeCount: z.number(),
        }),
      ),
      unknownFrequencyCount: z.number(),
    }),
  }),
});

const recordSchema = z.looseObject({
  commitments: z.strictObject({
    active: z.number(),
    at_risk: z.number(),
    lapsed: z.number(),
  }),
});

describe.skipIf(!ADMIN_URL)(
  "monthly gifts on CRM Relationships (real stack)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function page(who: Staff, search: string | null = null) {
      const answer = await asCaller(
        db,
        who,
        `SELECT public.crm_relationships_page($1, $2, ARRAY['pledges'], 'displayName', false, 0, 100, now()) AS document`,
        [who.tenant, search],
      );

      expect(answer.ok, answer.message).toBe(true);
      const document = pageSchema.parse(readRow(answer.rows[0]).document);

      return {
        rows: document.rows
          .map((row) => [
            row.displayName,
            row.status,
            row.commitmentAmountCents,
            row.donorId,
          ])
          .toSorted((left, right) =>
            JSON.stringify(left) < JSON.stringify(right) ? -1 : 1,
          ),
        total: document.totalCount,
        commitments: document.report.activeCommitments,
      };
    }

    async function recordOf(who: Staff, donor: string) {
      const answer = await asCaller(
        db,
        who,
        "SELECT public.staff_crm_person_record($1, 100) AS document",
        [donor],
      );

      expect(answer.ok, answer.message).toBe(true);

      return recordSchema.parse(readRow(answer.rows[0]).document).commitments;
    }

    async function named(side: Side, name: string, unnamed = false) {
      const donor = await existingDonor(db, side, { name });
      await db.query(
        "UPDATE public.donors SET giving_preferences = $2 WHERE id = $1",
        [donor, JSON.stringify({ defaultAnonymousToRecipient: unnamed })],
      );

      return donor;
    }

    it.each(["active", "past_due", "stop_pending"])(
      "counts a gift that is %s, as the donor record does",
      (status) =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const finance = await staff(db, A, "finance");
          const donor = await named(A, "Ada Giver");
          await commitment(db, A, { donor, status, amount: 4000 });

          await expect(page(finance)).resolves.toEqual({
            rows: [["Ada Giver monthly gift", status, 4000, donor]],
            total: 1,
            commitments: {
              pledgeCount: 1,
              monthlyGiftCount: 1,
              monthlyByCurrency: [
                { currency: "USD", monthlyCents: 4000, pledgeCount: 1 },
              ],
              unknownFrequencyCount: 0,
            },
          });
          await expect(recordOf(finance, donor)).resolves.toMatchObject({
            active: 1,
          });
        }),
    );

    it("lists a cancelled gift without counting it, and leaves out one that never began", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = await named(A, "Ada Giver");

        for (const status of ["cancelled", "pending", "not_started"]) {
          await commitment(db, A, { donor, status });
        }

        const answer = await page(finance);
        expect(answer.rows).toEqual([
          ["Ada Giver monthly gift", "cancelled", 2500, donor],
        ]);
        expect(answer.commitments).toEqual({
          pledgeCount: 0,
          monthlyGiftCount: 0,
          monthlyByCurrency: [],
          unknownFrequencyCount: 0,
        });
        await expect(recordOf(finance, donor)).resolves.toEqual({
          active: 0,
          at_risk: 0,
          lapsed: 1,
        });
      }));

    it("adds gifts to old pledges, keeps currencies apart, and leaves other organizations out", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = await named(A, "Ada Giver");
        await commitment(db, A, { donor, amount: 4000 });
        await commitment(db, A, { donor, amount: 1000, currency: "cad" });
        await commitment(db, B, { donor: await named(B, "Elsewhere") });
        await role(db, null);
        await db.query(
          `INSERT INTO public.donor_pledges (tenant_id, donor_id, amount, currency, frequency, status)
           VALUES ($1, $2, 1200, 'usd', 'annually', 'active'), ($1, $2, 9900, 'usd', 'monthly', 'paused')`,
          [A.tenant, donor],
        );

        const answer = await page(finance);
        expect(answer.total).toBe(4);
        expect(answer.commitments).toEqual({
          pledgeCount: 3,
          monthlyGiftCount: 2,
          monthlyByCurrency: [
            { currency: "CAD", monthlyCents: 1000, pledgeCount: 1 },
            { currency: "USD", monthlyCents: 4100, pledgeCount: 2 },
          ],
          unknownFrequencyCount: 0,
        });
      }));

    it("counts every gift for all staff and names the giver only to those the donor record names it to", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const open = await named(A, "Ada Open");
        const quiet = await named(A, "Quinn Quiet", true);
        const restricted = await named(A, "Rae Restricted");
        await commitment(db, A, { donor: open, amount: 1000 });
        await commitment(db, A, { donor: open, amount: 2000, anonymous: true });
        await commitment(db, A, { donor: quiet, amount: 3000 });
        await commitment(db, A, { donor: restricted, amount: 4000 });
        await commitment(db, A, {
          donor: open,
          amount: 5000,
          needsProof: true,
        });
        await role(db, null);
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted', security_level_source = 'manual', public_alias = 'A friend'
            WHERE id = (SELECT party_id FROM public.donors WHERE id = $1)`,
          [restricted],
        );

        const always = [
          ["Ada Open monthly gift", "active", 1000, open],
          ["Anonymous monthly gift", "active", 4000, null],
          ["Unverified donor monthly gift", "active", 5000, null],
        ];

        const byRole = {
          finance: [
            ...always,
            ["Ada Open monthly gift", "active", 2000, open],
            ["Quinn Quiet monthly gift", "active", 3000, quiet],
          ],
          mobilizer: [
            ...always,
            ["Anonymous monthly gift", "active", 2000, null],
            ["Anonymous monthly gift", "active", 3000, null],
          ],
        };

        for (const kind of ["finance", "mobilizer"] as const) {
          const who = await staff(db, A, kind);
          const answer = await page(who);
          expect(answer.rows, kind).toEqual(
            byRole[kind].toSorted((left, right) =>
              JSON.stringify(left) < JSON.stringify(right) ? -1 : 1,
            ),
          );
          expect(answer.commitments, kind).toEqual({
            pledgeCount: 5,
            monthlyGiftCount: 5,
            monthlyByCurrency: [
              { currency: "USD", monthlyCents: 15_000, pledgeCount: 5 },
            ],
            unknownFrequencyCount: 0,
          });

          for (const donor of [open, quiet, restricted]) {
            const rows = answer.rows.filter((row) => row[3] === donor);
            await expect(recordOf(who, donor), kind).resolves.toMatchObject({
              active: rows.length,
            });
          }

          expect((await page(who, "quinn")).total, kind).toBe(
            kind === "finance" ? 1 : 0,
          );
        }
      }));

    it("gives the new function to signed-in staff only, and the down file puts everything back", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const missionary = await staff(db, A, "member_care");
        await commitment(db, A, { donor: await named(A, "Ada Giver") });
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET role = 'missionary', staff_role = NULL WHERE id = $1",
          [missionary.assignment],
        );

        const gifts = "SELECT donor_id FROM public.staff_monthly_gifts()";
        const allowed = await asCaller(db, finance, gifts);
        expect(allowed.rows).toHaveLength(1);
        await expect(asCaller(db, missionary, gifts)).resolves.toMatchObject({
          ok: true,
          rows: [],
        });

        await role(db, null);

        async function catalog() {
          const { rows } = await db.query(
            `SELECT (SELECT p.proacl::text FROM pg_catalog.pg_proc AS p
                      WHERE p.oid = pg_catalog.to_regprocedure('public.staff_monthly_gifts()')) AS acl,
                    pg_catalog.strpos(pg_catalog.pg_get_functiondef(
                      'public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)'::regprocedure),
                      'staff_monthly_gifts') > 0 AS lists_gifts,
                    pg_catalog.strpos(pg_catalog.pg_get_functiondef(
                      'public.staff_crm_person_record(uuid,integer)'::regprocedure),
                      'l.missionary_id, l.cents, TRUE, TRUE') > 0 AS counts_twice`,
          );

          return readRow(rows[0]);
        }

        await expect(catalog()).resolves.toEqual({
          acl: "{postgres=X/postgres,authenticated=X/postgres}",
          lists_gifts: true,
          counts_twice: false,
        });

        for (const migration of [COMMITMENT_NAMES, FILE]) {
          await db.query(
            readFileSync(`supabase/migrations/rollback_${migration}`, "utf-8")
              .replace("\nBEGIN;\n", "\n")
              .replace("\nCOMMIT;\n", "\n"),
          );
        }

        await expect(catalog()).resolves.toEqual({
          acl: null,
          lists_gifts: false,
          counts_twice: true,
        });
      }));
  },
);
