import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import {
  asCaller,
  giftIntake,
  pay,
  role,
  seedTwoTenants,
  staff as makeStaff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import {
  createDonor,
  createPair,
  duplicatesWorld,
  id,
  limitToCrm,
  pairSql,
  tenant,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-514 evidence of record creation", () => {
  const { db, read, setup } = duplicatesWorld();

  const staff = {
    user: id.administrator,
    assignment: id.administratorRow,
    tenant,
  };

  async function origins(left: string, right: string) {
    const pair = await createPair(db, {
      existingDonorId: left,
      incomingDonorId: right,
    });

    return await read(`select pair #>> '{left,origin}' as a, pair #>> '{right,origin}' as b
      from (${pairSql(pair)}) compared`);
  }

  it("uses the creation receipt even when the person was imported through the same command", () =>
    setup(async () => {
      const made = async (identity: string) => {
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          tenant,
        ]);

        const result = await db.query(
          `select tenant_guard.create_person($1,$2,(select id from public.profiles where user_id=$3),
            'api','{"first_name":"Alex","typed_email":null}',null) ->> 'personId' as party`,
          [tenant, identity, staff.user],
        );

        const { party } = z.object({ party: z.uuid() }).parse(result.rows[0]);

        const donors = await db.query(
          "select id from public.donors where tenant_id=$1 and party_id=$2",
          [tenant, party],
        );

        return z.object({ id: z.uuid() }).parse(donors.rows[0]).id;
      };

      const manual = await made(`crm/${randomUUID()}`);
      const imported = await made(`import/${randomUUID()}/row/1`);
      await expect(origins(manual, imported)).resolves.toEqual([
        { a: "staff", b: "import" },
      ]);
    }));

  it("attributes only the new donor to the missionary adding a partner", () =>
    setup(async () => {
      const existing = await createDonor(db, {
        name: "Partner Pat",
        kind: null,
      });

      const result = await asCaller(
        db,
        { user: id.worker, assignment: id.workerRow, tenant },
        "select public.add_partner($1,$2,'Partner Pat',null,'Individual','Monthly','Kampala',null) as partner",
        [tenant, randomUUID()],
      );

      const {
        rows: [
          {
            partner: { donorId: created },
          },
        ],
      } = z
        .object({
          rows: z.tuple([
            z.object({ partner: z.object({ donorId: z.uuid() }) }),
          ]),
        })
        .parse(result);

      expect(created).not.toBe(existing.donorId);
      await expect(origins(existing.donorId, created)).resolves.toEqual([
        { a: null, b: "missionary" },
      ]);
    }));

  it("does not turn a later classification or an email edit into creation", () =>
    setup(async () => {
      const classified = await createDonor(db, { kind: null });
      const edited = await createDonor(db, { kind: null });

      const change = await asCaller(
        db,
        staff,
        "select public.set_crm_party_kind($1,$2,'person',null) as result",
        [tenant, [classified.partyId]],
      );

      expect(change).toMatchObject({
        ok: true,
        rows: [{ result: { records: [{ outcome: "changed" }] } }],
      });

      await db.query(
        "update public.donors set email='corrected@example.test' where id=$1",
        [edited.donorId],
      );

      const changed = await db.query(
        "update private.donor_email_provenance set email_source='staff' where tenant_id=$1 and donor_id=$2",
        [tenant, edited.donorId],
      );

      expect(changed.rowCount).toBe(1);
      await expect(
        origins(classified.donorId, edited.donorId),
      ).resolves.toEqual([{ a: null, b: null }]);
    }));

  it("uses checkout creation evidence only with giving access, never email provenance alone", () =>
    setup(async () => {
      const { A } = await seedTwoTenants(db);
      const admin = await makeStaff(db, A, "admin");
      const care = await makeStaff(db, A, "member_care");

      const intake = await giftIntake(db, A, {
        contact: { first: "Alex", last: "Lee", email: uniqueEmail() },
      });

      const { outcome } = await pay(db, intake);
      await role(db, null);

      const { donor_id: donor } = z
        .object({ outcome: z.literal("applied"), donor_id: z.uuid() })
        .parse(outcome);

      const existing = await createDonor(db, {
        tenantId: A.tenant,
        kind: null,
        email: uniqueEmail(),
      });

      await db.query(
        "update private.donor_email_provenance set email_source='giver' where donor_id=$1",
        [existing.donorId],
      );

      const pair = await createPair(db, {
        tenantId: A.tenant,
        existingDonorId: donor,
        incomingDonorId: existing.donorId,
      });

      const sql = `select pair #>> '{left,origin}' as a, pair #>> '{right,origin}' as b
         from (${pairSql(pair, A.tenant)}) compared`;

      await expect(asCaller(db, admin, sql)).resolves.toMatchObject({
        ok: true,
        rows: [{ a: "gift", b: null }],
      });
      await limitToCrm(db);
      await expect(asCaller(db, care, sql)).resolves.toMatchObject({
        ok: true,
        rows: [{ a: null, b: null }],
      });
    }));

  it("distinguishes an imported donor from an existing person matched by an import", () =>
    setup(async () => {
      const matched = await createDonor(db, { kind: null });
      const batch = randomUUID();
      const imported = randomUUID();

      await db.query(
        `insert into private.import_batches
          (tenant_id,id,source,request_id,object_key,created_by,actor_id,assignment_id,state,phase)
         values ($1::uuid,$2::uuid,'people',$2,$1::text||'/'||$2::text||'/input.ndjson',$3,$3,$4,'validating','validate')`,
        [tenant, batch, staff.user, staff.assignment],
      );
      await db.query(
        `insert into private.import_rows (tenant_id,batch_id,row_no,kind,external_id,payload,row_hash)
         values ($1,$2,1,'donor','person1',$3,repeat('a',64))`,
        [
          tenant,
          batch,
          JSON.stringify({
            source: "people",
            kind: "donor",
            external_id: "person1",
            name: "Alex",
            type: "individual",
            id: imported,
          }),
        ],
      );
      await db.query(
        "update private.import_batches set state='committing', phase='apply',digest=repeat('a',64),expected='{}' where id=$1",
        [batch],
      );
      await db.query("select set_config('app.current_tenant_id',$1,true)", [
        tenant,
      ]);

      const created = await db.query(
        "select private.import_create_person_or_fund($1,$2,1) as created",
        [tenant, batch],
      );

      expect(created.rows).toMatchObject([
        { created: { target_id: imported } },
      ]);

      await db.query(
        `insert into private.import_bindings(tenant_id,source,external_id,kind,row_hash,batch_id,row_no,target_id,party_id)
         values ($1,'people','person2','donor',repeat('b',64),$2,2,$3,$4)`,
        [tenant, batch, matched.donorId, matched.partyId],
      );
      await expect(origins(imported, matched.donorId)).resolves.toEqual([
        { a: "import", b: null },
      ]);
    }));
});
