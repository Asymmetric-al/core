import { describe, expect, it, test } from "vitest";
import {
  sweepFixtureSql,
  sweepIds,
} from "../issue-2678/worker-name-sweep.fixture";
import { migrated } from "../issue-570/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
} from "../issue-2678/harness";
import type { Ids } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const readers = ["public.search_crm_records", "authz.crm_search_ids"];

function query(
  tenant: string,
  term: string,
  reader = "public.search_crm_records",
  limit = 20,
) {
  return `select * from ${reader}('${tenant}', '${term.replaceAll("'", "''")}', ${limit})`;
}

describe.skipIf(!ADMIN_URL)("AL-619 staff record search", () => {
  const { db, rollback } = migrated();

  function seeded(
    run: (
      id: Ids,
      search: (
        term: string,
        reader?: string,
        limit?: number,
      ) => Promise<unknown[]>,
    ) => Promise<void>,
  ) {
    return rollback(async () => {
      const id = fixtureIds();
      await db.query(fixtureSql(id));
      const as = keepAs(db, id);
      await run(id, async (term, reader, limit) => {
        const result = await as(
          "authenticated",
          caller(id, "US", "mS", "TA"),
          query(id.TA, term, reader, limit),
        );

        expect(result.code, result.message).toBeNull();

        return result.rows;
      });
    });
  }

  it("binds both the lookup and final rows to the selected staff membership with CRM rights", () =>
    seeded(async (id, search) => {
      await db.query("update parties set display_name='Zanzibar' where id=$1", [
        id.pDAB,
      ]);
      await db.query(
        "update donors set phone='88112233',email='foreignonly@test.example' where id=$1",
        [id.dAB],
      );
      const as = keepAs(db, id);

      for (const reader of readers) {
        for (const term of ["Zanzibar", "88112233", "foreignonly"]) {
          await expect(search(term, reader)).resolves.toEqual([]);
          const foreign = query(id.TB, term, reader);
          await expect(
            as("authenticated", caller(id, "US", "mS", "TA"), foreign),
          ).resolves.toMatchObject({ code: null, rows: [] });
          await expect(
            as("authenticated", caller(id, "UBS", "mBS", "TB"), foreign),
          ).resolves.toMatchObject({
            code: null,
            rows: [{ party_id: id.pDAB }],
          });
        }

        const own = query(id.TA, "Donor A", reader);
        await expect(search("Donor A", reader)).resolves.toContainEqual(
          expect.objectContaining({ party_id: id.pDA }),
        );

        for (const who of [
          caller(id, "UDA", "mDA", "TA"),
          caller(id, "UM", "mM", "TA"),
          caller(id, "US", "mS", "TB"),
          {},
        ]) {
          await expect(as("authenticated", who, own)).resolves.toMatchObject({
            code: null,
            rows: [],
          });
        }

        await expect(as("anon", {}, own)).resolves.toMatchObject({
          code: "42501",
        });
      }

      await db.query(
        "update authz.memberships set is_active=false where id=$1",
        [id.mS],
      );

      for (const reader of readers) {
        await expect(search("Donor A", reader)).resolves.toEqual([]);
      }
    }));

  it("matches and ranks only the staff alias and never a protected name, email or phone", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set display_name='Confidential', public_alias='Orchid Area',
        security_level=case when id=$1 then 'restricted' else 'high_risk' end where id in ($1,$2)`,
        [id.pMA, id.pM2],
      );
      await db.query(
        `insert into donors(tenant_id,party_id,email,phone) select tenant_id,id,id||'@hiddenmail.test','(987) 224-3377' from parties where id in ($1,$2)`,
        [id.pMA, id.pM2],
      );

      for (const reader of readers) {
        for (const term of [
          "confidential",
          "hiddenmail",
          "987224",
          "224-3377",
        ]) {
          await expect(search(term, reader)).resolves.toEqual([]);
        }

        await expect(search("orchid", reader)).resolves.toHaveLength(2);
      }

      await db.query(
        "update donors set updated_at=now()+interval '1 day' where party_id=$1",
        [id.pM2],
      );
      const before = await search("Orchid");
      await db.query(
        "update donors set email='orchid',updated_at=now()+interval '2 days' where party_id=$1",
        [id.pMA],
      );
      await db.query("update parties set display_name='Orchid' where id=$1", [
        id.pM2,
      ]);
      await expect(search("Orchid")).resolves.toEqual(before);
      expect(before).toEqual([
        expect.objectContaining({
          display_name: "Orchid Area",
          matched_by: "name",
        }),
        expect.objectContaining({
          display_name: "Orchid Area",
          matched_by: "name",
        }),
      ]);
      await db.query("alter table parties disable trigger parties_alias_check");
      await db.query("update parties set public_alias=null where id=$1", [
        id.pMA,
      ]);
      await db.query("alter table parties enable trigger parties_alias_check");
      await expect(search("withheld")).resolves.toEqual([]);
    }));

  it("keeps an anonymous gift and its note out of the results for non-finance staff", () =>
    rollback(async () => {
      const ids = sweepIds();
      const org = ids.A;

      await db.query(sweepFixtureSql(ids));
      await db.query("set local role tenant_guard");
      await db.query("select tenant_guard.enter($1::uuid)", [org.tenant]);
      await db.query(
        `insert into public.donations (tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode, amount, currency, is_anonymous)
       values ($1,$2,$3,$4,false,981234,'usd',true)`,
        [org.tenant, org.entity, org.binding, org.account],
      );

      await db.query("reset role");
      await db.query("select set_config('app.current_tenant_id','',true)");

      const note = await db.query(
        "update donations set notes='Anonymousword' where tenant_id=$1 and is_anonymous returning id",
        [org.tenant],
      );

      expect(note.rowCount).toBe(1);

      const as = keepAs(db, { staff: org.staff.development.user });

      const staff = {
        sub: "staff",
        headers: {
          "x-asym-tenant": org.tenant,
          "x-asym-assignment": org.staff.development.membership,
        },
      };

      await expect(
        as("authenticated", staff, query(org.tenant, "Staffname")),
      ).resolves.toMatchObject({
        code: null,
        rows: expect.arrayContaining([
          expect.objectContaining({ matched_by: "name" }),
        ]),
      });

      for (const term of ["Anonymousword", "981234"]) {
        await expect(
          as("authenticated", staff, query(org.tenant, term)),
        ).resolves.toMatchObject({ code: null, rows: [] });
      }
    }));

  it("returns just the record link, safe label and matched field, without snippets, care, notes or giving", () =>
    seeded(async (id, search) => {
      await db.query(
        "insert into member_care_private_notes(tenant_id,missionary_id,author_user_id,content) values($1,$2,$3,'Pastoralword')",
        [id.TA, id.mA, id.US],
      );
      await db.query("update donations set notes='Financeword' where id=$1", [
        id.gA,
      ]);
      await db.query(
        "update donors set notes='Contactword',email='somebody@orchard.test',phone='+1 222-333.4567' where id=$1",
        [id.dA],
      );

      for (const term of ["Pastoralword", "Financeword", "Contactword"]) {
        await expect(search(term)).resolves.toEqual([]);
      }

      for (const [term, matched_by] of [
        ["orchard", "email"],
        ["(222) 333 4567", "phone"],
      ] as const) {
        await expect(search(term)).resolves.toEqual([
          {
            party_id: id.pDA,
            donor_id: id.dA,
            display_name: "Donor A",
            party_kind: null,
            org_type: null,
            matched_by,
          },
        ]);
      }
    }));

  it("refuses short terms in SQL and keeps literal punctuation, ordering, limits and one result per party", () =>
    seeded(async (id, search) => {
      await db.query(
        `update parties set display_name=case id when $1 then 'John' when $2 then 'John Doe' when $3 then 'Dear John' when $4 then 'John Doe' else 'Smith, Jr. (Bob) 100%_O''Malley' end,updated_at=case when id=$4 then now() else now()-interval '1 day' end where tenant_id=$5`,
        [id.pDA, id.pDC, id.pD2, id.pMA, id.TA],
      );
      await db.query(
        "update donors set email='john@test.example',updated_at=now()-interval '1 day' where id=$1",
        [id.dC],
      );

      for (const reader of readers) {
        for (const term of ["", " J ", "\u200CJ", "😀"]) {
          await expect(search(term, reader)).resolves.toEqual([]);
        }
      }

      await expect(search("John")).resolves.toMatchObject(
        [id.pDA, id.pMA, id.pDC, id.pD2].map((party_id) => ({ party_id })),
      );
      await expect(search("Jo", undefined, 1)).resolves.toMatchObject([
        { party_id: id.pDA },
      ]);
      await expect(search("jhon")).resolves.toContainEqual(
        expect.objectContaining({ party_id: id.pDA }),
      );
      await expect(search("Jr. (Bob) 100%_O'Malley")).resolves.toMatchObject([
        { party_id: id.pM2 },
      ]);
      await expect(search("Jr. (Bob) 100%%O'Malley")).resolves.toEqual([]);
      await expect(search("Smith, Jr. (Bob) 100%")).resolves.toMatchObject([
        { party_id: id.pM2 },
      ]);
    }));

  it("leaves merged, archived and reversed imports out of both sources", () =>
    seeded(async (id, search) => {
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        id.pMA,
        id.pM2,
      ]);
      await db.query(
        "update parties set lifecycle_status='archived' where id=$1",
        [id.pDA],
      );
      await db.query(
        "update parties set import_archived_at=now() where id=$1",
        [id.pDC],
      );
      await db.query("update donors set phone='55443322' where id in ($1,$2)", [
        id.dA,
        id.dC,
      ]);

      for (const term of [
        "Second missionary",
        "Donor A",
        "Claimed donor",
        "55443322",
      ]) {
        await expect(search(term)).resolves.not.toContainEqual(
          expect.objectContaining({
            party_id: expect.stringMatching(
              new RegExp([id.pM2, id.pDA, id.pDC].join("|")),
            ),
          }),
        );
      }
    }));
});
