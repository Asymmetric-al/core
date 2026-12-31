import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addMember } from "../issue-2557/real-world";
import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import {
  anchor,
  candidates,
  due,
  filed,
  matching,
  organization,
  scan,
} from "./harness";

describe.skipIf(!ADMIN_URL)("AL-513 imported people", () => {
  const { db, rollback } = migrated();

  async function imported(
    tenant: string,
    source: string,
    people?: { a: string; b: string },
  ) {
    const actor = await addMember(db, tenant);
    const batch = randomUUID();
    const { a, b } = people ?? (await matching(db, tenant));
    await db.query(
      `insert into private.import_batches(id,tenant_id,source,request_id,object_key,created_by,actor_id,assignment_id,state,phase,digest,expected)
      values ($1,$2,$3,$1,$2::uuid::text||'/'||$1::uuid::text||'/input.ndjson',$4,$4,$5,'committed',null,repeat('a',64),'{}')`,
      [batch, tenant, source, actor.user, actor.assignment],
    );
    await db.query(
      `insert into private.import_bindings(tenant_id,source,external_id,kind,row_hash,batch_id,row_no,target_id,party_id)
       select $1,$2,'person-'||n,'donor',repeat('a',64),$3,n,d.id,d.party_id
       from unnest($4::uuid[]) with ordinality as t(party,n)
       join public.donors d on d.party_id=t.party and d.tenant_id=$1`,
      [tenant, source, batch, [a, b]],
    );

    return { batch, a, b };
  }

  async function reverse(tenant: string, batch: string) {
    await db.query(
      "update private.import_batches set state='reversing',phase='reverse',reverse_started_at=clock_timestamp() where id=$1",
      [batch],
    );
    await db.query("set local role tenant_guard");
    await db.query("select tenant_guard.enter($1)", [tenant]);

    const result = await db.query<{ outcome: string | null }>(
      "select tenant_guard.archive_import_person($1,$2,n)->>'result' as outcome from generate_series(1,2) n",
      [tenant, batch],
    );

    await db.query("reset role");

    return result.rows;
  }

  const bindings = async (tenant: string) =>
    (
      await db.query<{
        archived_at: Date | null;
        batch_id: string;
        external_id: string;
        kind: string;
        party_id: string;
        row_hash: string;
        row_no: number;
        source: string;
        target_id: string;
        tenant_id: string;
        touched_at: Date | null;
      }>(
        "select * from private.import_bindings where tenant_id=$1 order by source,row_no",
        [tenant],
      )
    ).rows;

  it.each([false, true])(
    "leaves open pairs reversible even for two copies of the same people (second copy %s)",
    (repeat) =>
      rollback(async () => {
        const tenant = await organization(db);

        if (repeat) {
          await imported(tenant, "original");
        }

        const { batch } = await imported(tenant, "second");
        const before = await bindings(tenant);
        await due(db);
        const id = await anchor(db, tenant);
        const total = repeat ? 6 : 1;
        await expect(scan(db, id)).resolves.toEqual(filed(0, total));
        await expect(bindings(tenant)).resolves.toEqual(before);
        await expect(reverse(tenant, batch)).resolves.toEqual([
          { outcome: "archived" },
          { outcome: "archived" },
        ]);
        await expect(candidates(db, tenant)).resolves.toHaveLength(total);
        await expect(scan(db, id)).resolves.toEqual(filed());
        await expect(
          db.query(
            `select count(*)::int as count from public.donors d join private.import_bindings b on d.id=b.target_id and d.tenant_id=b.tenant_id where b.batch_id=$1 and d.status='archived'`,
            [batch],
          ),
        ).resolves.toMatchObject({ rows: [{ count: 2 }] });
      }),
  );

  it("does not count an edited or removed open search row as use", () =>
    rollback(async () => {
      const tenant = await organization(db);
      await imported(tenant, "test");
      const before = await bindings(tenant);
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, 1),
      );
      await db.query(
        "update public.donor_merge_candidates set existing_donor_id=incoming_donor_id,incoming_donor_id=existing_donor_id where tenant_id=$1",
        [tenant],
      );
      await db.query(
        "delete from public.donor_merge_candidates where tenant_id=$1",
        [tenant],
      );
      await expect(bindings(tenant)).resolves.toEqual(before);
    }));

  it("counts deletion of a pair filed before the import as use of both people", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const people = await matching(db, tenant);
      await db.query(
        `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence,signals)
         select $1,a.id,b.id,'possible','["people_import"]'
         from public.donors a,public.donors b where a.tenant_id=$1 and b.tenant_id=$1
         and a.party_id=$2 and b.party_id=$3`,
        [tenant, people.a, people.b],
      );
      const { batch } = await imported(tenant, "test", people);
      await expect(bindings(tenant)).resolves.toMatchObject([
        { touched_at: null },
        { touched_at: null },
      ]);
      await db.query(
        "delete from public.donor_merge_candidates where tenant_id=$1",
        [tenant],
      );
      await expect(reverse(tenant, batch)).resolves.toEqual([
        { outcome: "skipped" },
        { outcome: "skipped" },
      ]);
    }));

  it.each(["resolved_rejected", "resolved_merged", "claim", "import"])(
    "counts %s as use of both people",
    (writer) =>
      rollback(async () => {
        const tenant = await organization(db);
        const { batch, a, b } = await imported(tenant, "test");
        const before = await bindings(tenant);
        await due(db);

        if (writer === "claim" || writer === "import") {
          await db.query("set local role tenant_guard");
          await db.query("select tenant_guard.enter($1)", [tenant]);

          await (writer === "claim"
            ? db.query(
                "select private.record_claim_merge_candidate($1,(select id from public.donors where party_id=$2),$3)",
                [tenant, b, a],
              )
            : db.query(
                "select private.file_crm_duplicate($1,$2,$3,$4,$5,'same_phone')",
                [tenant, randomUUID(), randomUUID(), a, b],
              ));
          await db.query("reset role");
        } else {
          await scan(db, await anchor(db, tenant));
          await db.query(
            "update public.donor_merge_candidates set status=$2 where tenant_id=$1",
            [tenant, writer],
          );
        }

        await expect(bindings(tenant)).resolves.not.toEqual(before);
        await expect(reverse(tenant, batch)).resolves.toEqual([
          { outcome: "skipped" },
          { outcome: "skipped" },
        ]);
      }),
  );
});
