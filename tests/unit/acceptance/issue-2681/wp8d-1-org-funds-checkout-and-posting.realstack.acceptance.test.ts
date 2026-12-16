import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { createProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readCheckoutLink } from "../../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  admitHosts,
  asCaller,
  begin,
  begun,
  claim,
  configRead,
  feeFund,
  giftOf,
  inTx,
  outcomeOf,
  paymentIntent,
  readyOnlyHost,
  report,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  work,
} from "./wp8a-rest2a-harness";
import {
  readInteger,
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

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: public org-fund projection, checkout config, intake no-fallback & replay, R2 review, and R1 receipt snapshot (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function publicOrgFunds(host: string) {
      await role(db, null);
      await db.query("SAVEPOINT pub_org_funds");

      try {
        await db.query("SET LOCAL ROLE anon");

        return readRows(
          (
            await db.query(
              "SELECT * FROM public.list_public_organization_funds($1)",
              [host],
            )
          ).rows,
        );
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT pub_org_funds");
      }
    }

    async function world() {
      const fx = await seedTwoTenants(db);
      const hostsA = await admitHosts(db, fx.A);
      const hostsB = await admitHosts(db, fx.B);
      const feeA = await feeFund(db, fx.A);
      await feeFund(db, fx.B);
      const adminA = await staff(db, fx.A, "admin");
      const financeA = await staff(db, fx.A, "finance");
      const adminB = await staff(db, fx.B, "admin");
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '11-2233445' WHERE id = $1",
        [fx.A.entity],
      );

      return { fx, hostsA, hostsB, feeA, adminA, financeA, adminB };
    }

    it("list_public_organization_funds returns safe fields of active listed org funds (including bindingless entities) and excludes hidden, direct_link_only, closed, non-org, fee_cover, and other tenants", () =>
      inTx(db, async () => {
        const { fx, hostsA, hostsB, adminA, adminB } = await world();

        const listedWithBinding = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'General Fund', 'unrestricted', 'listed', 'Where needed most') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const listedNoBinding = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Second Entity Ministry', 'purpose_restricted', 'listed', 'International operations') AS r",
            [fx.A.tenant, fx.A.otherEntity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Direct Only Fund', 'unrestricted', 'direct_link_only', 'Direct note') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );
        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Hidden Starter', 'unrestricted', 'hidden', 'Hidden note') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const closedListed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Closed Listed', 'unrestricted', 'listed', 'Closed note') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed before listing check') AS r",
            [fx.A.tenant, closedListed.id],
          ),
        );
        outcomeOf(
          await asCaller(
            db,
            adminB,
            "SELECT public.create_organization_fund($1, $2, 'Org B Listed', 'unrestricted', 'listed', 'Org B note') AS r",
            [fx.B.tenant, fx.B.entity],
          ),
        );

        await role(db, null);
        await db.query(
          "UPDATE public.funds SET description = 'INTERNAL CARE NOTE' WHERE id = $1",
          [listedWithBinding.id],
        );

        const rows = await publicOrgFunds(hostsA.site);
        expect(rows).toEqual([
          {
            id: listedWithBinding.id,
            name: "General Fund",
            public_note: "Where needed most",
          },
          {
            id: listedNoBinding.id,
            name: "Second Entity Ministry",
            public_note: "International operations",
          },
        ]);
        expect(Object.keys(readRow(rows[0])).sort()).toEqual([
          "id",
          "name",
          "public_note",
        ]);
        expect(JSON.stringify(rows)).not.toContain("INTERNAL CARE NOTE");

        const readyHost = await readyOnlyHost(db, fx.A);
        await expect(publicOrgFunds(readyHost)).resolves.toEqual([]);
        await expect(
          publicOrgFunds("unknown.give.example.test"),
        ).resolves.toEqual([]);
        await expect(publicOrgFunds(hostsB.site)).resolves.toHaveLength(1);

        await role(db, null);

        const priv = readRow(
          (
            await db.query(
              `SELECT has_function_privilege('anon', 'public.list_public_organization_funds(text)', 'EXECUTE') AS can_exec,
                    has_table_privilege('anon', 'public.funds', 'SELECT') AS funds_select`,
            )
          ).rows[0],
        );

        expect(priv).toEqual({ can_exec: true, funds_select: false });
      }));

    it("checkout_giving_config returns f.name for active listed and direct_link_only org funds, empty for bindingless/hidden/closed/fee_cover/cross-tenant/mixed-entity, and no-fallback holds with one listed org fund", () =>
      inTx(db, async () => {
        const { fx, hostsA, feeA, adminA, adminB } = await world();

        const listed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Ministry General Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const directOnly = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Board Special Appeal', 'purpose_restricted', 'direct_link_only', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const hidden = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Hidden Fund', 'unrestricted', 'hidden', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const closed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Closed Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed for test') AS r",
            [fx.A.tenant, closed.id],
          ),
        );

        const bindingless = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Unbound Entity Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.otherEntity],
          ),
        );

        const orgBFund = outcomeOf(
          await asCaller(
            db,
            adminB,
            "SELECT public.create_organization_fund($1, $2, 'Org B Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.B.tenant, fx.B.entity],
          ),
        );

        await expect(
          configRead(db, hostsA.site, [{ fund: readText(listed.id) }]),
        ).resolves.toEqual([
          {
            connected_account_id: fx.A.account,
            way_back_host: null,
            recipient_name: "Ministry General Fund",
          },
        ]);
        await expect(
          configRead(db, hostsA.site, [{ fund: readText(directOnly.id) }]),
        ).resolves.toEqual([
          {
            connected_account_id: fx.A.account,
            way_back_host: null,
            recipient_name: "Board Special Appeal",
          },
        ]);

        for (const targets of [
          [{ fund: readText(hidden.id) }],
          [{ fund: readText(closed.id) }],
          [{ fund: readText(bindingless.id) }],
          [{ fund: feeA }],
          [{ fund: readText(orgBFund.id) }],
          [{ fund: randomUUID() }],
          [{ fund: readText(listed.id) }, { fund: readText(bindingless.id) }],
        ]) {
          await expect(configRead(db, hostsA.site, targets)).resolves.toEqual(
            [],
          );
        }

        const noTarget = await begin(db, { host: hostsA.site, lines: [] });
        expect(`${noTarget.code} ${noTarget.message}`).toBe(
          "22023 lines_invalid",
        );

        const unknownTarget = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: randomUUID(), amount: 1500 }],
        });

        expect(`${unknownTarget.code} ${unknownTarget.message}`).toBe(
          "22023 target_not_found",
        );

        const hiddenIntake = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: readText(hidden.id), amount: 1500 }],
        });

        expect(`${hiddenIntake.code} ${hiddenIntake.message}`).toBe(
          "22023 target_not_found",
        );

        const closedIntake = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: readText(closed.id), amount: 1500 }],
        });

        expect(`${closedIntake.code} ${closedIntake.message}`).toBe(
          "22023 target_not_found",
        );

        const bindinglessIntake = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: readText(bindingless.id), amount: 1500 }],
        });

        expect(`${bindinglessIntake.code} ${bindinglessIntake.message}`).toBe(
          "55000 binding_unavailable",
        );

        const mixedEntityIntake = await begin(db, {
          host: hostsA.site,
          lines: [
            { fund: readText(listed.id), amount: 1000 },
            { fund: readText(bindingless.id), amount: 1000 },
          ],
        });

        expect(`${mixedEntityIntake.code} ${mixedEntityIntake.message}`).toBe(
          "22023 lines_span_entities",
        );

        const feeIntake = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: feeA, amount: 1000 }],
        });

        expect(`${feeIntake.code} ${feeIntake.message}`).toBe(
          "22023 reserved_fund_line",
        );

        await role(db, null);

        const fallbackLines = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.donation_intake_lines WHERE tenant_id = $1 AND fund_id = $2",
                [fx.A.tenant, listed.id],
              )
            ).rows[0],
          ).n,
        );

        expect(fallbackLines).toBe(0);
      }));

    it("key replay after close returns stored gift (item 35), review keeps intake's closed/hidden fund and refuses new closed/hidden targets (R2), and posting stamps org-only restriction_class on gift_receipt_facts.lines_snapshot (R1)", () =>
      inTx(db, async () => {
        const { fx, hostsA, adminA, financeA } = await world();

        const orgFundA = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Relief Fund', 'purpose_restricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const orgFundB = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Active General', 'unrestricted', 'direct_link_only', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const hiddenOther = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Hidden Target', 'unrestricted', 'hidden', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const closedOther = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Closed Target', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed other fund') AS r",
            [fx.A.tenant, closedOther.id],
          ),
        );

        const clientKey = randomUUID();

        const contact = {
          email: uniqueEmail("donor"),
          first_name: "Grace",
          last_name: "Hopper",
        };

        const first = begun(
          await begin(db, {
            host: hostsA.site,
            key: clientKey,
            lines: [{ fund: readText(orgFundA.id), amount: 5000 }],
            contact,
          }),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Fund closed after donor began gift') AS r",
            [fx.A.tenant, orgFundA.id],
          ),
        );

        const replayed = begun(
          await begin(db, {
            host: hostsA.site,
            key: clientKey,
            lines: [{ fund: readText(orgFundA.id), amount: 5000 }],
            contact,
          }),
        );

        expect(replayed.outcome).toBe("replayed");
        expect(replayed.donation_id).toBe(first.donation_id);

        const pi = paymentIntent();
        const claimed = await claim(db, first.operation_id);
        await report(db, first.operation_id, readInteger(claimed.attempt), {
          result: "succeeded",
          provider_object_id: pi,
        });

        const event = await storeEvent(db, fx.A, {
          pi,
          amount: 5000,
          metadata: {
            asym_operation: first.operation_id,
            asym_intake: first.donation_id,
          },
        });

        expect((await work(db, event.id)).outcome).toBe("applied");

        const staged = readStagedGift(await giftOf(db, first.donation_id));

        const readUpdatedAt = async () => {
          await role(db, null);

          return readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                  [staged.id],
                )
              ).rows[0],
            ).u,
          );
        };

        const refusedClosedTarget = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            fx.A.tenant,
            staged.id,
            JSON.stringify([{ fund_id: closedOther.id, amount: 5000 }]),
            await readUpdatedAt(),
            "Attempt moving to closed fund",
          ],
        );

        expect(refusedClosedTarget.ok).toBe(false);
        expect(refusedClosedTarget.code).toBe("23514");
        expect(refusedClosedTarget.message).toBe(
          "staged_gift_allocation_fund_unavailable",
        );

        const refusedHiddenTarget = await asCaller(
          db,
          financeA,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            fx.A.tenant,
            staged.id,
            JSON.stringify([{ fund_id: hiddenOther.id, amount: 5000 }]),
            await readUpdatedAt(),
            "Attempt moving to hidden fund",
          ],
        );

        expect(refusedHiddenTarget.ok).toBe(false);
        expect(refusedHiddenTarget.code).toBe("23514");
        expect(refusedHiddenTarget.message).toBe(
          "staged_gift_allocation_fund_unavailable",
        );

        const keptIntakeFund = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              JSON.stringify([
                { fund_id: orgFundA.id, amount: 3000 },
                { fund_id: orgFundB.id, amount: 2000 },
              ]),
              await readUpdatedAt(),
              "Keep intake closed fund and split remainder to active fund",
            ],
          ),
        );

        expect(keptIntakeFund.allocation_status).toBe("split");

        const posted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              await readUpdatedAt(),
              randomUUID(),
              "Post org-fund gift after close",
            ],
          ),
        );

        expect(posted.receipt_eligibility).toBe("eligible");

        await role(db, null);

        const snapshot = readRow(
          (
            await db.query(
              "SELECT lines_snapshot FROM public.gift_receipt_facts WHERE id = $1",
              [posted.receipt_fact_id],
            )
          ).rows[0],
        ).lines_snapshot;

        expect(snapshot).toEqual([
          expect.objectContaining({
            fund_id: orgFundA.id,
            label: "Relief Fund",
            amount_cents: 3000,
            restriction_class: "purpose_restricted",
          }),
          expect.objectContaining({
            fund_id: orgFundB.id,
            label: "Active General",
            amount_cents: 2000,
            restriction_class: "unrestricted",
          }),
        ]);

        await role(db, null);

        const projectFundId = readRowId(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, public_visibility, restriction_class, is_active)
             VALUES ($1, $2, 'Water Project', 'project', 'direct_link_only', 'unrestricted', true) RETURNING id`,
              [fx.A.tenant, fx.A.entity],
            )
          ).rows[0],
        );

        const projGift = begun(
          await begin(db, {
            host: hostsA.site,
            lines: [{ fund: projectFundId, amount: 4000 }],
            fee: 150,
            contact: {
              email: uniqueEmail("projdonor"),
              first_name: "Alan",
              last_name: "Turing",
            },
          }),
        );

        const pi2 = paymentIntent();
        const cl2 = await claim(db, projGift.operation_id);
        await report(db, projGift.operation_id, readInteger(cl2.attempt), {
          result: "succeeded",
          provider_object_id: pi2,
        });

        const ev2 = await storeEvent(db, fx.A, {
          pi: pi2,
          amount: 4150,
          metadata: {
            asym_operation: projGift.operation_id,
            asym_intake: projGift.donation_id,
          },
        });

        expect((await work(db, ev2.id)).outcome).toBe("applied");

        const projStaged = readStagedGift(
          await giftOf(db, projGift.donation_id),
        );

        await role(db, null);

        const projUpd = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                [projStaged.id],
              )
            ).rows[0],
          ).u,
        );

        const projPosted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              projStaged.id,
              projUpd,
              randomUUID(),
              "Post non-org project fund gift",
            ],
          ),
        );

        await role(db, null);

        const projectLines = readRow(
          (
            await db.query(
              "SELECT lines_snapshot FROM public.gift_receipt_facts WHERE id = $1",
              [projPosted.receipt_fact_id],
            )
          ).rows[0],
        ).lines_snapshot;

        if (!Array.isArray(projectLines)) {
          throw new TypeError("Expected receipt lines");
        }

        const projSnapshot = readRows(projectLines);
        expect(projSnapshot).toHaveLength(2);

        for (const entry of projSnapshot) {
          expect(entry).not.toHaveProperty("restriction_class");
        }
      }));

    it("the signed-in repeat check, by designation on Core, accepts active listed/direct_link_only org funds, refuses hidden and closed funds with target_not_found, refuses the fee-cover fund as the designation, and keeps reserved_fund_line for it as a line", () =>
      inTx(db, async () => {
        const { fx, hostsA, feeA, adminA } = await world();

        const listed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Repeat Listed Org', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const directOnly = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Repeat Direct Org', 'unrestricted', 'direct_link_only', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const hidden = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Repeat Hidden Org', 'unrestricted', 'hidden', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const closed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Repeat Closed Org', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed before repeat check') AS r",
            [fx.A.tenant, closed.id],
          ),
        );

        const actorId = randomUUID();
        const actorEmail = `repeat-${actorId.slice(0, 8)}@example.test`;
        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [actorId, actorEmail],
        );
        await db.query(
          "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true)",
          [actorId, fx.A.tenant],
        );

        const checkRepeat = async (fundId: string, more: string[] = []) => {
          await role(db, null);
          await db.query("SAVEPOINT repeat_check");

          try {
            await db.query("SET LOCAL ROLE service_role");

            const res = await db.query(
              "SELECT public.signed_in_gift_for_fund($1::uuid, 'check', $2::jsonb) AS r",
              [
                fundId,
                JSON.stringify({
                  host: hostsA.site,
                  key: randomUUID(),
                  lines: [fundId, ...more].map((fund_id) => ({
                    fund_id,
                    amount: 2500,
                  })),
                  fee_cover: 0,
                  actor: {
                    user_id: actorId,
                    email: actorEmail,
                    email_confirmed: true,
                  },
                  provider: {},
                }),
              ],
            );

            return { ok: true as const, r: readRow(res.rows[0]).r };
          } catch (error) {
            if (!isRecord(error)) {
              throw error;
            }

            return {
              ok: false as const,
              code: error.code,
              message: error.message,
            };
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT repeat_check");
            await role(db, null);
          }
        };

        await expect(checkRepeat(readText(listed.id))).resolves.toEqual({
          ok: true,
          r: { state: "clear" },
        });
        await expect(checkRepeat(readText(directOnly.id))).resolves.toEqual({
          ok: true,
          r: { state: "clear" },
        });
        await expect(checkRepeat(readText(hidden.id))).resolves.toEqual({
          ok: false,
          code: "22023",
          message: "target_not_found",
        });
        await expect(checkRepeat(readText(closed.id))).resolves.toEqual({
          ok: false,
          code: "22023",
          message: "target_not_found",
        });
        await expect(checkRepeat(feeA)).resolves.toEqual({
          ok: false,
          code: "22023",
          message: "target_not_found",
        });
        await expect(checkRepeat(readText(listed.id), [feeA])).resolves.toEqual(
          {
            ok: false,
            code: "22023",
            message: "reserved_fund_line",
          },
        );
      }));

    it("R5: list_public_organization_funds orders by public name and id only, ignoring internal shortcut_rank pin order", () =>
      inTx(db, async () => {
        const { fx, hostsA, adminA } = await world();

        const alpha = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Alpha Ministry', 'unrestricted', 'listed', 'First alphabetically') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const zeta = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Zeta Ministry', 'unrestricted', 'listed', 'Pinned first internally') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, [zeta.id, alpha.id]],
          ),
        );

        const rows = await publicOrgFunds(hostsA.site);
        expect(rows.map((r) => r.name)).toEqual([
          "Alpha Ministry",
          "Zeta Ministry",
        ]);
      }));

    it("R7: review of a staged gift containing a closed or hidden intake fund permits keeping or lowering that fund, and refuses raising its amount or adding extra lines to it", () =>
      inTx(db, async () => {
        const { fx, hostsA, adminA, financeA } = await world();

        const fundY = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Active Companion Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        for (const mode of ["closed", "hidden"] as const) {
          const fundX = outcomeOf(
            await asCaller(
              db,
              adminA,
              "SELECT public.create_organization_fund($1, $2, $3, 'purpose_restricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity, `Unavailable ${mode} Fund`],
            ),
          );

          const intake = begun(
            await begin(db, {
              host: hostsA.site,
              lines: [
                { fund: readText(fundX.id), amount: 5000 },
                { fund: readText(fundY.id), amount: 5000 },
              ],
              contact: {
                email: uniqueEmail(`r7-${mode}`),
                first_name: "Ada",
                last_name: "Lovelace",
              },
            }),
          );

          if (mode === "closed") {
            outcomeOf(
              await asCaller(
                db,
                adminA,
                "SELECT public.close_organization_fund($1, $2, 'Closed after split intake') AS r",
                [fx.A.tenant, fundX.id],
              ),
            );
          } else {
            outcomeOf(
              await asCaller(
                db,
                adminA,
                "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', 'Hidden after split intake') AS r",
                [fx.A.tenant, fundX.id],
              ),
            );
          }

          const pi = paymentIntent();
          const cl = await claim(db, intake.operation_id);
          await report(db, intake.operation_id, readInteger(cl.attempt), {
            result: "succeeded",
            provider_object_id: pi,
          });

          const ev = await storeEvent(db, fx.A, {
            pi,
            amount: 10_000,
            metadata: {
              asym_operation: intake.operation_id,
              asym_intake: intake.donation_id,
            },
          });

          expect((await work(db, ev.id)).outcome).toBe("applied");

          const staged = readStagedGift(await giftOf(db, intake.donation_id));

          const readUpd = async () => {
            await role(db, null);

            return readText(
              readRow(
                (
                  await db.query(
                    "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                    [staged.id],
                  )
                ).rows[0],
              ).u,
            );
          };

          const raised = await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              JSON.stringify([{ fund_id: fundX.id, amount: 10_000 }]),
              await readUpd(),
              `Attempt raising ${mode} fund from 5000 to 10000`,
            ],
          );

          expect(raised.ok, `${mode} raise`).toBe(false);
          expect(raised.code, `${mode} raise`).toBe("23514");
          expect(raised.message, `${mode} raise`).toBe(
            "staged_gift_allocation_fund_unavailable",
          );

          const extraLine = await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              JSON.stringify([
                { fund_id: fundX.id, amount: 2500 },
                { fund_id: fundX.id, amount: 2500 },
                { fund_id: fundY.id, amount: 5000 },
              ]),
              await readUpd(),
              `Attempt splitting ${mode} fund into two lines`,
            ],
          );

          expect(extraLine.ok, `${mode} extra line`).toBe(false);
          expect(extraLine.code, `${mode} extra line`).toBe("23514");
          expect(extraLine.message, `${mode} extra line`).toBe(
            "staged_gift_allocation_fund_unavailable",
          );

          const keptEqual = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                JSON.stringify([
                  { fund_id: fundX.id, amount: 5000 },
                  { fund_id: fundY.id, amount: 5000 },
                ]),
                await readUpd(),
                `Keep ${mode} fund unchanged`,
              ],
            ),
          );

          expect(keptEqual.allocation_status).toBe("split");

          const lowered = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                JSON.stringify([
                  { fund_id: fundX.id, amount: 3000 },
                  { fund_id: fundY.id, amount: 7000 },
                ]),
                await readUpd(),
                `Lower ${mode} fund and shift remainder to active fund`,
              ],
            ),
          );

          expect(lowered.allocation_status).toBe("split");

          const posted = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                await readUpd(),
                randomUUID(),
                `Post after ${mode} review`,
              ],
            ),
          );

          expect(posted.posted_gift_id).toBeTruthy();

          await role(db, null);

          const postedCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                  [staged.id],
                )
              ).rows[0],
            ).n,
          );

          expect(postedCount).toBe(1);
        }
      }));

    it("A3: after moving a split gift out of closed fund A to B, a second review may restore A up to the donor's own intake amount and line count, refuses one cent or one line above it, and posts once with both funds", () =>
      inTx(db, async () => {
        const { fx, hostsA, adminA, financeA } = await world();

        const fundA = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'A3 Closed Fund A', 'purpose_restricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const fundB = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'A3 Active Fund B', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const intake = begun(
          await begin(db, {
            host: hostsA.site,
            lines: [
              { fund: readText(fundA.id), amount: 5000 },
              { fund: readText(fundB.id), amount: 5000 },
            ],
            contact: {
              email: uniqueEmail("a3restore"),
              first_name: "Grace",
              last_name: "Hopper",
            },
          }),
        );

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Close A before first review') AS r",
            [fx.A.tenant, fundA.id],
          ),
        );

        const pi = paymentIntent();
        const cl = await claim(db, intake.operation_id);
        await report(db, intake.operation_id, readInteger(cl.attempt), {
          result: "succeeded",
          provider_object_id: pi,
        });

        const ev = await storeEvent(db, fx.A, {
          pi,
          amount: 10_000,
          metadata: {
            asym_operation: intake.operation_id,
            asym_intake: intake.donation_id,
          },
        });

        expect((await work(db, ev.id)).outcome).toBe("applied");

        const staged = readStagedGift(await giftOf(db, intake.donation_id));

        const readUpd = async () => {
          await role(db, null);

          return readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                  [staged.id],
                )
              ).rows[0],
            ).u,
          );
        };

        const reviewErrorDetail = async (
          allocations: unknown[],
          reason: string,
        ) => {
          const upd = await readUpd();
          await role(db, null);
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
            [
              JSON.stringify({
                sub: financeA.user,
                role: "authenticated",
                session_id: await createProviderSession(db, financeA.user),
              }),
              JSON.stringify({
                "x-asym-tenant": financeA.tenant,
                "x-asym-assignment": financeA.assignment,
              }),
            ],
          );
          await role(db, "authenticated");
          await db.query("SAVEPOINT a3_probe");

          let err: { code?: string; message?: string; detail?: string } | null =
            null;

          try {
            await db.query(
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                JSON.stringify(allocations),
                upd,
                reason,
              ],
            );
          } catch (error) {
            if (!isRecord(error)) {
              throw error;
            }

            err = {
              code: error.code === undefined ? undefined : readText(error.code),
              message:
                error.message === undefined
                  ? undefined
                  : readText(error.message),
              detail:
                error.detail === undefined ? undefined : readText(error.detail),
            };
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT a3_probe");
            await role(db, null);
          }

          return err;
        };

        const movedAllToB = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              JSON.stringify([{ fund_id: fundB.id, amount: 10_000 }]),
              await readUpd(),
              "First review moves all $100 to B",
            ],
          ),
        );

        expect(movedAllToB.allocation_status).toBe("corrected");

        const oneCentOver = await reviewErrorDetail(
          [
            { fund_id: fundA.id, amount: 5001 },
            { fund_id: fundB.id, amount: 4999 },
          ],
          "Attempt restoring one cent above donor intake",
        );

        expect(oneCentOver?.code).toBe("23514");
        expect(oneCentOver?.message).toBe(
          "staged_gift_allocation_fund_unavailable",
        );
        expect(oneCentOver?.detail).toContain("above what the donor gave it");

        const oneLineOver = await reviewErrorDetail(
          [
            { fund_id: fundA.id, amount: 2500 },
            { fund_id: fundA.id, amount: 2500 },
            { fund_id: fundB.id, amount: 5000 },
          ],
          "Attempt restoring two lines for A",
        );

        expect(oneLineOver?.code).toBe("23514");
        expect(oneLineOver?.message).toBe(
          "staged_gift_allocation_fund_unavailable",
        );
        expect(oneLineOver?.detail).toContain("above what the donor gave it");

        const restoredSplit = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              JSON.stringify([
                { fund_id: fundA.id, amount: 5000 },
                { fund_id: fundB.id, amount: 5000 },
              ]),
              await readUpd(),
              "Second review restores donor split to A and B",
            ],
          ),
        );

        expect(restoredSplit.allocation_status).toBe("split");

        const posted = outcomeOf(
          await asCaller(
            db,
            financeA,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
            [
              fx.A.tenant,
              staged.id,
              await readUpd(),
              randomUUID(),
              "Post after restoring donor split",
            ],
          ),
        );

        expect(posted.posted_gift_id).toBeTruthy();

        await role(db, null);

        const postedCount = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                [staged.id],
              )
            ).rows[0],
          ).n,
        );

        expect(postedCount).toBe(1);

        const postedLines = (
          await db.query(
            `SELECT fund_id, amount::int AS amount
               FROM public.posted_gift_lines
              WHERE posted_gift_id = $1
              ORDER BY line_number`,
            [posted.posted_gift_id],
          )
        ).rows;

        expect(postedLines).toEqual([
          { fund_id: fundB.id, amount: 5000 },
          { fund_id: fundA.id, amount: 5000 },
        ]);
      }));

    it("R8d: isolated tenant with strictly one listed organization-level fund never falls back to it on empty target, ?fund=general, or unknown UUID", () =>
      inTx(db, async () => {
        const { fx, hostsA, adminA } = await world();

        const soleListed = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Sole General Fund', 'unrestricted', 'listed', 'Only listed org fund') AS r",
            [fx.A.tenant, fx.A.entity],
          ),
        );

        const publicList = await publicOrgFunds(hostsA.site);
        expect(publicList).toHaveLength(1);
        expect(publicList[0]?.id).toBe(soleListed.id);

        await role(db, null);

        const totalListedInTenant = readInteger(
          readRow(
            (
              await db.query(
                `SELECT count(*)::int AS n FROM public.funds
              WHERE tenant_id = $1 AND public_visibility = 'listed'`,
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(totalListedInTenant).toBe(1);

        expect(readCheckoutLink({}).target).toBeNull();
        expect(readCheckoutLink({ fund: "general" }).target).toBeNull();
        expect(readCheckoutLink({ fund_id: "general" }).target).toBeNull();
        expect(readCheckoutLink({ fund_id: "not-a-uuid" }).target).toBeNull();

        const noTarget = await begin(db, { host: hostsA.site, lines: [] });
        expect(`${noTarget.code} ${noTarget.message}`).toBe(
          "22023 lines_invalid",
        );

        const unknownTarget = await begin(db, {
          host: hostsA.site,
          lines: [{ fund: randomUUID(), amount: 2000 }],
        });

        expect(`${unknownTarget.code} ${unknownTarget.message}`).toBe(
          "22023 target_not_found",
        );

        await role(db, null);

        const soleLines = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.donation_intake_lines WHERE tenant_id = $1 AND fund_id = $2",
                [fx.A.tenant, soleListed.id],
              )
            ).rows[0],
          ).n,
        );

        expect(soleLines).toBe(0);
      }));
  },
);
