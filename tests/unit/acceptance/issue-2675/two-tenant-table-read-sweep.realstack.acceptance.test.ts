import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  inTx,
  role,
} from "../issue-2681/wp8a-rest1-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const GIVEHOPE = "00000000-0000-0000-0000-000000000001";
const HARBOR = "00000000-0000-0000-0000-000000000002";
const DEMO_OWNER = "11111111-1111-1111-1111-111111111111";
const HARBOR_ADMIN = "33333333-3333-3333-3333-333333333333";
const TWO_ORG_DONOR = "44444444-4444-4444-4444-444444444444";
const CARE_STAFF = "55555555-5555-5555-5555-555555555555";
const TWO_ORG_WORKER = "57000000-0000-4000-8000-000000000001";

type Reader = {
  label: string;
  tenant: string;
  user: string;
  as: "staff" | "donor" | "missionary";
  sees: string[];
  judges: string[];
};

const GIVEHOPE_FACES = [
  "public.account_links",
  "public.funds",
  "public.legal_entities",
  "public.missionaries",
  "public.parties",
];

const HARBOR_FACES = [
  ...GIVEHOPE_FACES,
  "public.donations",
  "public.donor_pledges",
  "public.donors",
  "public.member_care_activities",
  "public.posts",
];

const READERS: Reader[] = [
  {
    label: "GiveHope administrator",
    tenant: GIVEHOPE,
    user: DEMO_OWNER,
    as: "staff",
    sees: ["public.donors", "public.funds", "public.missionaries"],
    judges: GIVEHOPE_FACES,
  },
  {
    label: "GiveHope member care staff",
    tenant: GIVEHOPE,
    user: CARE_STAFF,
    as: "staff",
    sees: ["public.missionaries", "public.member_care_activities"],
    judges: GIVEHOPE_FACES,
  },
  {
    label: "GiveHope two-organization donor",
    tenant: GIVEHOPE,
    user: TWO_ORG_DONOR,
    as: "donor",
    sees: ["public.account_links"],
    judges: GIVEHOPE_FACES,
  },
  {
    label: "GiveHope two-organization missionary",
    tenant: GIVEHOPE,
    user: TWO_ORG_WORKER,
    as: "missionary",
    sees: ["public.missionaries"],
    judges: GIVEHOPE_FACES,
  },
  {
    label: "Harbor Light administrator",
    tenant: HARBOR,
    user: HARBOR_ADMIN,
    as: "staff",
    sees: ["public.funds", "public.missionaries"],
    judges: HARBOR_FACES,
  },
  {
    label: "Harbor Light two-organization donor",
    tenant: HARBOR,
    user: TWO_ORG_DONOR,
    as: "donor",
    sees: ["authz.memberships"],
    judges: HARBOR_FACES,
  },
  {
    label: "Harbor Light two-organization worker",
    tenant: HARBOR,
    user: TWO_ORG_WORKER,
    as: "missionary",
    sees: ["public.missionaries"],
    judges: HARBOR_FACES,
  },
];

const OWN_PERSON_ROWS = new Set(["authz.memberships", "public.profiles"]);

type Held = { table: string; open: boolean; givehope: number; harbor: number };

async function heldRows(db: Client): Promise<Held[]> {
  const tables = readRows(
    (
      await db.query(
        `SELECT pg_catalog.format('%I.%I', n.nspname, c.relname) AS name,
                pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE')
                  AND pg_catalog.has_any_column_privilege('authenticated', c.oid, 'SELECT') AS open
           FROM pg_catalog.pg_class AS c
           JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_attribute AS a
             ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
          WHERE c.relkind IN ('r', 'p')
            AND n.nspname IN ('public', 'private', 'authz', 'platform')
          ORDER BY 1`,
      )
    ).rows,
  ).map((row) => ({
    table: readText(readColumn(row, "name")),
    open: readColumn(row, "open") === true,
  }));

  const counted = readRows(
    (
      await db.query(
        tables
          .map(
            ({ table }) =>
              `SELECT '${table}' AS name,
                      pg_catalog.count(*) FILTER (WHERE tenant_id = '${GIVEHOPE}')::int AS givehope,
                      pg_catalog.count(*) FILTER (WHERE tenant_id = '${HARBOR}')::int AS harbor
                 FROM ${table}`,
          )
          .join(" UNION ALL "),
      )
    ).rows,
  );

  const byName = new Map(
    counted.map((row) => [readText(readColumn(row, "name")), row]),
  );

  return tables.map(({ table, open }) => ({
    table,
    open,
    givehope: readInteger(readColumn(byName.get(table), "givehope")),
    harbor: readInteger(readColumn(byName.get(table), "harbor")),
  }));
}

async function sweep(db: Client, held: Held[], reader: Reader) {
  await role(db, null);

  const assignment = readRowId(
    (
      await db.query(
        `SELECT id FROM authz.memberships
          WHERE user_id = $1 AND tenant_id = $2 AND role = $3::authz.membership_role AND is_active`,
        [reader.user, reader.tenant, reader.as],
      )
    ).rows[0],
  );

  const who = { user: reader.user, tenant: reader.tenant, assignment };
  const foreign: string[] = [];
  const own: string[] = [];
  const judged: string[] = [];

  for (const { table, open, givehope, harbor } of held) {
    const theirs = reader.tenant === GIVEHOPE ? harbor : givehope;

    if (!open || (theirs === 0 && !reader.sees.includes(table))) {
      continue;
    }

    await role(db, null);
    await db.query(`GRANT SELECT (tenant_id) ON ${table} TO authenticated`);

    const answer = await asCaller(
      db,
      who,
      `SELECT pg_catalog.count(*) FILTER (WHERE tenant_id = $1)::int AS own,
              pg_catalog.count(*) FILTER (
                WHERE tenant_id <> $1 ${OWN_PERSON_ROWS.has(table) ? "AND user_id <> $2" : "AND $2::uuid IS NOT NULL"}
              )::int AS theirs
         FROM ${table}`,
      [reader.tenant, reader.user],
    );

    if (!answer.ok) {
      throw new Error(
        `${reader.label} reading ${table}: ${answer.code} ${answer.message}`,
      );
    }

    judged.push(table);
    const seen = readInteger(readColumn(answer.rows[0], "theirs"));

    if (seen > 0) {
      foreign.push(`${table}: ${seen} of ${theirs}`);
    }

    if (readInteger(readColumn(answer.rows[0], "own")) > 0) {
      own.push(table);
    }
  }

  await role(db, null);

  return { foreign, own, judged };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-24: no signed-in reader sees another organization's row in any tenant table of the seeded database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("holds rows of both organizations to compare, and names the tenant tables the seed leaves without them", async () => {
      const held = await heldRows(db);

      const both = held
        .filter(({ givehope, harbor }) => givehope > 0 && harbor > 0)
        .map(({ table }) => table);

      const single = held
        .filter(({ givehope, harbor }) => givehope > 0 !== harbor > 0)
        .map(({ table }) => table);

      const empty = held
        .filter(({ givehope, harbor }) => givehope === 0 && harbor === 0)
        .map(({ table }) => table);

      const closed = held
        .filter(({ open, givehope, harbor }) => !open && givehope + harbor > 0)
        .map(({ table }) => table);

      console.info(
        [
          `Of ${held.length} tenant tables, ${both.length} hold rows of both seeded organizations.`,
          `Rows of one organization only, so swept from the other side only (${single.length}): ${single.join(", ")}`,
          `Seeded but closed to every signed-in reader (${closed.length}): ${closed.join(", ")}`,
          `No seeded row, so not covered by this sweep (${empty.length}): ${empty.join(", ")}`,
        ].join("\n"),
      );

      expect(both).toEqual(
        expect.arrayContaining([
          "authz.memberships",
          "public.account_links",
          "public.funds",
          "public.legal_entities",
          "public.missionaries",
          "public.parties",
          "public.profiles",
          "public.sites",
        ]),
      );
      expect(single).toEqual(
        expect.arrayContaining(["public.donations", "public.donors"]),
      );
    });

    it.each(READERS)(
      "$label reads no row of the other organization except their own membership and profile",
      (reader) =>
        inTx(db, async () => {
          const { foreign, own, judged } = await sweep(
            db,
            await heldRows(db),
            reader,
          );

          expect(foreign).toEqual([]);
          expect(own).toEqual(expect.arrayContaining(reader.sees));
          expect(judged).toEqual(expect.arrayContaining(reader.judges));
        }),
    );

    it("reports the table when its read policy loses the organization condition", () =>
      inTx(db, async () => {
        await db.query(
          'ALTER POLICY "tenant scoped read" ON public.funds USING ((SELECT authz.staff_read()) AND system_purpose IS NULL)',
        );
        const held = await heldRows(db);

        for (const reader of READERS.filter(({ as }) => as === "staff")) {
          const { foreign } = await sweep(db, held, reader);
          expect(foreign, reader.label).toEqual([
            expect.stringMatching(/^public\.funds: [1-9]\d* of \d+$/),
          ]);
        }
      }));
  },
);
