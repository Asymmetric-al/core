import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { callers } from "../issue-2677/private-reads-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { createProviderSession } from "../shared/provider-session";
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

  it("lists sensitive people on either side of a pair", () =>
    setup(async () => {
      const left = await createDonor(db, { securityLevel: "sensitive" });
      const right = await createDonor(db, { securityLevel: "sensitive" });

      const pair = await createPair(db, {
        existingDonorId: left.donorId,
        incomingDonorId: right.donorId,
      });

      await expect(read(pairsSql())).resolves.toMatchObject([
        {
          pair_id: pair,
          left_donor_id: left.donorId,
          right_donor_id: right.donorId,
        },
      ]);
    }));

  it("filters by the surviving kind when the left record redirects", () =>
    setup(async () => {
      const original = await createDonor(db);
      const survivor = await createDonor(db, { kind: "org" });
      const right = await createDonor(db);

      await db.query("set local session_replication_role = replica");
      await db.query(
        "insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) values ($1,$2,$3)",
        [tenant, original.donorId, survivor.donorId],
      );
      await db.query("set local session_replication_role = origin");

      const pair = await createPair(db, {
        existingDonorId: original.donorId,
        incomingDonorId: right.donorId,
      });

      await expect(read(pairsSql({ kinds: ["org"] }))).resolves.toMatchObject([
        {
          pair_id: pair,
          left_donor_id: survivor.donorId,
          left_party_kind: "org",
        },
      ]);
    }));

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

  const queryDrawerWarnings = (donorId: string) =>
    read(
      `select id, existing_donor_id, incoming_donor_id
             from public.donor_merge_candidates
            where tenant_id = ${literal(tenant)}::uuid
              and status = 'open'
              and incoming_donor_id is not null
              and (existing_donor_id = ${literal(donorId)}::uuid
                or incoming_donor_id = ${literal(donorId)}::uuid)
            order by id
            limit 11`,
      "administrator",
    );

  it("installs the private reader without a custom tenant setting", () =>
    setup(async () => {
      const config = await db.query(
        `select exists(
           select from pg_proc as p, unnest(p.proconfig) as setting(value)
            where p.oid = 'private.crm_visible_duplicate_pair(uuid,text,uuid,uuid)'::regprocedure
              and setting.value like 'app.current_tenant_id=%'
         ) as requires_superuser`,
      );

      expect(config.rows).toEqual([{ requires_superuser: false }]);
    }));

  it.each([true, false])(
    "preserves the tenant setting across ordinary and read-only calls with visible=%s",
    (visible) =>
      setup(async () => {
        const left = await createDonor(db);

        const right = await createDonor(db, {
          lifecycle: visible ? "active" : "archived",
        });

        const pair = await createPair(db, {
          existingDonorId: left.donorId,
          incomingDonorId: right.donorId,
        });

        const session = await createProviderSession(
          db,
          id.administrator,
          tenant,
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              role: "authenticated",
              sub: id.administrator,
              session_id: session,
            }),
            JSON.stringify(callers.administrator.headers),
          ],
        );

        const reads = {
          list: pairsSql(),
          comparison: `select pair from (${pairSql(pair)}) detail where pair is not null`,
          table: `select id from public.donor_merge_candidates where id=${literal(pair)}::uuid`,
          donor: pairsSql({ donorId: left.donorId }),
          drawer: `select 1 where public.crm_duplicate_pair_visible(${literal(pair)}::uuid)`,
        };

        for (const readOnly of [false, true]) {
          if (readOnly) {
            await db.query("set transaction read only");
          }

          for (const before of ["", tenant]) {
            for (const [name, sql] of Object.entries(reads)) {
              await db.query(
                "select set_config('app.current_tenant_id', $1, true)",
                [before],
              );

              const result = await db.query(sql);
              expect(result.rows, name).toHaveLength(visible ? 1 : 0);

              const after = await db.query(
                `select current_setting('app.current_tenant_id', true) as tenant,
                        current_setting('transaction_read_only') as mode`,
              );

              expect(after.rows, name).toEqual([
                { tenant: before, mode: readOnly ? "on" : "off" },
              ]);
            }
          }
        }
      }),
  );

  it.each([
    ["archived", false],
    ["withdrawn", false],
    ["archived donor", false],
    ["merged", false],
    ["missing", false],
    ["inactive", true],
    ["deceased", true],
  ] as const)(
    "checks the survivor on either side through a change to %s and back",
    (state, visible) =>
      setup(async () => {
        const old = await createDonor(db);
        const survivor = await createDonor(db);
        const first = await createDonor(db);
        const second = await createDonor(db);

        await db.query(
          "insert into public.donor_merge_redirects (tenant_id, merged_donor_id, surviving_donor_id) values ($1,$2,$3)",
          [tenant, old.donorId, survivor.donorId],
        );

        const left = await createPair(db, {
          existingDonorId: old.donorId,
          incomingDonorId: first.donorId,
        });

        const right = await createPair(db, {
          existingDonorId: second.donorId,
          incomingDonorId: old.donorId,
        });

        const snapshot = async () => ({
          left: await observeEverySurface(left),
          right: await observeEverySurface(right),
          drawer: await queryDrawerWarnings(old.donorId),
        });

        const before = await snapshot();
        expect(before.drawer).toHaveLength(2);
        expect(before.left.visible).toBe(true);
        expect(before.right.visible).toBe(true);
        await db.query("savepoint original_pair");

        if (state === "withdrawn") {
          await db.query(
            "update public.parties set import_archived_at=now() where id=$1",
            [survivor.partyId],
          );
        } else if (state === "archived donor") {
          await db.query(
            "update public.donors set status='archived' where id=$1",
            [survivor.donorId],
          );
        } else if (state === "merged") {
          const destination = await createDonor(db);

          await db.query(
            "update public.parties set merged_into_party_id=$2 where id=$1",
            [survivor.partyId, destination.partyId],
          );
        } else if (state === "missing") {
          await db.query("set local session_replication_role=replica");
          await db.query("delete from public.donors where id=$1", [
            survivor.donorId,
          ]);
          await db.query("set local session_replication_role=origin");
        } else {
          await db.query(
            "update public.parties set lifecycle_status=$2 where id=$1",
            [survivor.partyId, state],
          );
        }

        const during = await snapshot();

        expect(during.drawer).toHaveLength(visible ? 2 : 0);

        for (const result of [during.left, during.right]) {
          expect(result.visible).toBe(visible);
          expect(result.single !== null).toBe(visible);
          expect(result.inList).toHaveLength(visible ? 1 : 0);
          expect(result.tableRows).toHaveLength(visible ? 1 : 0);
        }

        await db.query("rollback to savepoint original_pair");
        await expect(snapshot()).resolves.toEqual(before);
      }),
  );

  it("keeps the existing record-drawer duplicate warning cut identical with a hidden pair at the boundary", () =>
    setup(async () => {
      const anchor = await createDonor(db, { name: "Drawer Anchor" });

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

      const exactlyTenBefore = await queryDrawerWarnings(anchor.donorId);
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

      await expect(queryDrawerWarnings(anchor.donorId)).resolves.toEqual(
        exactlyTenBefore,
      );

      const eleventh = await createDonor(db, { name: "Visible 11" });
      await createPair(db, {
        id: ids[11],
        existingDonorId: anchor.donorId,
        incomingDonorId: eleventh.donorId,
      });

      const truncatedWithHidden = await queryDrawerWarnings(anchor.donorId);
      expect(truncatedWithHidden).toHaveLength(11);
      expect(truncatedWithHidden.map((row) => row.id)).not.toContain(ids[9]);

      await db.query(
        "delete from public.donor_merge_candidates where id = $1",
        [ids[9]],
      );
      await expect(queryDrawerWarnings(anchor.donorId)).resolves.toEqual(
        truncatedWithHidden,
      );
    }));
});
