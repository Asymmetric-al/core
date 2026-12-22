import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { readColumn } from "../../../fixtures/pg-results";
import { createProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  feeFund,
  inTx,
  missionary,
  outcomeOf,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const R1_MESSAGE =
  "This fund has received a gift. Close this fund and open another to use a different restriction class.";

const A4_NAME_LOCK_MESSAGE =
  "This fund has received a gift. Close this fund and open another to change what it is for.";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: governed organization-level fund commands, shortcuts, reasons, and authority isolation (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function memberOf(
      side: Side,
      memberRole: "missionary" | "donor",
    ): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail(memberRole)],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, is_tenant_admin)
           VALUES ($1, $2, $3, true, false) RETURNING id`,
            [user, side.tenant, memberRole],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function ungrantedOperator(tenant: string): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("operator")],
      );
      await db.query(
        `INSERT INTO authz.platform_operators (user_id, added_by, reason)
         VALUES ($1, 'wp8d-test', 'Ungranted operator check')`,
        [user],
      );

      return { user, assignment: randomUUID(), tenant };
    }

    async function createOrgFund(
      caller: Staff,
      tenantId: string,
      entityId: string | null,
      name: string,
      restrictionClass: string | null = "unrestricted",
      visibility: string | null = "hidden",
      publicNote: string | null = null,
    ) {
      return await asCaller(
        db,
        caller,
        "SELECT public.create_organization_fund($1, $2, $3, $4, $5, $6) AS r",
        [tenantId, entityId, name, restrictionClass, visibility, publicNote],
      );
    }

    it("tenant_admin creates unrestricted and purpose_restricted org funds, edits pre-gift, refuses post-gift restriction_class edit with R1 text, and audits every write", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");
        const feeA = await feeFund(db, fx.A);

        const createdUnrestricted = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "  General Ministry Fund  ",
            null,
            null,
            "  Supports core ministry operations.  ",
          ),
        );

        expect(createdUnrestricted).toMatchObject({
          tenant_id: fx.A.tenant,
          legal_entity_id: fx.A.entity,
          name: "General Ministry Fund",
          fund_kind: "organization",
          public_visibility: "hidden",
          restriction_class: "unrestricted",
          public_note: "Supports core ministry operations.",
          is_active: true,
          shortcut_rank: null,
        });

        const createdRestricted = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "Disaster Response Fund",
            "purpose_restricted",
            "listed",
            "Emergency relief for field teams.",
          ),
        );

        expect(createdRestricted).toMatchObject({
          restriction_class: "purpose_restricted",
          public_visibility: "listed",
          fund_kind: "organization",
        });

        const fundId = readText(createdUnrestricted.id);

        const editedPreGift = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              fundId,
              "Renamed Ministry Fund",
              "Updated public note",
              "purpose_restricted",
            ],
          ),
        );

        expect(editedPreGift).toMatchObject({
          id: fundId,
          name: "Renamed Ministry Fund",
          public_note: "Updated public note",
          restriction_class: "purpose_restricted",
        });

        await role(db, null);

        const donorParty = readText(
          readRow(
            (
              await db.query(
                "SELECT public.donor_party_for_insert($1, NULL, 'First Donor', NULL) AS p",
                [fx.A.tenant],
              )
            ).rows[0],
          ).p,
        );

        const donorId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'First Donor') RETURNING id",
              [fx.A.tenant, donorParty],
            )
          ).rows[0],
        );

        await db.query(
          `INSERT INTO public.donations
             (tenant_id, donor_id, fund_id, amount, currency, status)
           VALUES ($1, $2, $3, 5000, 'usd', 'completed')`,
          [fx.A.tenant, donorId, fundId],
        );

        const refusedEdit = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, $3, $4, $5) AS r",
          [
            fx.A.tenant,
            fundId,
            "Renamed Ministry Fund",
            "Updated public note",
            "unrestricted",
          ],
        );

        expect(refusedEdit.ok).toBe(false);
        expect(refusedEdit.code).toBe("23514");
        expect(refusedEdit.message).toBe(R1_MESSAGE);

        const sameClassNoteEdit = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5) AS r",
            [
              fx.A.tenant,
              fundId,
              "Renamed Ministry Fund",
              "Still same restriction class and name",
              "purpose_restricted",
            ],
          ),
        );

        expect(sameClassNoteEdit).toMatchObject({
          name: "Renamed Ministry Fund",
          public_note: "Still same restriction class and name",
          restriction_class: "purpose_restricted",
        });

        const nonOrgRefusal = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, $3, $4, $5) AS r",
          [fx.A.tenant, fx.A.fund, "Should Fail", null, "purpose_restricted"],
        );

        expect(nonOrgRefusal.ok).toBe(false);
        expect(nonOrgRefusal.code).toBe("23514");

        const feeRefusal = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, $3, $4, $5) AS r",
          [fx.A.tenant, feeA, "Fee Hack", null, "purpose_restricted"],
        );

        expect(feeRefusal.ok).toBe(false);
        expect(feeRefusal.code).toBe("23514");

        await role(db, null);

        const audits = readRows(
          (
            await db.query(
              `SELECT action, resource_id, details FROM public.audit_logs
              WHERE tenant_id = $1 AND resource_id = $2
              ORDER BY action`,
              [fx.A.tenant, fundId],
            )
          ).rows,
        );

        expect(audits.map((a) => a.action)).toEqual([
          "organization_fund_created",
          "organization_fund_updated",
          "organization_fund_updated",
        ]);

        const updatedNotes = audits
          .filter((a) => a.action === "organization_fund_updated")
          .map((a) => readText(readColumn(a.details, "after", "public_note")))
          .sort();

        expect(updatedNotes).toEqual([
          "Still same restriction class and name",
          "Updated public note",
        ]);

        let entityChangeCode = "";
        await db.query("SAVEPOINT entity_lock");

        try {
          await db.query(
            "UPDATE public.funds SET legal_entity_id = $2 WHERE id = $1",
            [fundId, fx.A.otherEntity],
          );
        } catch (error) {
          if (!isRecord(error)) {
            throw error;
          }

          entityChangeCode = readText(error.code ?? "");
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT entity_lock");
        }

        expect(entityChangeCode).toBe("23503");

        let deleteHistoryCode = "";
        await db.query("SAVEPOINT delete_history");

        try {
          await db.query("DELETE FROM public.funds WHERE id = $1", [fundId]);
        } catch (error) {
          if (!isRecord(error)) {
            throw error;
          }

          deleteHistoryCode = readText(error.code ?? "");
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT delete_history");
        }

        expect(deleteHistoryCode).toBe("23503");
      }));

    it("leaves absent fields unchanged on update_organization_fund and clears public_note only on explicit empty string or p_clear_public_note=true (R6)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");

        const created = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "Initial Fund Name",
            "unrestricted",
            "listed",
            "Original donor note",
          ),
        );

        const fundId = readText(created.id);

        const renameOnly = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
            [fx.A.tenant, fundId, "Renamed Only", null, null, false],
          ),
        );

        expect(renameOnly).toMatchObject({
          id: fundId,
          name: "Renamed Only",
          public_note: "Original donor note",
          restriction_class: "unrestricted",
        });

        const noteOnly = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
            [fx.A.tenant, fundId, null, "  Replaced note  ", null, false],
          ),
        );

        expect(noteOnly).toMatchObject({
          id: fundId,
          name: "Renamed Only",
          public_note: "Replaced note",
          restriction_class: "unrestricted",
        });

        const clearViaEmpty = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
            [fx.A.tenant, fundId, null, "", null, false],
          ),
        );

        expect(clearViaEmpty).toMatchObject({
          id: fundId,
          name: "Renamed Only",
          public_note: null,
          restriction_class: "unrestricted",
        });

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
            [fx.A.tenant, fundId, null, "Note before flag clear", null, false],
          ),
        );

        const clearViaFlag = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
            [fx.A.tenant, fundId, null, null, null, true],
          ),
        );

        expect(clearViaFlag).toMatchObject({
          id: fundId,
          name: "Renamed Only",
          public_note: null,
          restriction_class: "unrestricted",
        });

        const conflictingClear = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
          [fx.A.tenant, fundId, null, "Non-empty note", null, true],
        );

        expect(conflictingClear.ok).toBe(false);
        expect(conflictingClear.code).toBe("22023");
      }));

    it("A4: purpose_restricted fund with money history refuses rename with plain sentence and hint while allowing public_note edits; unrestricted fund stays renamable post-gift; combined class+name change is refused on before and after class", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");

        const purposeFund = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "School fees",
            "purpose_restricted",
            "listed",
            "Tuition for village students",
          ),
        );

        const unrestrictedFund = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "General Operations",
            "unrestricted",
            "listed",
            "Where needed most",
          ),
        );

        const preGiftPurposeRename = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, NULL, NULL, false) AS r",
            [fx.A.tenant, purposeFund.id, "School fees 2026"],
          ),
        );

        expect(preGiftPurposeRename.name).toBe("School fees 2026");

        await role(db, null);

        const partyId = readText(
          readRow(
            (
              await db.query(
                "SELECT public.donor_party_for_insert($1, NULL, 'A4 Donor', NULL) AS p",
                [fx.A.tenant],
              )
            ).rows[0],
          ).p,
        );

        const donorId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'A4 Donor') RETURNING id",
              [fx.A.tenant, partyId],
            )
          ).rows[0],
        );

        for (const fId of [purposeFund.id, unrestrictedFund.id]) {
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status)
             VALUES ($1, $2, $3, 5000, 'usd', 'completed')`,
            [fx.A.tenant, donorId, fId],
          );
        }

        const updateProbe = async (params: unknown[]) => {
          await role(db, null);
          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true),
                    set_config('app.current_tenant_id', '', true)`,
            [
              JSON.stringify({
                sub: adminA.user,
                role: "authenticated",
                session_id: await createProviderSession(db, adminA.user),
              }),
              JSON.stringify({
                "x-asym-tenant": adminA.tenant,
                "x-asym-assignment": adminA.assignment,
              }),
            ],
          );
          await role(db, "authenticated");
          await db.query("SAVEPOINT a4_probe");

          let err: { code?: string; message?: string; hint?: string } | null =
            null;

          try {
            await db.query(
              "SELECT public.update_organization_fund($1, $2, $3, $4, $5, $6) AS r",
              params,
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
              hint: error.hint === undefined ? undefined : readText(error.hint),
            };
          } finally {
            await db.query("ROLLBACK TO SAVEPOINT a4_probe");
            await role(db, null);
          }

          return err;
        };

        const purposeRenameErr = await updateProbe([
          fx.A.tenant,
          purposeFund.id,
          "Building repairs",
          null,
          null,
          false,
        ]);

        expect(purposeRenameErr?.code).toBe("23514");
        expect(purposeRenameErr?.message).toBe(A4_NAME_LOCK_MESSAGE);
        expect(purposeRenameErr?.hint).toBe("fund_purpose_name_locked");

        const purposeNoteOk = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, NULL, $3, NULL, false) AS r",
            [fx.A.tenant, purposeFund.id, "Updated note for tuition program"],
          ),
        );

        expect(purposeNoteOk).toMatchObject({
          name: "School fees 2026",
          public_note: "Updated note for tuition program",
          restriction_class: "purpose_restricted",
        });

        const purposeClassAndNameErr = await updateProbe([
          fx.A.tenant,
          purposeFund.id,
          "Building repairs",
          null,
          "unrestricted",
          false,
        ]);

        expect(purposeClassAndNameErr?.code).toBe("23514");

        const unrestrictedClassAndNameErr = await updateProbe([
          fx.A.tenant,
          unrestrictedFund.id,
          "Converted Purpose Name",
          null,
          "purpose_restricted",
          false,
        ]);

        expect(unrestrictedClassAndNameErr?.code).toBe("23514");

        const unrestrictedRenameOk = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.update_organization_fund($1, $2, $3, $4, NULL, false) AS r",
            [
              fx.A.tenant,
              unrestrictedFund.id,
              "General Ministry Support",
              "Updated unrestricted note",
            ],
          ),
        );

        expect(unrestrictedRenameOk).toMatchObject({
          name: "General Ministry Support",
          public_note: "Updated unrestricted note",
          restriction_class: "unrestricted",
        });
      }));

    it("T1: a fund whose only money came by an applied correction (effective_values fundId or a designation line) has money history, so its restriction class change and its purpose-restricted rename are refused with 23514", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");

        const classFund = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "Correction Destination",
            "unrestricted",
            "listed",
          ),
        );

        const purposeFund = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "Well repairs",
            "purpose_restricted",
            "listed",
          ),
        );

        await role(db, null);

        const partyId = readText(
          readRow(
            (
              await db.query(
                "SELECT public.donor_party_for_insert($1, NULL, 'T1 Donor', NULL) AS p",
                [fx.A.tenant],
              )
            ).rows[0],
          ).p,
        );

        const donorId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'T1 Donor') RETURNING id",
              [fx.A.tenant, partyId],
            )
          ).rows[0],
        );

        const giftTo = async (amount: number) =>
          readRowId(
            (
              await db.query(
                `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status)
               VALUES ($1, $2, $3, $4, 'usd', 'completed') RETURNING id`,
                [fx.A.tenant, donorId, fx.A.fund, amount],
              )
            ).rows[0],
          );

        const wholeGift = await giftTo(5000);
        const splitGift = await giftTo(4000);

        await db.query(
          `INSERT INTO public.contribution_adjustments
             (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
           VALUES ($1, $2, 'fund_correction', 'applied',
                   pg_catalog.jsonb_build_object('fundId', $3::TEXT),
                   'Donor asked to move the gift', 'contribution_hub')`,
          [fx.A.tenant, wholeGift, classFund.id],
        );
        await db.query(
          `INSERT INTO public.contribution_adjustments
             (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
           VALUES ($1, $2, 'allocation_correction', 'applied',
                   pg_catalog.jsonb_build_object('designationLines', pg_catalog.jsonb_build_array(
                     pg_catalog.jsonb_build_object('id', 'line-1', 'amountCents', 2500, 'fundId', $3::TEXT, 'missionaryId', NULL, 'memo', NULL),
                     pg_catalog.jsonb_build_object('id', 'line-2', 'amountCents', 1500, 'fundId', $4::TEXT, 'missionaryId', NULL, 'memo', NULL))),
                   'Donor split the gift', 'contribution_hub')`,
          [fx.A.tenant, splitGift, purposeFund.id, fx.A.fund],
        );

        const classChange = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, NULL, NULL, $3, false) AS r",
          [fx.A.tenant, classFund.id, "purpose_restricted"],
        );

        expect(classChange.ok).toBe(false);
        expect(classChange.code).toBe("23514");
        expect(classChange.message).toBe(R1_MESSAGE);

        const purposeRename = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, $3, NULL, NULL, false) AS r",
          [fx.A.tenant, purposeFund.id, "Building repairs"],
        );

        expect(purposeRename.ok).toBe(false);
        expect(purposeRename.code).toBe("23514");
        expect(purposeRename.message).toBe(A4_NAME_LOCK_MESSAGE);

        const purposeClassChange = await asCaller(
          db,
          adminA,
          "SELECT public.update_organization_fund($1, $2, NULL, NULL, $3, false) AS r",
          [fx.A.tenant, purposeFund.id, "unrestricted"],
        );

        expect(purposeClassChange.ok).toBe(false);
        expect(purposeClassChange.code).toBe("23514");
        expect(purposeClassChange.message).toBe(R1_MESSAGE);

        await role(db, null);

        const stored = (
          await db.query(
            "SELECT id, name, restriction_class FROM public.funds WHERE id = ANY($1::uuid[]) ORDER BY name",
            [[classFund.id, purposeFund.id]],
          )
        ).rows;

        expect(stored).toEqual([
          {
            id: classFund.id,
            name: "Correction Destination",
            restriction_class: "unrestricted",
          },
          {
            id: purposeFund.id,
            name: "Well repairs",
            restriction_class: "purpose_restricted",
          },
        ]);
      }));

    it("saves 2 of 5 pins, reorders existing pins, refuses 2D arrays, saves 0 pins with strictly 5 active funds, then adds 2 more for 6-pin and 7th-pin cap checks, and drops pin atomically on close", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");

        await role(db, null);

        const initialActiveOrgCount = readInteger(
          readRow(
            (
              await db.query(
                `SELECT count(*)::int AS n FROM public.funds
              WHERE tenant_id = $1 AND fund_kind = 'organization' AND is_active IS TRUE`,
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(initialActiveOrgCount).toBe(0);

        const ids: string[] = [];

        for (let i = 1; i <= 5; i += 1) {
          const created = outcomeOf(
            await createOrgFund(
              adminA,
              fx.A.tenant,
              fx.A.entity,
              `Org Fund ${i}`,
              "unrestricted",
              "listed",
              null,
            ),
          );

          ids.push(readText(created.id));
        }

        await role(db, null);

        const fiveActiveCount = readInteger(
          readRow(
            (
              await db.query(
                `SELECT count(*)::int AS n FROM public.funds
              WHERE tenant_id = $1 AND fund_kind = 'organization' AND is_active IS TRUE`,
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(fiveActiveCount).toBe(5);

        const twoOfFive = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, [ids[2], ids[0]]],
          ),
        );

        expect(twoOfFive).toMatchObject({
          count: 2,
          shortcut_fund_ids: [ids[2], ids[0]],
        });

        const reorderedPins = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, [ids[0], ids[2]]],
          ),
        );

        expect(reorderedPins).toMatchObject({
          count: 2,
          shortcut_fund_ids: [ids[0], ids[2]],
        });

        await role(db, null);

        const storedReorder = (
          await db.query(
            `SELECT id, shortcut_rank FROM public.funds
              WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL
              ORDER BY shortcut_rank ASC`,
            [fx.A.tenant],
          )
        ).rows;

        expect(storedReorder).toEqual([
          { id: ids[0], shortcut_rank: 1 },
          { id: ids[2], shortcut_rank: 2 },
        ]);

        const nestedArrayRefused = await asCaller(
          db,
          adminA,
          "SELECT public.set_organization_fund_shortcuts($1, ARRAY[ARRAY[$2::uuid], ARRAY[$3::uuid]]) AS r",
          [fx.A.tenant, ids[0], ids[1]],
        );

        expect(nestedArrayRefused.ok).toBe(false);
        expect(nestedArrayRefused.code).toBe("22023");
        expect(nestedArrayRefused.message).toBe("fund_shortcut_invalid");

        const zeroPins = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, []],
          ),
        );

        expect(zeroPins).toMatchObject({ count: 0, shortcut_fund_ids: [] });

        for (let i = 6; i <= 7; i += 1) {
          const created = outcomeOf(
            await createOrgFund(
              adminA,
              fx.A.tenant,
              fx.A.entity,
              `Org Fund ${i}`,
              "unrestricted",
              "listed",
              null,
            ),
          );

          ids.push(readText(created.id));
        }

        const sevenRefused = await asCaller(
          db,
          adminA,
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, ids],
        );

        expect(sevenRefused.ok).toBe(false);
        expect(sevenRefused.code).toBe("23514");

        const sixPins = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, ids.slice(0, 6)],
          ),
        );

        expect(sixPins).toMatchObject({
          count: 6,
          shortcut_fund_ids: ids.slice(0, 6),
        });

        const seventhPinRefused = await asCaller(
          db,
          adminA,
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[6]],
        );

        expect(seventhPinRefused.ok).toBe(false);
        expect(seventhPinRefused.code).toBe("23514");

        const badTexts = [
          null,
          "",
          "   ",
          "\u00A0\u2000\u3000\uFEFF",
          "\u200B\u200C\u200D\u2060",
          "ab",
          "a\u200Bb",
          "Valid\u0007Reason",
          "Valid\u202EReason",
          "Valid\u2066Reason",
          "Valid\u061CReason",
          "Line\nBreak",
        ];

        for (const bad of badTexts) {
          const hideBad = await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', $3) AS r",
            [fx.A.tenant, ids[0], bad],
          );

          expect(hideBad.ok, `hide:${JSON.stringify(bad)}`).toBe(false);
          expect(hideBad.code, `hide:${JSON.stringify(bad)}`).toBe("22023");

          const closeBad = await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, $3) AS r",
            [fx.A.tenant, ids[1], bad],
          );

          expect(closeBad.ok, `close:${JSON.stringify(bad)}`).toBe(false);
          expect(closeBad.code, `close:${JSON.stringify(bad)}`).toBe("22023");
        }

        const hiddenOk = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', $3) AS r",
            [fx.A.tenant, ids[0], "  Temporarily paused for board review  "],
          ),
        );

        expect(hiddenOk).toMatchObject({ public_visibility: "hidden" });

        const closedPinned = outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, $3) AS r",
            [fx.A.tenant, ids[1], "Initiative completed in 2026"],
          ),
        );

        expect(closedPinned).toMatchObject({
          id: ids[1],
          is_active: false,
          shortcut_rank: null,
          pin_removed: true,
          remaining_shortcut_fund_ids: [ids[0], ids[2], ids[3], ids[4], ids[5]],
        });

        await role(db, null);

        const remaining = (
          await db.query(
            `SELECT id, shortcut_rank FROM public.funds
              WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL
              ORDER BY shortcut_rank ASC`,
            [fx.A.tenant],
          )
        ).rows;

        expect(remaining).toEqual([
          { id: ids[0], shortcut_rank: 1 },
          { id: ids[2], shortcut_rank: 2 },
          { id: ids[3], shortcut_rank: 3 },
          { id: ids[4], shortcut_rank: 4 },
          { id: ids[5], shortcut_rank: 5 },
        ]);

        const closeAudits = readRows(
          (
            await db.query(
              `SELECT action, details FROM public.audit_logs
              WHERE tenant_id = $1 AND resource_id = $2 AND action = 'organization_fund_closed'`,
              [fx.A.tenant, ids[1]],
            )
          ).rows,
        );

        expect(closeAudits).toHaveLength(1);
        const [closeAudit] = closeAudits;
        assert.isDefined(closeAudit);
        expect(closeAudit.details).toMatchObject({
          fund_id: ids[1],
          reason: "Initiative completed in 2026",
          pin_removed: true,
          previous_shortcut_rank: 2,
          remaining_shortcut_fund_ids: [ids[0], ids[2], ids[3], ids[4], ids[5]],
        });

        const pinClosedRefused = await asCaller(
          db,
          adminA,
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[1]],
        );

        expect(pinClosedRefused.ok).toBe(false);
        expect(pinClosedRefused.code).toBe("23514");
      }));

    it("refuses staff:finance, missionary, donor, org B admin, and ungranted platform operator on commands, direct writes, and forbidden reads", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");
        const missionaryA = await memberOf(fx.A, "missionary");
        const donorA = await memberOf(fx.A, "donor");
        const adminB = await staff(db, fx.B, "admin");
        const operatorNoMembership = await ungrantedOperator(fx.A.tenant);

        const orgFund = outcomeOf(
          await createOrgFund(
            adminA,
            fx.A.tenant,
            fx.A.entity,
            "Org A General",
            "unrestricted",
            "listed",
            null,
          ),
        );

        const fundA = readText(orgFund.id);

        const commandCalls: [string, unknown[]][] = [
          [
            "SELECT public.create_organization_fund($1, $2, 'Unauthorized', 'unrestricted', 'hidden', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          ],
          [
            "SELECT public.update_organization_fund($1, $2, 'Hijack', NULL, 'unrestricted') AS r",
            [fx.A.tenant, fundA],
          ],
          [
            "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', 'Unauthorized hide') AS r",
            [fx.A.tenant, fundA],
          ],
          [
            "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
            [fx.A.tenant, [fundA]],
          ],
          [
            "SELECT public.pin_organization_fund($1, $2) AS r",
            [fx.A.tenant, fundA],
          ],
          [
            "SELECT public.close_organization_fund($1, $2, 'Unauthorized close') AS r",
            [fx.A.tenant, fundA],
          ],
        ];

        for (const [label, caller] of [
          ["staff:finance", financeA],
          ["missionary", missionaryA],
          ["donor", donorA],
          ["org B admin with org A tenant", adminB],
          ["ungranted platform operator", operatorNoMembership],
        ] satisfies [string, Staff][]) {
          for (const [sql, params] of commandCalls) {
            const res = await asCaller(db, caller, sql, params);
            expect(res.ok, `${label} -> ${sql}`).toBe(false);
            expect(res.code, `${label} -> ${sql}`).toBe("42501");
          }
        }

        const crossFundWithOwnTenant = await asCaller(
          db,
          adminB,
          "SELECT public.update_organization_fund($1, $2, 'Cross', NULL, 'unrestricted') AS r",
          [fx.B.tenant, fundA],
        );

        expect(crossFundWithOwnTenant.ok).toBe(false);
        expect(crossFundWithOwnTenant.code).toBe("P0002");

        for (const [label, caller] of [
          ["missionary", missionaryA],
          ["donor", donorA],
          ["org B admin", adminB],
          ["ungranted platform operator", operatorNoMembership],
        ] satisfies [string, Staff][]) {
          const readA = await asCaller(
            db,
            caller,
            "SELECT id FROM public.funds WHERE id = $1",
            [fundA],
          );

          expect(readA.ok, label).toBe(true);
          expect(readA.rows, label).toEqual([]);
        }

        const financeReadA = await asCaller(
          db,
          financeA,
          "SELECT id FROM public.funds WHERE id = $1",
          [fundA],
        );

        expect(financeReadA.ok).toBe(true);
        expect(financeReadA.rows).toEqual([{ id: fundA }]);

        for (const directSql of [
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind) VALUES ('${fx.A.tenant}', '${fx.A.entity}', 'Direct', 'organization')`,
          `UPDATE public.funds SET name = 'Direct' WHERE id = '${fundA}'`,
          `DELETE FROM public.funds WHERE id = '${fundA}'`,
        ]) {
          const writeRes = await asCaller(db, adminA, directSql);
          expect(writeRes.ok, directSql).toBe(false);
          expect(writeRes.code, directSql).toBe("42501");
        }

        await missionary(db, fx.A);
      }));
  },
);
