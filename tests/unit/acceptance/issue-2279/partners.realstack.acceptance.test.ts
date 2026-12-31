import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { addPartnerHarness } from "../issue-2678/add-partner.harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { denied, household, migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const created = z.object({ donorId: z.guid(), partyId: z.guid() });

function read(ids: string[]) {
  return `select coalesce(jsonb_agg(k order by k.donor_id), '[]') r
    from public.missionary_partner_kinds(array[${ids.map((id) => `'${id}'`).join(",")}]::uuid[]) k`;
}

describe.skipIf(!ADMIN_URL)("AL-2279 partner facts", () => {
  const { db } = migrated();
  const { tx, attempt, caller, partner } = addPartnerHarness(db);

  it.each([
    ["Person", "Individual", "person", null],
    ["Individual", "Individual", null, null],
    ["Organization", "Organization", "org", null],
    ["Church", "Church", "org", "church"],
  ])(
    "records and replays %s without changing the submission",
    (type, stored, kind, subtype) =>
      tx(async (id) => {
        const key = randomUUID();
        const who = caller(id, "UM", "mM", "TA");

        const add = (word: string) =>
          attempt(id, who, partner(id.TA, key, { type: word }));

        const first = await add(type);
        expect(first).toMatchObject({ code: null, r: { duplicate: false } });
        const { donorId, partyId } = created.parse(first.r);
        await expect(add(type)).resolves.toMatchObject({
          code: null,
          r: { donorId, partyId, duplicate: true },
        });
        await expect(
          add(type === "Person" ? "Individual" : "Person"),
        ).resolves.toMatchObject({ code: "23505", hint: "add_partner_key" });
        expect(
          (
            await db.query(
              `select d.type,p.party_kind,p.party_kind_source
        from public.donors d join public.parties p on (p.tenant_id,p.id)=(d.tenant_id,d.party_id)
        where d.id=$1`,
              [donorId],
            )
          ).rows,
        ).toEqual([
          {
            type: stored,
            party_kind: kind,
            party_kind_source: kind ? "donor_type" : null,
          },
        ]);
        await expect(attempt(id, who, read([donorId]))).resolves.toMatchObject({
          code: null,
          r: [
            {
              donor_id: donorId,
              party_kind: kind,
              org_type: subtype,
              legal_name: null,
            },
          ],
        });
      }),
  );

  it("requires an explicit tenant match even when worker IDs are globally unique", async () => {
    const reader = await db.query<{ prosrc: string }>(
      `select prosrc from pg_proc where oid = 'public.missionary_partner_kinds(uuid[])'::regprocedure`,
    );

    expect(reader.rows[0]?.prosrc).toMatch(/d\.tenant_id\s*=\s*v_tenant_id/i);
  });

  it("returns legal names only for named partners, never for a missing, foreign, anonymous or protected record", () =>
    tx(async (id) => {
      const who = caller(id, "UM", "mM", "TA");

      const add = async (
        user: string,
        membership: string,
        tenant: "TA" | "TB",
      ) =>
        created.parse(
          (
            await attempt(
              id,
              caller(id, user, membership, tenant),
              partner(id[tenant], randomUUID(), { type: "Organization" }),
            )
          ).r,
        );

      const own = await add("UM", "mM", "TA");
      const foreign = await add("UM", "mMB", "TB");
      const other = await add("UM2", "mM2", "TA");
      const anonymous = await add("UM", "mM", "TA");
      const hidden = await add("UM", "mM", "TA");
      await db.query(
        "update public.org_profiles set legal_name='Documented',org_type='foundation' where id=$1",
        [own.partyId],
      );
      await db.query(
        "update public.donors set organization='Obsolete',spouse='Unverified' where id=$1",
        [own.donorId],
      );
      await db.query(
        `update public.donors set giving_preferences='{"defaultAnonymousToRecipient":true}' where id=$1`,
        [anonymous.donorId],
      );
      await db.query(
        "update public.parties set security_level='restricted',security_level_source='manual',public_alias='Alias' where id=$1",
        [hidden.partyId],
      );
      await expect(attempt(id, who, read([]))).resolves.toMatchObject({
        code: null,
        r: [],
      });
      const absent = await attempt(id, who, read([randomUUID()]));
      expect(absent).toMatchObject({ code: null, r: [] });

      for (const { donorId } of [foreign, other, anonymous, hidden]) {
        await expect(attempt(id, who, read([donorId]))).resolves.toEqual(
          absent,
        );
      }

      await expect(
        attempt(
          id,
          who,
          read([
            foreign.donorId,
            own.donorId,
            other.donorId,
            own.donorId,
            anonymous.donorId,
            hidden.donorId,
          ]),
        ),
      ).resolves.toEqual({
        code: null,
        hint: null,
        r: [
          {
            donor_id: own.donorId,
            party_kind: "org",
            org_type: "foundation",
            legal_name: "Documented",
          },
        ],
      });
      await expect(
        attempt(id, who, read(Array.from({ length: 250 }, () => own.donorId))),
      ).resolves.toMatchObject({ code: null, r: [{ donor_id: own.donorId }] });
      await expect(
        attempt(id, who, read(Array.from({ length: 251 }, () => own.donorId))),
      ).resolves.toMatchObject({ code: "22023" });
    }));

  it("refuses staff, donors and anonymous callers even for an empty list", () =>
    tx(async (id) => {
      for (const who of [
        caller(id, "US", "mS", "TA"),
        caller(id, "UDA", "mDA", "TA"),
      ]) {
        await expect(attempt(id, who, read([]))).resolves.toMatchObject({
          code: "42501",
        });
      }

      await db.query("set local role anon");
      await denied(db, "42501", read([]));
    }));

  it("keeps a known kind when a login already has a party", () =>
    tx(async (id) => {
      await db.query(
        "update public.parties set party_kind='org',party_kind_source='staff' where id=$1",
        [id.pDA],
      );
      expect(
        (
          await db.query(
            `select private.record_party_kind($1,
        public.donor_party_for_insert($1,$2,'Partner Pat',null),'person','donor_type',null,null) kind`,
            [id.TA, id.UDA],
          )
        ).rows,
      ).toEqual([{ kind: "org" }]);
      expect(
        (
          await db.query(
            "select party_kind,party_kind_source from public.parties where id=$1",
            [id.pDA],
          )
        ).rows,
      ).toEqual([{ party_kind: "org", party_kind_source: "staff" }]);
    }));

  it("can project a household without allowing new household donors", () =>
    tx(async (id) => {
      const home = await household(db, id.TA);

      const insert = `insert into public.donors(id,tenant_id,party_id,ministry_assignment_id,giving_preferences)
        values ($1,$2,$3,$4,'{"defaultAnonymousToRecipient":false}')`;

      const donorId = randomUUID();
      const args = [donorId, id.TA, home, id.mA];
      await denied(db, "23514", insert, args);
      await db.query(
        "alter table public.donors disable trigger donors_record_party_kind",
      );
      await db.query(insert, args);
      await db.query(
        "alter table public.donors enable trigger donors_record_party_kind",
      );
      await expect(
        attempt(id, caller(id, "UM", "mM", "TA"), read([donorId])),
      ).resolves.toMatchObject({
        code: null,
        r: [
          {
            donor_id: donorId,
            party_kind: "household",
            org_type: null,
            legal_name: null,
          },
        ],
      });
    }));

  it("enforces missionary field_policies on party_kind, org_type, and legal_name in the RPC", () =>
    tx(async (id) => {
      const who = caller(id, "UM", "mM", "TA");

      const { donorId, partyId } = created.parse(
        (
          await attempt(
            id,
            who,
            partner(id.TA, randomUUID(), { type: "Church" }),
          )
        ).r,
      );

      await db.query(
        "update public.org_profiles set legal_name = 'Grace Chapel Legal' where tenant_id = $1 and id = $2",
        [id.TA, partyId],
      );

      await expect(attempt(id, who, read([donorId]))).resolves.toMatchObject({
        code: null,
        r: [
          {
            donor_id: donorId,
            party_kind: "org",
            org_type: "church",
            legal_name: "Grace Chapel Legal",
          },
        ],
      });

      await db.query(
        `update public.field_policies
            set visible = false
          where tenant_id is null
            and surface = 'missionary'
            and record_type = 'org_profiles'
            and field_key = 'legal_name'`,
      );

      await expect(attempt(id, who, read([donorId]))).resolves.toMatchObject({
        code: null,
        r: [
          {
            donor_id: donorId,
            party_kind: "org",
            org_type: "church",
            legal_name: null,
          },
        ],
      });

      await db.query(
        `update public.field_policies
            set sensitivity_category = 'internal'
          where tenant_id is null
            and surface = 'missionary'
            and ((record_type = 'parties' and field_key = 'party_kind')
                 or (record_type = 'org_profiles' and field_key = 'org_type'))`,
      );

      await expect(attempt(id, who, read([donorId]))).resolves.toMatchObject({
        code: null,
        r: [
          {
            donor_id: donorId,
            party_kind: null,
            org_type: null,
            legal_name: null,
          },
        ],
      });
    }));
});
