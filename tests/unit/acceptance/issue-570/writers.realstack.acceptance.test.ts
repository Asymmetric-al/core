import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { addPartnerHarness } from "../issue-2678/add-partner.harness";
import {
  giftIntake,
  pay,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import { migrated } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-570 live donor writers", () => {
  const { db, rollback } = migrated();
  const { tx, attempt, caller, partner } = addPartnerHarness(db);

  it("keeps the Add Partner default unknown while Church and Organization supply facts", () =>
    tx(async (id) => {
      for (const type of ["Individual", "Church", "Organization"]) {
        const answer = await attempt(
          id,
          caller(id, "UM", "mM", "TA"),
          partner(id.TA, randomUUID(), { type, name: `Fixture ${type}` }),
        );

        expect(answer).toMatchObject({ code: null, r: { duplicate: false } });
      }

      expect(
        (
          await db.query(
            `select d.type, p.party_kind, o.org_type from public.donors d
      join public.parties p on p.id=d.party_id left join public.org_profiles o on o.id=p.id
      where d.tenant_id=$1 and d.name like 'Fixture %' order by d.type`,
            [id.TA],
          )
        ).rows,
      ).toEqual([
        { type: "Church", party_kind: "org", org_type: "church" },
        { type: "Individual", party_kind: null, org_type: null },
        { type: "Organization", party_kind: "org", org_type: null },
      ]);
    }));

  it("applies a one-time payment event and a recurring giver without inferring a kind from either gift", () =>
    rollback(async () => {
      const { A } = await seedTwoTenants(db);
      const email = uniqueEmail();

      const intake = await giftIntake(db, A, {
        contact: { email, first: "Test", last: "Giver" },
      });

      const { outcome } = await pay(db, intake);
      expect(outcome).toMatchObject({
        outcome: "applied",
        effect: "succeeded",
        status: "completed",
      });
      await role(db, null);
      const group = randomUUID();
      const monthly = uniqueEmail();
      await db.query(
        `insert into public.recurring_groups
      (id,tenant_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
      values ($1,$2,$3,$4,$5,false,'usd','monthly',false,'card',false,'website',$6,$7,false,'pending',1)`,
        [
          group,
          A.tenant,
          A.entity,
          A.binding,
          A.account,
          randomUUID(),
          randomUUID(),
        ],
      );
      await db.query(
        `insert into public.recurring_intake_contacts (group_id,tenant_id,email,first_name,last_name,email_confirmed)
      values ($1,$2,$3,'Test','Monthly',false)`,
        [group, A.tenant, monthly],
      );
      expect(
        (
          await db.query(
            "select private.recurring_giver($1,$2,null)->>'via' via",
            [A.tenant, group],
          )
        ).rows,
      ).toEqual([{ via: "new_party" }]);
      expect(
        (
          await db.query(
            `select p.party_kind,p.party_kind_source from public.donors d join public.parties p on p.id=d.party_id
      where d.tenant_id=$1 and d.email in ($2,$3)`,
            [A.tenant, email, monthly],
          )
        ).rows,
      ).toEqual(
        Array.from({ length: 2 }, () => ({
          party_kind: null,
          party_kind_source: null,
        })),
      );
    }));
});
