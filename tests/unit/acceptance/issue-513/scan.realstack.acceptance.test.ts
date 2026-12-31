import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

import { addPerson } from "../issue-2569/live-people";
import {
  anchor,
  candidates,
  due,
  filed,
  finishExistingSearches,
  matching,
  organization,
  person,
  scan,
  share,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-513 duplicate search", () => {
  const { db, rollback } = migrated();

  it("sets the nightly and staff time limits on the public commands", async () => {
    const result = await db.query<{
      proname: string;
      proconfig: string[] | null;
    }>(`select proname, proconfig from pg_proc
      where oid in ('public.scan_crm_duplicates(uuid,integer)'::regprocedure,
                    'public.scan_crm_duplicates_now(uuid,integer)'::regprocedure)
      order by proname`);

    expect(result.rows.map((row) => row.proname)).toEqual([
      "scan_crm_duplicates",
      "scan_crm_duplicates_now",
    ]);
    expect(result.rows[0]?.proconfig).toContain("statement_timeout=60s");
    expect(result.rows[1]?.proconfig).toContain("statement_timeout=30s");
  });

  it.each([
    ["+1 (650) 555-0100", 1],
    ["(650) 555-0100 ext 22", 0],
  ] as const)(
    "matches ten digits against the country code but keeps extension digits (%s)",
    (phone, expected) =>
      rollback(async () => {
        const tenant = await organization(db);
        await addPerson(db, tenant, { name: person.name, phone: person.phone });
        await addPerson(db, tenant, { name: person.name, phone });
        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(0, expected),
        );
      }),
  );

  it("allows similar names for two unclassified records regardless of old donor type", () =>
    rollback(async () => {
      const tenant = await organization(db);

      for (const name of ["Jordan Hale", "J. Hale"]) {
        await addPerson(db, tenant, {
          name,
          phone: person.phone,
          type: "legacy",
        });
      }

      await expect(
        db.query("select party_kind from public.parties where tenant_id=$1", [
          tenant,
        ]),
      ).resolves.toMatchObject({
        rows: [{ party_kind: null }, { party_kind: null }],
      });
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, 0, 1),
      );
    }));

  it("never compares initials between an organization and a person", () =>
    rollback(async () => {
      const tenant = await organization(db);

      const a = await addPerson(db, tenant, {
        name: person.name,
        phone: person.phone,
      });

      await db.query(
        "update public.parties set party_kind='person',party_kind_source='staff' where id=$1",
        [a],
      );
      await addPerson(db, tenant, {
        name: "J. Hale",
        phone: person.phone,
        type: "organization",
      });
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
    }));

  it.each(["North", "Hope House"])(
    "checks both legal and display names of organizations against %s",
    (second) =>
      rollback(async () => {
        const tenant = await organization(db);
        await addPerson(db, tenant, {
          name: "South",
          phone: person.phone,
          type: "organization",
          organization: "Hope House",
        });
        await addPerson(db, tenant, {
          name: second,
          phone: person.phone,
          type: "organization",
          organization: second === "North" ? "HOPE HOUSE" : "Another Group",
        });
        await db.query(
          "update public.donors set organization=null where tenant_id=$1",
          [tenant],
        );
        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(0, 1),
        );
      }),
  );

  it("falls back to the party display name and ignores a legacy organization label", () =>
    rollback(async () => {
      const tenant = await organization(db);

      const a = await addPerson(db, tenant, {
        name: null,
        phone: person.phone,
        organization: "Another Label",
      });

      await db.query("update public.parties set display_name=$2 where id=$1", [
        a,
        person.name,
      ]);

      const b = await addPerson(db, tenant, {
        name: person.name,
        phone: person.phone,
      });

      await addPerson(db, tenant, {
        name: "Another Label",
        phone: person.phone,
      });
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, 1),
      );
      const [pair] = await candidates(db, tenant);
      expect(pair).toBeDefined();

      if (!pair) {
        return;
      }

      const sortPair = (ids: [string, string]) =>
        ids.toSorted((left, right) => left.localeCompare(right));

      expect(sortPair([pair.a, pair.b])).toEqual(sortPair([a, b]));
      expect(pair.signals).toEqual([
        "people_search",
        "same_phone",
        "same_name",
      ]);
    }));

  it.each([
    ["J. Hale", "Jordan Hale", true],
    ["Jordan Lane Hale", "J Hale", true],
    ["Jor", "Jordan Hale", false],
    ["Hale", "Hale", false],
    ["Jor Hale", "Jordan Hale", false],
    ["Jane Hale", "Jordan Hale", false],
    ["José M. PéRez", "Jose\u0301 Pe\u0301rez", true],
    ["José Pérez", "Jose Pérez", false],
    ["Jo\u200Drdan Ha\u200Ble", "J. Hale", true],
    ["J. Hale", "Jordan Hall", false],
    [" ", "Jordan Hale", false],
  ])("compares person names %s and %s in both orders", async (a, b, same) => {
    const result = await db.query(
      "select private.crm_similar_names($1,$2) as ab, private.crm_similar_names($2,$1) as ba",
      [a, b],
    );

    expect(result.rows).toEqual([{ ab: same, ba: same }]);
  });

  it("files only same-tenant pairs through the stored anchor and never resurrects them", () =>
    rollback(async () => {
      await finishExistingSearches(db);
      const a = await organization(db);
      const b = await organization(db);

      for (const tenant of [a, b]) {
        await matching(db, tenant);
        await addPerson(db, tenant, {
          name: "One Person",
          email: "Same@Example.org",
          address: person.address,
        });
      }

      await db.query(`create function pg_temp.check_scan_role() returns trigger
          language plpgsql as $$
          begin
            if current_user <> 'tenant_guard' or new.tenant_id <> tenant_guard.current_tenant_id()
               or not row_security_active('public.donors') or not row_security_active('public.donor_merge_candidates') then
              raise exception 'Candidate outside the guard';
            end if;
            return new;
          end;
          $$;
          create trigger check_scan_role before insert on public.donor_merge_candidates
            for each row execute function pg_temp.check_scan_role()`);

      const ids = await due(db);
      const id = await anchor(db, a);
      expect(ids).toContain(id);
      expect(ids).toContain(await anchor(db, b));
      await expect(scan(db, id)).resolves.toEqual(filed(0, 1));
      await expect(candidates(db, b)).resolves.toEqual([]);
      await expect(candidates(db, a)).resolves.toEqual([
        expect.objectContaining({
          confidence: "possible",
          signals: ["people_search", "same_phone", "same_address", "same_name"],
          status: "open",
        }),
      ]);
      await expect(scan(db, id)).resolves.toEqual(filed());
      await expect(due(db)).resolves.not.toContain(id);
      expect(
        (
          await db.query(
            `select c.id from public.donor_merge_candidates c
      join public.donors d on d.id in (c.existing_donor_id,c.incoming_donor_id)
      where c.tenant_id in ($1,$2) and (c.tenant_id<>d.tenant_id or c.existing_donor_id=c.incoming_donor_id)`,
            [a, b],
          )
        ).rows,
      ).toEqual([]);
    }));

  it("files the best tier first with words alone and continues at the next pair", () =>
    rollback(async () => {
      await finishExistingSearches(db);
      const tenant = await organization(db);
      const sharer = await addPerson(db, tenant, person);
      await share(db, tenant, sharer, "j.hale+gift@example.org");
      await addPerson(db, tenant, {
        ...person,
        email: " J.Hale+Gift@EXAMPLE.org ",
      });
      await addPerson(db, tenant, {
        name: "I. Scott",
        address: person.address,
      });
      await addPerson(db, tenant, {
        name: "Irene Scott",
        address: { street: " 10 OAK ", zip: "a1 3bb" },
      });
      await due(db);
      const id = await anchor(db, tenant);
      await expect(scan(db, id, 1)).resolves.toEqual(filed(1, 0, 0, true));
      await expect(due(db)).resolves.toContain(id);
      await expect(scan(db, id, 1)).resolves.toEqual(filed(0, 0, 1));
      await expect(candidates(db, tenant)).resolves.toEqual([
        expect.objectContaining({
          confidence: "high",
          signals: [
            "people_search",
            "same_mailbox",
            "same_phone",
            "same_address",
            "same_name",
          ],
        }),
        expect.objectContaining({
          confidence: "low",
          signals: ["people_search", "same_address", "similar_name"],
        }),
      ]);
    }));
});
