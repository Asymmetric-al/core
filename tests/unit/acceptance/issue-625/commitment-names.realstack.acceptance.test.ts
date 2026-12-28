import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { party } from "../issue-570/harness";
import { graph, id, literal, tenant } from "../issue-608/harness";
import {
  pledges,
  seedAnonymousGifts,
} from "../issue-2677/anonymous-giver-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migration job supplies a database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

const record = z.object({
  recordId: z.string(),
  displayName: z.string(),
  primaryContactName: z.string().nullable(),
  location: z.string().nullable(),
  secondaryLabel: z.string().nullable(),
  dedupeKey: z.string().nullable(),
  recordKind: z.string(),
  donorId: z.string().nullable(),
  commitmentAmountCents: z.number().nullable(),
});

describe.skipIf(!ADMIN_URL)("AL-625 CRM commitment names", () => {
  const { db, read, setup } = graph();
  const donor = id.donorRecord;

  async function page(
    term: string | null = null,
    who: "finance" | "care" | "foreignStaff" = "care",
    domains = "{}",
  ) {
    const sql = `select public.crm_relationships_page('${tenant}',${literal(term)},'${domains}'::text[],'displayName',false,0,100,now())->'rows' as records`;
    const result = await read(sql, who);

    return z.array(record).parse(result[0]?.records);
  }

  async function name() {
    await seedAnonymousGifts(db);
    await db.query(
      "update donors set name='José Example',type='individual',spouse='Spousemarker',location='Townmarker' where id=$1",
      [donor],
    );
  }

  async function protect(person = donor) {
    await db.query(
      "update parties set security_level='restricted',security_level_source='manual',public_alias='Team Birch' where id=$1",
      [person],
    );
  }

  it.each(["standard", "sensitive"])(
    "preserves the %s giver and contact, even when an accent is typed as two characters",
    (level) =>
      setup(async () => {
        await name();
        await db.query(
          "update parties set security_level=$2,security_level_source='manual' where id=$1",
          [donor, level],
        );
        const result = await page("Jose\u0301");

        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: pledges.open,
            displayName: "José Example pledge",
            primaryContactName: "José Example",
          }),
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: donor,
            recordKind: "person",
            location: "Townmarker",
            primaryContactName: "Spousemarker",
          }),
        );
        expect(result).toContainEqual(
          expect.objectContaining({ recordId: donor, recordKind: "household" }),
        );
        await db.query("update donors set name='Νίκος' where id=$1", [donor]);

        const greek = await page("Νι\u0301κος");
        expect(greek).toContainEqual(
          expect.objectContaining({
            recordId: pledges.open,
            primaryContactName: "Νίκος",
          }),
        );
      }),
  );

  it("shows the protected alias on commitments and keeps anonymous pledges anonymous for member care", () =>
    setup(async () => {
      await name();
      await protect();
      await db.query("update donors set type='church' where id=$1", [donor]);

      const care = await page(null, "care", "{pledges}");
      const finance = await page(null, "finance", "{pledges}");

      expect(
        care.find((row) => row.recordId === pledges.withheld),
      ).toMatchObject({
        displayName: "Anonymous pledge",
        primaryContactName: "Anonymous",
        donorId: null,
      });
      expect(care.find((row) => row.recordId === pledges.open)).toMatchObject({
        displayName: "Team Birch pledge",
        primaryContactName: "Team Birch",
      });
      expect(
        finance.find((row) => row.recordId === pledges.withheld),
      ).toMatchObject({
        displayName: "Team Birch pledge",
        primaryContactName: "Team Birch",
      });
      expect(care.map((row) => row.commitmentAmountCents)).toEqual(
        finance.map((row) => row.commitmentAmountCents),
      );
      const matches = await page("Birch");

      expect(matches.filter((row) => row.recordId === donor)).toMatchObject([
        {
          recordKind: "person",
          location: null,
          primaryContactName: null,
          secondaryLabel: null,
        },
      ]);
      expect(
        matches.find((row) => row.recordId === pledges.open),
      ).toBeDefined();

      for (const term of ["José", "Spousemarker", "Townmarker"]) {
        await expect(page(term)).resolves.toEqual([]);
      }

      await expect(page(null, "foreignStaff")).resolves.toEqual([]);
    }));

  it("withholds a name without an alias and groups by the donor ID", () =>
    setup(async () => {
      await name();
      await db.query("set local session_replication_role=replica");
      await db.query(
        "update parties set security_level='restricted',security_level_source='unreviewed_default',public_alias=null where id=$1",
        [donor],
      );
      await db.query("set local session_replication_role=origin");

      const result = await page();
      expect(result.find((row) => row.recordId === pledges.open)).toMatchObject(
        {
          displayName: "Name withheld pledge",
          primaryContactName: "Name withheld",
        },
      );
      expect(result.filter((row) => row.recordId === donor)).toMatchObject([
        {
          displayName: "Name withheld",
          dedupeKey: `person:${donor}`,
          location: null,
          primaryContactName: null,
        },
      ]);
    }));

  it("checks every step of a merge before naming a giver", () =>
    setup(async () => {
      await name();
      const middle = await party(db, "person", tenant);
      const survivor = await party(db, "person", tenant);

      await db.query("update parties set merged_into_party_id=$2 where id=$1", [
        donor,
        middle,
      ]);
      await db.query("update parties set merged_into_party_id=$2 where id=$1", [
        middle,
        survivor,
      ]);
      const visible = await page("José");
      expect(
        visible.find((row) => row.recordId === pledges.open),
      ).toBeDefined();

      await protect(survivor);
      await expect(page("José")).resolves.toEqual([]);
      const masked = await page();
      expect(masked.find((row) => row.recordId === pledges.open)).toMatchObject(
        {
          displayName: "Name withheld pledge",
          primaryContactName: "Name withheld",
        },
      );
    }));
});
