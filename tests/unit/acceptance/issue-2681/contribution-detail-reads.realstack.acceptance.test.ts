import { readStrings } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  holdsOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

const HOLDS_READER = "public.staff_staged_gift_holds(uuid)";

const GRANTED_HERE = new Map(
  Object.entries({
    contribution_adjustments: [
      "adjustment_type",
      "reason",
      "actor_profile_id",
      "source_surface",
    ],
    staged_gift_allocations: ["line_number"],
  }),
);

const DETAIL_SESSION_READS = {
  donations: [
    "id",
    "tenant_id",
    "donor_id",
    "missionary_id",
    "fund_id",
    "amount",
    "currency",
    "status",
    "donation_type",
    "payment_method",
    "is_recurring",
    "recurring_interval",
    "notes",
    "stripe_payment_intent_id",
    "gift_date",
    "campaign_id",
    "pledge_id",
    "processed_at",
    "completed_at",
    "failed_at",
    "error_code",
    "error_message",
    "stripe_charge_id",
    "stripe_refund_ids",
    "refunded_at",
    "refund_amount",
    "source",
    "created_at",
    "updated_at",
    "intake_format",
    "provider_account_ref",
    "livemode",
  ],
  contribution_adjustments: [
    "id",
    "tenant_id",
    "donation_id",
    "adjustment_type",
    "status",
    "effective_values",
    "reason",
    "actor_profile_id",
    "source_surface",
    "created_at",
  ],
  donors: [
    "id",
    "tenant_id",
    "profile_id",
    "name",
    "email",
    "phone",
    "mobile",
    "location",
    "organization",
  ],
  staged_gifts: [
    "id",
    "tenant_id",
    "donation_id",
    "status",
    "review_reason",
    "receipt_status",
    "crm_post_status",
    "twenty_record_id",
    "updated_at",
  ],
  posted_gifts: ["id", "tenant_id", "donation_id"],
  contribution_operation_audit_events: [
    "id",
    "tenant_id",
    "donation_id",
    "operation",
    "source_surface",
    "reason",
    "downstream_effects",
    "created_at",
  ],
  contribution_corrections: [
    "id",
    "tenant_id",
    "donation_id",
    "correction_type",
    "status",
    "created_at",
  ],
  contribution_correction_requests: [
    "id",
    "tenant_id",
    "donation_id",
    "action_type",
    "status",
    "reason",
    "requested_by_profile_id",
    "created_at",
  ],
  donor_pledges: [
    "id",
    "tenant_id",
    "status",
    "frequency",
    "amount",
    "currency",
    "fund_id",
    "missionary_id",
    "next_payment_date",
    "next_charge_at",
    "stripe_subscription_id",
  ],
  staged_gift_allocations: [
    "id",
    "tenant_id",
    "staged_gift_id",
    "line_number",
    "amount",
    "fund_id",
    "missionary_id",
    "memo",
    "is_fee_cover",
    "created_at",
  ],
  funds: [
    "id",
    "tenant_id",
    "name",
    "missionary_id",
    "goal_amount",
    "start_date",
    "end_date",
    "system_purpose",
    "fund_kind",
  ],
  contribution_approval_policies: [
    "tenant_id",
    "ownership_mode",
    "suppressed_gates",
    "stronger_approval_categories",
  ],
  contribution_receipt_delivery_policies: [
    "tenant_id",
    "default_choice",
    "allow_defer",
    "defer_reason_required",
    "require_delivery_action",
    "email_capability",
    "pdf_capability",
  ],
  email_send_logs: [
    "id",
    "tenant_id",
    "staged_gift_id",
    "status",
    "purpose",
    "recipient_id",
    "resend_of",
    "error_code",
    "requested_at",
  ],
};

const DETAIL_SESSION_FUNCTIONS = [
  "public.staff_posted_contribution_rows(uuid,uuid[])",
  "public.crm_missionary_labels(uuid,uuid[])",
  HOLDS_READER,
];

const MIGRATION_PATH = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations/20270204010000_al2681_contribution_detail_reads.sql",
);

const migrationText = () =>
  readFileSync(MIGRATION_PATH, "utf-8").replaceAll("\r\n", "\n");

const downBody = () =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migrationText())?.[1]
    ?.replaceAll(/^-- ?/gm, "");

const HOLDS_SQL =
  "SELECT id, reason, created_at, resolved_at, resolution_reason FROM public.staff_staged_gift_holds($1)";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the staff gift detail reads on the caller's session, its holds through a caller-checked reader and five more column grants (real stack)",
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

    const readable = async (table: string, column: string) =>
      readBoolean(
        readRow(
          (
            await db.query(
              "SELECT has_column_privilege('authenticated', $1::regclass, $2, 'SELECT') AS ok",
              [`public.${table}`, column],
            )
          ).rows[0],
        ).ok,
      );

    async function memberOf(
      side: Side,
      membershipRole: "donor" | "missionary",
    ): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();

      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail(membershipRole)],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
           VALUES ($1, $2, $3, true) RETURNING id`,
            [user, side.tenant, membershipRole],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function giftFrom(side: Side, first: string) {
      const email = uniqueEmail("held");

      await existingDonor(db, side, { name: "Ann Lee", email });

      const intake = await giftIntake(db, side, {
        contact: { email, first, last: "Lee" },
        lines: [{ amount: 5000 }],
      });

      await pay(db, intake);

      return readStagedGift(await giftOf(db, intake.donationId)).id;
    }

    const heldGift = (side: Side) => giftFrom(side, "Bob");

    it("the holds reader is a postgres-owned STABLE, PARALLEL UNSAFE, SECURITY DEFINER plpgsql function with an empty search path that authenticated alone may execute", () =>
      inTx(db, async () => {
        await role(db, null);

        const fn = readRow(
          (
            await db.query(
              `SELECT p.prosecdef, p.provolatile, p.proparallel, p.proconfig,
                    pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                    l.lanname,
                    pg_catalog.pg_get_function_result(p.oid) AS result,
                    COALESCE(
                      (SELECT pg_catalog.array_agg(
                                CASE WHEN a.grantee = 0 THEN 'PUBLIC'
                                     ELSE pg_catalog.pg_get_userbyid(a.grantee)::text END
                                ORDER BY a.grantee)
                         FROM pg_catalog.aclexplode(p.proacl) AS a
                        WHERE a.privilege_type = 'EXECUTE'),
                      ARRAY[]::text[]
                    ) AS executors
               FROM pg_catalog.pg_proc AS p
               JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
              WHERE p.oid = $1::regprocedure`,
              [HOLDS_READER],
            )
          ).rows[0],
        );

        expect(fn).toMatchObject({
          prosecdef: true,
          provolatile: "s",
          proparallel: "u",
          proconfig: ['search_path=""'],
          owner: "postgres",
          lanname: "plpgsql",
          result:
            "TABLE(id uuid, reason text, created_at timestamp with time zone, resolved_at timestamp with time zone, resolution_reason text)",
        });
        expect(readStrings(fn.executors).toSorted()).toEqual([
          "authenticated",
          "postgres",
        ]);

        for (const roleName of ["anon", "service_role", "tenant_guard"]) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') AS ok",
                  [roleName, HOLDS_READER],
                )
              ).rows[0],
            ).ok,
            roleName,
          ).toBe(false);
        }
      }));

    it("authenticated may read every column and call every function the gift detail reads on the session (five columns granted by this migration, the fee-cover flag by 20270193010000), and holds no column of staged_gift_holds", () =>
      inTx(db, async () => {
        await role(db, null);
        const missing: string[] = [];

        for (const [table, columns] of Object.entries(DETAIL_SESSION_READS)) {
          for (const column of columns) {
            if (!(await readable(table, column))) {
              missing.push(`${table}.${column}`);
            }
          }
        }

        expect(missing).toEqual([]);

        for (const fn of DETAIL_SESSION_FUNCTIONS) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') AS ok",
                  [fn],
                )
              ).rows[0],
            ).ok,
            fn,
          ).toBe(true);
        }

        const holdsColumns = (
          await db.query(
            `SELECT column_name, privilege_type
               FROM information_schema.column_privileges
              WHERE table_schema = 'public'
                AND table_name = 'staged_gift_holds'
                AND grantee = 'authenticated'`,
          )
        ).rows;

        expect(holdsColumns).toEqual([]);

        const holdsPolicies = (
          await db.query(
            `SELECT policyname FROM pg_catalog.pg_policies
              WHERE schemaname = 'public' AND tablename = 'staged_gift_holds'
                AND 'authenticated' = ANY (roles)`,
          )
        ).rows;

        expect(holdsPolicies).toEqual([]);
      }));

    it("organization A's staff read A's held gift's holds in created order; B's staff asking for A's gift, a gift that does not exist and NULL all read no rows", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const gift = await heldGift(fx.A);

        await role(db, null);

        const stored = readRows(
          (
            await db.query(
              `SELECT id, reason, resolution_reason FROM public.staged_gift_holds
              WHERE staged_gift_id = $1 ORDER BY created_at, id`,
              [gift],
            )
          ).rows,
        );

        expect(stored.length).toBeGreaterThan(0);
        expect((await holdsOf(db, gift)).map(readRowId).toSorted()).toEqual(
          stored.map(readRowId).toSorted(),
        );

        const own = await asCaller(db, financeA, HOLDS_SQL, [gift]);

        expect(own.ok, own.message).toBe(true);
        expect(
          own.rows.map(({ id, reason, resolution_reason }) => ({
            id,
            reason,
            resolution_reason,
          })),
        ).toEqual(stored);

        for (const [label, id] of [
          ["A's gift", gift],
          ["a random id", randomUUID()],
          ["NULL", null],
        ] as const) {
          const read = await asCaller(db, financeB, HOLDS_SQL, [id]);

          expect(read.ok, `${label}: ${read.message ?? ""}`).toBe(true);
          expect(read.rows, label).toEqual([]);
        }

        for (const id of [randomUUID(), null]) {
          const read = await asCaller(db, financeA, HOLDS_SQL, [id]);

          expect(read.ok).toBe(true);
          expect(read.rows).toEqual([]);
        }
      }));

    it("only staff who may apply corrections read a payment dispute hold; other staff read every other hold of the same gift", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const gift = await heldGift(fx.A);
        const onlyDisputed = await giftFrom(fx.A, "Ann");
        const other = (await holdsOf(db, gift)).map(readRowId);

        expect(other.length).toBeGreaterThan(0);
        await expect(holdsOf(db, onlyDisputed)).resolves.toEqual([]);
        await role(db, "tenant_guard");

        const dispute = async (stagedGift: string) =>
          readRowId(
            (
              await db.query(
                `INSERT INTO public.staged_gift_holds
                   (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
                 SELECT tenant_id, id, donation_id, legal_entity_id, 'dispute_review', '{}'
                   FROM public.staged_gifts WHERE id = $1
                 RETURNING id`,
                [stagedGift],
              )
            ).rows[0],
          );

        const disputes = new Map([
          [gift, await dispute(gift)],
          [onlyDisputed, await dispute(onlyDisputed)],
        ]);

        for (const [kind, seesDisputes] of [
          ["finance", true],
          ["admin", true],
          ["development", false],
          ["mobilizer", false],
          ["member_care", false],
        ] as const) {
          const viewer = await staff(db, fx.A, kind);

          for (const [id, disputeHold] of disputes) {
            const read = await asCaller(db, viewer, HOLDS_SQL, [id]);

            expect(read.ok, `${kind}: ${read.message ?? ""}`).toBe(true);
            expect(read.rows.map(readRowId).toSorted(), kind).toEqual(
              [
                ...(id === gift ? other : []),
                ...(seesDisputes ? [disputeHold] : []),
              ].toSorted(),
            );
          }
        }
      }));

    it("a donor or worker membership of A, A's staff with no request headers, and A's staff assignment under a header naming B are refused 42501", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const gift = await heldGift(fx.A);

        for (const membershipRole of ["donor", "missionary"] as const) {
          const member = await memberOf(fx.A, membershipRole);
          const read = await asCaller(db, member, HOLDS_SQL, [gift]);

          expect(read.ok, membershipRole).toBe(false);
          expect(read.code, membershipRole).toBe("42501");
        }

        const headless = await asCaller(db, financeA, HOLDS_SQL, [gift], null);

        expect(headless.ok).toBe(false);
        expect(headless.code).toBe("42501");

        const forged = await asCaller(db, financeA, HOLDS_SQL, [gift], {
          "x-asym-tenant": fx.B.tenant,
          "x-asym-assignment": financeA.assignment,
        });

        expect(forged.ok).toBe(false);
        expect(forged.code).toBe("42501");
      }));

    it("organization A's staff read a held gift's designation lines with their line numbers and fee-cover flag on the session, and its adjustment fields; B's staff read none of them", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const financeA = await staff(db, fx.A, "finance");
        const financeB = await staff(db, fx.B, "finance");
        const feeA = await feeFund(db, fx.A);

        const intake = await giftIntake(db, fx.A, {
          lines: [
            { fund: fx.A.fund, amount: 2000 },
            { fund: feeA, amount: 90, fee: true },
          ],
        });

        await pay(db, intake);
        const gift = readStagedGift(await giftOf(db, intake.donationId)).id;

        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_adjustments (
             tenant_id, donation_id, adjustment_type, status, effective_values,
             reason, actor_profile_id, source_surface
           )
           VALUES ($1, $2, 'amount_correction', 'applied', '{"amountCents": 2090}'::jsonb,
                   'Bank statement differs', NULL, 'contribution_hub')`,
          [fx.A.tenant, intake.donationId],
        );

        const lines =
          "SELECT line_number, is_fee_cover FROM public.staged_gift_allocations WHERE staged_gift_id = $1 ORDER BY line_number";

        const adjustments =
          "SELECT adjustment_type, reason, actor_profile_id, source_surface FROM public.contribution_adjustments WHERE donation_id = $1";

        const ownLines = await asCaller(db, financeA, lines, [gift]);

        expect(ownLines.ok, ownLines.message).toBe(true);
        expect(ownLines.rows).toEqual([
          { line_number: 1, is_fee_cover: false },
          { line_number: 2, is_fee_cover: true },
        ]);

        const ownAdjustments = await asCaller(db, financeA, adjustments, [
          intake.donationId,
        ]);

        expect(ownAdjustments.ok, ownAdjustments.message).toBe(true);
        expect(ownAdjustments.rows).toEqual([
          {
            adjustment_type: "amount_correction",
            reason: "Bank statement differs",
            actor_profile_id: null,
            source_surface: "contribution_hub",
          },
        ]);

        for (const sql of [lines, adjustments]) {
          const read = await asCaller(db, financeB, sql, [
            sql === lines ? gift : intake.donationId,
          ]);

          expect(read.ok, read.message).toBe(true);
          expect(read.rows).toEqual([]);
        }
      }));

    it("the migration states its lock level, and its Down, in a rolled-back transaction, drops the holds reader and takes the five column grants away while every other column the detail reads stays readable", () =>
      inTx(db, async () => {
        expect(migrationText()).toMatch(
          /^-- Locks: [\s\S]*?^-- take no lock on any table:/m,
        );

        const down = downBody();

        expect(down).toBe(
          [
            "DROP FUNCTION IF EXISTS public.staff_staged_gift_holds(uuid);",
            "REVOKE SELECT (adjustment_type, reason, actor_profile_id, source_surface) ON public.contribution_adjustments FROM authenticated;",
            "REVOKE SELECT (line_number) ON public.staged_gift_allocations FROM authenticated;",
          ].join("\n"),
        );

        await role(db, null);
        await db.query(readText(down));

        expect(
          readRow(
            (await db.query("SELECT to_regprocedure($1) AS fn", [HOLDS_READER]))
              .rows[0],
          ).fn,
        ).toBeNull();

        for (const [table, columns] of GRANTED_HERE) {
          for (const column of columns) {
            await expect(readable(table, column), column).resolves.toBe(false);
          }
        }

        for (const [table, columns] of Object.entries(DETAIL_SESSION_READS)) {
          for (const column of columns.filter(
            (name) => !GRANTED_HERE.get(table)?.includes(name),
          )) {
            await expect(
              readable(table, column),
              `${table}.${column}`,
            ).resolves.toBe(true);
          }
        }
      }));
  },
);
