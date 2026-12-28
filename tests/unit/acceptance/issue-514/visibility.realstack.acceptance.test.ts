import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  createDonor,
  createPair,
  duplicatesWorld,
  id,
  literal,
  otherTenant,
  pairSql,
  pairsSql,
  tenant,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-514 duplicate visibility and policy", () => {
  const { db, read, run, setup } = duplicatesWorld();

  async function observeEverySurface(
    pairId: string,
    who: "administrator" | "finance" | "care" = "administrator",
  ) {
    const listRows = await read(pairsSql(), who);
    const inList = listRows.filter((row) => row.pair_id === pairId);
    const [single] = await read(pairSql(pairId), who);

    const tableRows = await read(
      `select id, status, existing_donor_id, incoming_donor_id from public.donor_merge_candidates where id = ${literal(pairId)}::uuid`,
      who,
    );

    const [visibleCheck] = await read(
      `select public.crm_duplicate_pair_visible(${literal(pairId)}::uuid) as visible`,
      who,
    );

    return {
      inList,
      single: single?.pair ?? null,
      tableRows,
      visible: visibleCheck?.visible ?? null,
    };
  }

  it("hides every ineligible pair identically to an unknown id across list, single reader, table, and helper", () =>
    setup(async () => {
      const unknownId = randomUUID();
      const baseline = await observeEverySurface(unknownId);
      expect(baseline).toEqual({
        inList: [],
        single: null,
        tableRows: [],
        visible: false,
      });

      const visibleA = await createDonor(db, { name: "Visible Left" });
      const visibleB = await createDonor(db, { name: "Visible Right" });

      const visiblePair = await createPair(db, {
        existingDonorId: visibleA.donorId,
        incomingDonorId: visibleB.donorId,
        confidence: "high",
      });

      const shown = await observeEverySurface(visiblePair);
      expect(shown.inList).toHaveLength(1);
      expect(shown.single).not.toBeNull();
      expect(shown.tableRows).toHaveLength(1);
      expect(shown.visible).toBe(true);

      const closedPair = await createPair(db, {
        existingDonorId: (await createDonor(db)).donorId,
        incomingDonorId: (await createDonor(db)).donorId,
        status: "resolved_merged",
      });

      const rejectedPair = await createPair(db, {
        existingDonorId: (await createDonor(db)).donorId,
        incomingDonorId: (await createDonor(db)).donorId,
        status: "resolved_rejected",
      });

      const missingIncoming = await createPair(db, {
        existingDonorId: (await createDonor(db)).donorId,
        incomingDonorId: null,
      });

      const protectedLeft = await createPair(db, {
        existingDonorId: (
          await createDonor(db, { securityLevel: "restricted" })
        ).donorId,
        incomingDonorId: (await createDonor(db)).donorId,
      });

      const highRiskRight = await createPair(db, {
        existingDonorId: (await createDonor(db)).donorId,
        incomingDonorId: (await createDonor(db, { securityLevel: "high_risk" }))
          .donorId,
      });

      const linkedLocal = await createDonor(db);

      const linkedForeign = await createDonor(db, {
        tenantId: otherTenant,
        securityLevel: "restricted",
      });

      await db.query(
        `insert into public.account_links (tenant_id, party_id, user_id, linked_via)
         values ($1, $2, $3, 'account_claim'), ($4, $5, $3, 'account_claim')`,
        [
          tenant,
          linkedLocal.partyId,
          id.foreignStaff,
          otherTenant,
          linkedForeign.partyId,
        ],
      );

      const crossOrgProtectedLogin = await createPair(db, {
        existingDonorId: linkedLocal.donorId,
        incomingDonorId: (await createDonor(db)).donorId,
      });

      const origLeft = await createDonor(db);

      const protSurvLeft = await createDonor(db, {
        securityLevel: "restricted",
      });

      await db.query(
        "insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) values ($1, $2, $3)",
        [tenant, origLeft.donorId, protSurvLeft.donorId],
      );

      const protectedLeftSurvivor = await createPair(db, {
        existingDonorId: origLeft.donorId,
        incomingDonorId: (await createDonor(db)).donorId,
      });

      const origRight = await createDonor(db);
      const midRight = await createDonor(db);

      const protSurvRight = await createDonor(db, {
        securityLevel: "high_risk",
      });

      await db.query(
        `insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
         values ($1, $2, $3), ($1, $3, $4)`,
        [tenant, origRight.donorId, midRight.donorId, protSurvRight.donorId],
      );

      const protectedRightSurvivor = await createPair(db, {
        existingDonorId: (await createDonor(db)).donorId,
        incomingDonorId: origRight.donorId,
      });

      const partyMergedOrig = await createDonor(db);

      const partyMergedProt = await createDonor(db, {
        securityLevel: "restricted",
      });

      await db.query(
        "update public.parties set merged_into_party_id = $3 where tenant_id = $1 and id = $2",
        [tenant, partyMergedOrig.partyId, partyMergedProt.partyId],
      );

      const protectedPartySurvivor = await createPair(db, {
        existingDonorId: partyMergedOrig.donorId,
        incomingDonorId: (await createDonor(db)).donorId,
      });

      const sameA = await createDonor(db);
      const sameB = await createDonor(db);
      const sharedSurvivor = await createDonor(db);
      await db.query(
        `insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id)
         values ($1, $2, $4), ($1, $3, $4)`,
        [tenant, sameA.donorId, sameB.donorId, sharedSurvivor.donorId],
      );

      const sameSurvivorPair = await createPair(db, {
        existingDonorId: sameA.donorId,
        incomingDonorId: sameB.donorId,
      });

      const foreignPair = await createPair(db, {
        tenantId: otherTenant,
        existingDonorId: (await createDonor(db, { tenantId: otherTenant }))
          .donorId,
        incomingDonorId: (await createDonor(db, { tenantId: otherTenant }))
          .donorId,
      });

      for (const hiddenId of [
        closedPair,
        rejectedPair,
        missingIncoming,
        protectedLeft,
        highRiskRight,
        crossOrgProtectedLogin,
        protectedLeftSurvivor,
        protectedRightSurvivor,
        protectedPartySurvivor,
        sameSurvivorPair,
        foreignPair,
      ]) {
        for (const who of ["administrator", "finance", "care"] as const) {
          await expect(
            observeEverySurface(hiddenId, who),
            `${hiddenId} as ${who}`,
          ).resolves.toEqual(baseline);
        }
      }
    }));

  it("refuses non-staff, wrong-tenant, and callers without admin.crm.manage with 42501", () =>
    setup(async () => {
      const a = await createDonor(db);
      const b = await createDonor(db);

      const pairId = await createPair(db, {
        existingDonorId: a.donorId,
        incomingDonorId: b.donorId,
      });

      for (const role of [
        "donor",
        "worker",
        "foreignStaff",
        "foreignStaffNamingThisOrganization",
        "donorNamingStaffAssignment",
      ] as const) {
        expect((await run(pairsSql(), role)).code, `list ${role}`).toBe(
          "42501",
        );
        expect((await run(pairSql(pairId), role)).code, `single ${role}`).toBe(
          "42501",
        );
        await expect(
          read(
            `select id from public.donor_merge_candidates where id = ${literal(pairId)}::uuid`,
            role,
          ),
          `table ${role}`,
        ).resolves.toEqual([]);
      }

      expect(
        (await run(pairsSql({ tenantId: otherTenant }), "administrator")).code,
      ).toBe("42501");
      expect(
        (await run(pairSql(pairId, otherTenant), "administrator")).code,
      ).toBe("42501");

      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
         returns text[] language sql stable parallel safe set search_path=''
         as $$ select array['contributions.view_detail'] $$`,
      );
      expect((await run(pairsSql(), "administrator")).code).toBe("42501");
      expect((await run(pairSql(pairId), "administrator")).code).toBe("42501");
    }));

  it("keeps the existing record-drawer duplicate warning cut identical with a hidden pair at the boundary", () =>
    setup(async () => {
      const anchor = await createDonor(db, { name: "Drawer Anchor" });

      const queryDrawerWarnings = async () =>
        await read(
          `select id, existing_donor_id, incoming_donor_id
             from public.donor_merge_candidates
            where tenant_id = ${literal(tenant)}::uuid
              and status = 'open'
              and incoming_donor_id is not null
              and (existing_donor_id = ${literal(anchor.donorId)}::uuid
                or incoming_donor_id = ${literal(anchor.donorId)}::uuid)
            order by id
            limit 11`,
          "administrator",
        );

      const ids = Array.from(
        { length: 12 },
        (_, index) =>
          `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      );

      for (let i = 0; i < 10; i += 1) {
        const other = await createDonor(db, { name: `Visible ${i}` });
        await createPair(db, {
          id: ids[i === 9 ? 10 : i],
          existingDonorId: anchor.donorId,
          incomingDonorId: other.donorId,
        });
      }

      const exactlyTenBefore = await queryDrawerWarnings();
      expect(exactlyTenBefore).toHaveLength(10);

      const hiddenDonor = await createDonor(db, {
        name: "Protected At Cut",
        securityLevel: "restricted",
      });

      await createPair(db, {
        id: ids[9],
        existingDonorId: anchor.donorId,
        incomingDonorId: hiddenDonor.donorId,
      });

      await expect(queryDrawerWarnings()).resolves.toEqual(exactlyTenBefore);

      const eleventh = await createDonor(db, { name: "Visible 11" });
      await createPair(db, {
        id: ids[11],
        existingDonorId: anchor.donorId,
        incomingDonorId: eleventh.donorId,
      });

      const truncatedWithHidden = await queryDrawerWarnings();
      expect(truncatedWithHidden).toHaveLength(11);
      expect(truncatedWithHidden.map((row) => row.id)).not.toContain(ids[9]);

      await db.query(
        "delete from public.donor_merge_candidates where id = $1",
        [ids[9]],
      );
      await expect(queryDrawerWarnings()).resolves.toEqual(truncatedWithHidden);
    }));
});
