import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addPerson } from "../issue-2569/live-people";
import { ADMIN_URL } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";
import {
  anchor,
  candidates,
  due,
  filed,
  matching,
  mergeParty,
  organization,
  person,
  scan,
  share,
} from "./harness";

describe.skipIf(!ADMIN_URL)("AL-513 eligibility when filing", () => {
  const { db, rollback } = migrated();

  it.each([
    "standard",
    "sensitive",
    "restricted",
    "high_risk",
    "linked elsewhere",
  ])("applies the protection rule to %s", (level) =>
    rollback(async () => {
      const tenant = await organization(db);
      const { a } = await matching(db, tenant);
      let subject = a;

      if (level === "linked elsewhere") {
        const other = await organization(db);
        subject = await addPerson(db, other, person);
        const user = randomUUID();
        await db.query("insert into auth.users(id) values ($1)", [user]);
        await db.query(
          "insert into public.account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'account_claim'), ($4,$2,$5,'account_claim')",
          [tenant, user, a, other, subject],
        );
      }

      await db.query(
        "update public.parties set security_level=$2, public_alias='Alias', security_level_source='manual' where id=$1",
        [subject, level === "linked elsewhere" ? "restricted" : level],
      );
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, Number(level === "standard" || level === "sensitive")),
      );
    }),
  );

  it.each([
    "protected",
    "archived",
    "party archived",
    "party merged",
    "separated",
    "decided",
    "unchanged",
  ])("rechecks a previously matched pair when %s", (change) =>
    rollback(async () => {
      const tenant = await organization(db);
      const { a, b } = await matching(db, tenant);
      await db.query("set local role tenant_guard");
      await db.query("select tenant_guard.enter($1)", [tenant]);

      const found = await db.query<{ pairs: unknown }>(
        "select jsonb_agg(q) as pairs from private.crm_duplicate_pairs($1,10) q",
        [tenant],
      );

      expect(found.rows).toEqual([
        { pairs: [expect.objectContaining({ confidence: "possible" })] },
      ]);
      await db.query("reset role");

      if (change === "protected") {
        await db.query(
          "update public.parties set security_level='high_risk',public_alias='Alias' where id=$1",
          [b],
        );
      } else if (change === "archived") {
        await db.query(
          "update public.donors set status='archived' where party_id=$1",
          [a],
        );
      } else if (change === "party archived") {
        await db.query(
          "update public.parties set lifecycle_status='archived' where id=$1",
          [b],
        );
      } else if (change === "party merged") {
        await mergeParty(db, tenant, b, await addPerson(db, tenant, person));
      } else if (change === "separated") {
        await db.query(
          "update public.donors set email='both@example.org' where party_id=$1",
          [a],
        );
        await share(db, tenant, b, "both@example.org");
      } else if (change === "decided") {
        await db.query(
          `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence,status)
        select $1,greatest(x.id,y.id),least(x.id,y.id),'low','resolved_rejected' from public.donors x,public.donors y where x.party_id=$2 and y.party_id=$3`,
          [tenant, a, b],
        );
      }

      const before = await candidates(db, tenant);
      await db.query("set local role tenant_guard");
      await db.query("select * from private.file_crm_duplicate_pairs($1,$2)", [
        tenant,
        JSON.stringify(found.rows[0]?.pairs),
      ]);
      await db.query("reset role");

      const after = await candidates(db, tenant);

      expect(
        change === "unchanged" ? after.map((row) => row.confidence) : after,
      ).toEqual(change === "unchanged" ? ["possible"] : before);
    }),
  );
});
