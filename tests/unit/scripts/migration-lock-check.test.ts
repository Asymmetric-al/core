import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  DONORS,
  FAILING_FORMS,
  kinds,
  migrationsRepo,
  removeTempDirs,
  repoRoot,
} from "./support/migration-lock-fixtures";
import { tableName } from "../../../scripts/lib/migration-lock-state.mjs";
import {
  LARGE_TABLES,
  findLockHazards as scanLockHazards,
} from "../../../scripts/lib/migration-locks.mjs";
import {
  ALTER_TABLE_RE,
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "../../../scripts/lib/migration-sql.mjs";
import {
  IDENTIFIER_SOURCE,
  QUALIFIED_NAME_SOURCE,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "../../../scripts/lib/sql-signature.mjs";

const lockFindings = z.array(
  z.looseObject({
    kind: z.string(),
    line: z.number().int(),
    table: z.string().nullable().optional(),
    detail: z.string(),
  }),
);

function findLockHazards(...args: Parameters<typeof scanLockHazards>) {
  return lockFindings.parse(scanLockHazards(...args));
}

const statementsWithText = z.array(z.object({ text: z.string() }));

describe("the large-table list", () => {
  afterEach(removeTempDirs);

  it("gives every table a reason that says what makes it grow", () => {
    expect(Object.keys(LARGE_TABLES).length).toBeGreaterThanOrEqual(15);

    for (const [table, reason] of Object.entries(LARGE_TABLES)) {
      expect(table, table).toMatch(/^(?:public|private|authz)\.[a-z_]+$/);
      expect(reason.split(/\s+/).length, table).toBeGreaterThan(3);
    }
  });

  it("lists the tables that grow with mail and Connect events, gift and operation audit, receipts and logins", () => {
    expect(Object.keys(LARGE_TABLES)).toEqual(
      expect.arrayContaining([
        "public.email_events",
        "public.stripe_connect_events",
        "public.staged_gift_audit_events",
        "public.contribution_operation_audit_events",
        "public.gift_receipt_records",
        "public.account_links",
      ]),
    );
  });

  const GROWING_TABLES = [
    "private.import_bindings",
    "private.donor_giving",
    "private.donor_email_provenance",
    "private.recurring_proofs",
    "private.giving_month",
    "private.receipt_reissues",
    "public.payment_observations",
    "private.listed_payment_invoices",
    "public.gift_receipt_files",
    "public.donation_intake_lines",
    "public.donation_intake_contacts",
    "public.staged_gift_allocations",
    "authz.memberships",
    "private.crm_donor_giving",
    "private.ministry_update_create_keys",
    "private.workflow_mail_outcomes",
    "private.outside_journal_sources",
    "public.communication_events",
    "public.communication_event_relations",
    "public.imports_migration_deletion_log",
    "public.workflow_chunk_leases",
    "public.media_uses",
    "private.cms_media_site_uses",
    "private.cms_media_release_answers",
    "private.site_address_receipts",
  ];

  it("lists the growing private and authz tables and the gift, intake, payment, message and import tables", () => {
    expect(Object.keys(LARGE_TABLES)).toEqual(
      expect.arrayContaining([...GROWING_TABLES, "public.profiles"]),
    );
  });

  it.each(GROWING_TABLES)("refuses a plain index build on %s", (table) => {
    expect(kinds(`CREATE INDEX fr_probe_idx ON ${table} (tenant_id);`)).toEqual(
      [["INDEX_NOT_CONCURRENT", table]],
    );
  });

  function tableChanges(root: string) {
    const created = new Set<string>();
    const dropped = new Set<string>();
    const renamed: string[] = [];
    const dir = path.join(root, "supabase", "migrations");

    const createTable = new RegExp(
      `^CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${QUALIFIED_NAME_SOURCE})`,
      "i",
    );

    for (const file of readdirSync(dir).filter((name) =>
      /^\d{14}_.+\.sql$/.test(name),
    )) {
      const sql = readFileSync(path.join(dir, file), "utf-8");

      const statements = splitStatementsWithLines(
        stripCommentsAndLiteralsFromSql(sql),
      );

      for (const { text } of statementsWithText.parse(statements)) {
        const statement = text.trim();
        const create = createTable.exec(statement);

        if (create) {
          created.add(tableName(create[1]));
        }

        const drop =
          /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+?)(?:\s+(?:CASCADE|RESTRICT))?$/i.exec(
            statement,
          );

        if (drop) {
          for (const name of splitTopLevelCommas(drop[1])) {
            dropped.add(tableName(name));
          }
        }

        const alter = ALTER_TABLE_RE.exec(statement);

        if (!alter) {
          continue;
        }

        assert.isDefined(alter[2]);

        if (/^RENAME\s+TO\b/i.test(alter[2])) {
          renamed.push(tableName(alter[1]));
        }
      }
    }

    return { created, dropped, renamed };
  }

  const SMALL_DONOR_AND_GIFT_CHILDREN = {
    "public.account_claim_requests":
      "one row per donor account-claim attempt, and #2255 criterion 15 forbids naming it under scripts/ while forbidding later migrations from altering it",
    "public.campaigns":
      "one row per campaign a tenant runs; creator_donor_id only names who started it",
    "public.contribution_correction_requests":
      "one row per correction a staff member asks for on a posted gift",
    "public.donor_avatar_clears":
      "one row per donor who clears an avatar, at most one each",
    "public.donor_avatar_uploads":
      "one row per avatar a signed-in donor uploads",
    "public.donor_merge_audit": "one row per merge staff confirm",
    "public.donor_merge_candidates":
      "a review queue: one row per possible duplicate, a small share of donors, each resolved by staff",
    "public.donor_merge_redirects": "one row per merged-away donor",
    "public.legacy_account_invitations":
      "the invitations sent once to legacy donors, single use",
    "private.field_account_integrity_cases":
      "one row per fault found in the Field Accounts; posted_gift_id names a gift that was not counted, which Core repairs itself",
    "private.party_kind_donor_exclusions":
      "at most one row per donor whose type or party changed after creation; never written on ordinary donor inserts",
    "private.field_account_integrity_cases":
      "one row per fault a check of Field Accounts found, at most a hundred open for each cause, legal entity and currency",
    "private.posted_item_commands":
      "one row per staff command on a posted gift",
    "private.posted_refund_reservations":
      "one row per staff refund of a posted gift",
  } satisfies Record<string, string>;

  function foreignKeyHolders(root: string, parents: readonly string[]) {
    const holders = new Set<string>();
    const dir = path.join(root, "supabase", "migrations");

    const holder = new RegExp(
      `\\b(?:CREATE\\s+(?:UNLOGGED\\s+)?TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?|ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?)(${QUALIFIED_NAME_SOURCE})`,
      "i",
    );

    const references = new RegExp(
      `\\bREFERENCES\\s+(${QUALIFIED_NAME_SOURCE})`,
      "gi",
    );

    const renameTo = new RegExp(`^RENAME\\s+TO\\s+(${IDENTIFIER_SOURCE})`, "i");

    const setSchema = new RegExp(
      `^SET\\s+SCHEMA\\s+(${IDENTIFIER_SOURCE})`,
      "i",
    );

    const doBody = z.array(z.object({ text: z.string() }));

    for (const file of readdirSync(dir)
      .filter((name) => /^\d{14}_.+\.sql$/.test(name))
      .toSorted()) {
      const sql = readFileSync(path.join(dir, file), "utf-8");
      const bodies: unknown[] = [];

      const statements = statementsWithText.parse(
        splitStatementsWithLines(stripCommentsAndLiteralsFromSql(sql, bodies)),
      );

      const pieces = statements.flatMap(({ text }) => {
        const block = /^\s*DO\b[^$]*\$(\d+)\$/i.exec(text);
        const body = block ? doBody.parse(bodies)[Number(block[1])] : undefined;

        return body
          ? statementsWithText.parse(
              splitStatementsWithLines(
                stripCommentsAndLiteralsFromSql(body.text),
              ),
            )
          : [{ text }];
      });

      for (const { text } of pieces) {
        const trimmed = text.trim();

        const drop =
          /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+?)(?:\s+(?:CASCADE|RESTRICT))?$/i.exec(
            trimmed,
          );

        if (drop) {
          for (const name of splitTopLevelCommas(drop[1])) {
            holders.delete(tableName(name));
          }

          continue;
        }

        const alter = ALTER_TABLE_RE.exec(trimmed);

        if (alter?.[1] && alter[2]) {
          const oldName = tableName(alter[1]);
          const renamed = renameTo.exec(alter[2]);

          if (renamed?.[1]) {
            if (holders.has(oldName)) {
              const [schema] = oldName.split(".");
              holders.delete(oldName);
              holders.add(`${schema}.${normalizeQualifiedName(renamed[1])}`);
            }

            continue;
          }

          const moved = setSchema.exec(alter[2]);

          if (moved?.[1]) {
            if (holders.has(oldName)) {
              const [, bare] = oldName.split(".");
              holders.delete(oldName);
              holders.add(`${normalizeQualifiedName(moved[1])}.${bare}`);
            }

            continue;
          }
        }

        const owner = holder.exec(trimmed);

        if (!owner?.[1]) {
          continue;
        }

        const table = tableName(owner[1]);

        for (const [, referenced = ""] of trimmed
          .slice(owner.index)
          .matchAll(references)) {
          const parent = tableName(referenced);

          if (parents.includes(parent) && parent !== table) {
            holders.add(table);
          }
        }
      }
    }

    return [...holders].toSorted();
  }

  it("lists every table that holds a foreign key to a donor or a posted gift, or names why it stays small", () => {
    const holders = foreignKeyHolders(repoRoot, [
      "public.donors",
      "public.posted_gifts",
    ]);

    expect(holders).toEqual(
      expect.arrayContaining([
        "private.donor_giving",
        "private.receipt_reissues",
        "public.gift_receipt_facts",
        "public.posted_gift_lines",
      ]),
    );

    const unlisted = holders.filter(
      (table) =>
        !(table in LARGE_TABLES) && !(table in SMALL_DONOR_AND_GIFT_CHILDREN),
    );

    expect(
      unlisted,
      "add each to LARGE_TABLES in scripts/lib/migration-locks.mjs with what makes it grow, or to SMALL_DONOR_AND_GIFT_CHILDREN with why it stays small",
    ).toEqual([]);

    for (const table of Object.keys(SMALL_DONOR_AND_GIFT_CHILDREN)) {
      expect(holders, table).toContain(table);
      expect(table in LARGE_TABLES, table).toBe(false);
    }
  });

  it("fails the foreign-key rule for a new child of a donor or a posted gift", () => {
    const { dir } = migrationsRepo({
      "20270301010000_child.sql":
        "CREATE TABLE private.donor_notes (tenant_id uuid, donor_id uuid, FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors (tenant_id, id));\nCREATE TABLE public.gift_tags (id uuid, posted_gift_id uuid REFERENCES posted_gifts (id));\nALTER TABLE public.funds ADD COLUMN donor_id uuid REFERENCES public.donors;\nCREATE TABLE public.donors_copy (id uuid REFERENCES public.donors_archive (id));\nDO $$ BEGIN IF true THEN ALTER TABLE private.donor_flags ADD CONSTRAINT f FOREIGN KEY (donor_id) REFERENCES public.donors (id); END IF; END $$;\nCREATE FUNCTION public.never_run() RETURNS void LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE public.ledger_notes ADD FOREIGN KEY (g) REFERENCES public.posted_gifts (id); END $$;",
    });

    expect(
      foreignKeyHolders(dir, ["public.donors", "public.posted_gifts"]),
    ).toEqual([
      "private.donor_flags",
      "private.donor_notes",
      "public.funds",
      "public.gift_tags",
    ]);
  });

  it("tracks renamed, schema-moved and dropped-then-recreated foreign-key holders in migration order", () => {
    const { dir } = migrationsRepo({
      "20270301010000_create.sql":
        "CREATE TABLE private.donor_notes (id uuid, donor_id uuid REFERENCES public.donors (id));\nCREATE TABLE public.gift_tags (id uuid, posted_gift_id uuid REFERENCES public.posted_gifts (id));\nCREATE TABLE public.moved_notes (id uuid, donor_id uuid REFERENCES public.donors (id));\nCREATE TABLE public.dropped_only (id uuid, donor_id uuid REFERENCES public.donors (id));",
      "20270301020000_rename_and_drop.sql":
        "ALTER TABLE private.donor_notes RENAME TO donor_notes_archive;\nALTER TABLE public.moved_notes SET SCHEMA private;\nDROP TABLE public.gift_tags, public.dropped_only;",
      "20270301030000_recreate.sql":
        "CREATE TABLE public.gift_tags (id uuid, posted_gift_id uuid REFERENCES public.posted_gifts (id));",
    });

    expect(
      foreignKeyHolders(dir, ["public.donors", "public.posted_gifts"]),
    ).toEqual([
      "private.donor_notes_archive",
      "private.moved_notes",
      "public.gift_tags",
    ]);
  });

  it.each([" ", "\n"])("recognizes a table rename across %j", (space) => {
    const { dir } = migrationsRepo({
      "20270311170000_rename.sql": `ALTER TABLE public.donors${space}RENAME TO donor_archive;`,
    });

    expect(tableChanges(dir).renamed).toEqual([DONORS]);
  });

  it("names only tables the migration chain creates and never drops or renames", () => {
    const { created, dropped, renamed } = tableChanges(repoRoot);
    expect(created.size).toBeGreaterThan(100);

    for (const table of Object.keys(LARGE_TABLES)) {
      expect(created.has(table), `${table} is created`).toBe(true);
      expect(dropped.has(table), `${table} is dropped`).toBe(false);
      expect(renamed, `${table} is renamed`).not.toContain(table);
    }
  });
});

describe("the lock check on a large table", () => {
  it.each(FAILING_FORMS)("fails %s", (_case, sql, kind, count = 1) => {
    expect(kinds(sql)).toEqual(
      Array.from({ length: count }, () => [kind, DONORS]),
    );
  });

  it.each(FAILING_FORMS)(
    "passes %s on a table that is not on the list",
    (_case, sql) => {
      expect(kinds(sql.replaceAll("public.donors", "public.funds"))).toEqual(
        [],
      );
    },
  );

  it.each(FAILING_FORMS)(
    "passes %s on the table the same file creates",
    (_case, sql) => {
      const created =
        "CREATE TABLE public.donors (id uuid, city text, code text, email text, status text, fund_id uuid, total_given bigint, archived boolean);\n";

      expect(kinds(created + sql)).toEqual([]);
    },
  );

  it("still judges a table the file names in CREATE TABLE IF NOT EXISTS, which already exists", () => {
    expect(
      kinds(
        "CREATE TABLE IF NOT EXISTS public.donors (id uuid);\nCREATE INDEX donors_city_idx ON public.donors (city);",
      ),
    ).toEqual([["INDEX_NOT_CONCURRENT", DONORS]]);
    expect(
      kinds(
        "CREATE TABLE IF NOT EXISTS public.donor_notes (id uuid, donor_id uuid);\nCREATE INDEX donor_notes_donor_idx ON public.donor_notes (donor_id);",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a function body",
      (sql: string) =>
        `CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $body$\nBEGIN\n  ${sql}\nEND\n$body$;`,
    ],
    [
      "a trigger function body",
      (sql: string) =>
        `CREATE OR REPLACE FUNCTION public.f() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN ${sql} RETURN NEW; END $fn$;`,
    ],
    [
      "line comments",
      (sql: string) =>
        sql
          .split("\n")
          .map((line) => `-- ${line}`)
          .join("\n"),
    ],
    ["a block comment", (sql: string) => `/* ${sql} */`],
    [
      "a nested block comment",
      (sql: string) => `/* outer /* ${sql} */ still a comment */`,
    ],
  ])("passes every form inside %s", (_case, wrap) => {
    for (const [, sql] of FAILING_FORMS) {
      expect(kinds(wrap(sql)), sql).toEqual([]);
    }
  });

  it("passes every form inside a string literal", () => {
    for (const [, sql] of FAILING_FORMS) {
      const quoted = sql.replaceAll("'", "''");
      expect(kinds(`SELECT '${quoted}';`), sql).toEqual([]);
      expect(kinds(`SELECT E'${quoted}';`), sql).toEqual([]);
      expect(
        kinds(`COMMENT ON TABLE public.donors IS '${quoted}';`),
        sql,
      ).toEqual([]);
    }
  });

  it("passes an UPDATE and a DELETE in a SQL-standard function body, which run when the function is called", () => {
    expect(
      kinds(
        [
          "CREATE FUNCTION public.touch_donors() RETURNS void LANGUAGE sql",
          "BEGIN ATOMIC",
          "  UPDATE public.donors SET status = CASE WHEN archived THEN 'archived' ELSE status END;",
          "  DELETE FROM public.donors WHERE false;",
          "END;",
          "REVOKE ALL ON FUNCTION public.touch_donors() FROM PUBLIC;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([
    ["public.donors", "CREATE INDEX donors_city_idx ON public.donors (city);"],
    ["unqualified", "CREATE INDEX donors_city_idx ON donors (city);"],
    ["quoted", 'CREATE INDEX donors_city_idx ON "donors" (city);'],
    [
      "quoted and qualified",
      'CREATE INDEX donors_city_idx ON public."donors" (city);',
    ],
    [
      "both parts quoted",
      'CREATE INDEX donors_city_idx ON "public"."donors" (city);',
    ],
    ["upper case", "CREATE INDEX DONORS_CITY_IDX ON PUBLIC.DONORS (CITY);"],
    ["ON ONLY", "CREATE INDEX donors_city_idx ON ONLY public.donors (city);"],
    [
      "IF NOT EXISTS",
      "CREATE INDEX IF NOT EXISTS donors_city_idx ON public.donors (city);",
    ],
    ["no index name", "CREATE INDEX ON public.donors (city);"],
    [
      "a method",
      "CREATE INDEX donors_tags_idx ON public.donors USING gin (tags);",
    ],
    [
      "ALTER TABLE ONLY",
      "ALTER TABLE ONLY public.donors ADD CONSTRAINT donors_total_check CHECK (total_given >= 0);",
    ],
    [
      "ALTER TABLE IF EXISTS ONLY",
      "ALTER TABLE IF EXISTS ONLY donors ALTER COLUMN email SET NOT NULL;",
    ],
    [
      "a quoted ALTER TABLE",
      'ALTER TABLE "public"."donors" ADD COLUMN IF NOT EXISTS token uuid DEFAULT gen_random_uuid();',
    ],
    ["UPDATE ONLY", "UPDATE ONLY donors SET status = 'x';"],
    ["DELETE FROM ONLY", 'DELETE FROM ONLY "donors" WHERE archived;'],
  ])("names the table when it is written %s", (_case, sql) => {
    expect(findLockHazards(sql).map((finding) => finding.table)).toEqual([
      DONORS,
    ]);
  });

  it('does not take "Donors" in quotes, another table, for public.donors', () => {
    expect(
      kinds('CREATE INDEX donors_city_idx ON public."Donors" (city);'),
    ).toEqual([]);
  });

  it("keeps the command line after a non-BMP name in a nested condition", () => {
    const findings = findLockHazards(
      [
        "DO $$ BEGIN",
        '  IF EXISTS (SELECT 1 AS "🚀") THEN',
        "CREATE INDEX donors_city_idx ON public.donors (city);",
        "  END IF;",
        "END $$;",
      ].join("\n"),
    );

    expect(findings).toMatchObject([
      { line: 3, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
    ]);
  });

  it("reports each finding on the line its statement starts", () => {
    const findings = findLockHazards(
      [
        "-- header",
        "BEGIN;",
        "SET LOCAL lock_timeout = '5s';",
        "",
        "CREATE INDEX donors_city_idx",
        "  ON public.donors (city);",
        "DO $$",
        "BEGIN",
        "  PERFORM 1;",
        "  UPDATE public.posted_gifts",
        "     SET memo = NULL;",
        "END",
        "$$;",
        "ALTER TABLE public.audit_logs ALTER COLUMN action SET NOT NULL, ADD COLUMN id2 uuid DEFAULT gen_random_uuid();",
        "COMMIT;",
      ].join("\n"),
    );

    expect(findings.map((f) => [f.line, f.kind, f.table])).toEqual([
      [5, "INDEX_NOT_CONCURRENT", "public.donors"],
      [10, "UPDATE_IN_MIGRATION", "public.posted_gifts"],
      [14, "SET_NOT_NULL_SCANS", "public.audit_logs"],
      [14, "ADD_COLUMN_VOLATILE_DEFAULT", "public.audit_logs"],
    ]);
  });
});

describe("a foreign key validated in place, judged on both tables", () => {
  const CVIP = "CONSTRAINT_VALIDATES_IN_PLACE";

  it("reports the child and the parent when both are listed", () => {
    expect(
      kinds(
        "ALTER TABLE public.donations ADD CONSTRAINT donations_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);",
      ),
    ).toEqual([
      [CVIP, "public.donations"],
      [CVIP, DONORS],
    ]);
  });

  it("reports a key from a listed table to itself once", () => {
    expect(
      kinds(
        "ALTER TABLE public.donors ADD CONSTRAINT donors_merged_into_fk FOREIGN KEY (merged_into) REFERENCES public.donors (id);",
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it.each([
    ["unqualified", "REFERENCES donors(id)"],
    ["quoted", 'REFERENCES "public"."donors" (id)'],
    ["with a match clause", "REFERENCES public.donors (id) MATCH FULL"],
    ["with no column list", "REFERENCES public.donors ON DELETE CASCADE"],
  ])("names the parent when it is written %s", (_case, references) => {
    expect(
      kinds(
        `ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) ${references};`,
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it("reports the parent of a key added in a DO block", () => {
    expect(
      kinds(
        "DO $$\nBEGIN\n  ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);\nEND\n$$;",
      ),
    ).toEqual([[CVIP, DONORS]]);
  });

  it.each([
    [
      "added NOT VALID",
      "ALTER TABLE public.funds ADD CONSTRAINT funds_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id) NOT VALID;",
    ],
    [
      "validated later, which does not block the parent's writes",
      "ALTER TABLE public.funds VALIDATE CONSTRAINT funds_donor_fk;",
    ],
    [
      "on a table the same file creates",
      "CREATE TABLE public.donor_notes (id uuid, donor_id uuid);\nALTER TABLE public.donor_notes ADD CONSTRAINT donor_notes_donor_fk FOREIGN KEY (donor_id) REFERENCES public.donors (id);",
    ],
    [
      "inline in a new column with no default, which PostgreSQL does not validate",
      "ALTER TABLE public.funds ADD COLUMN donor_id uuid REFERENCES public.donors (id);",
    ],
    [
      "inline in CREATE TABLE",
      "CREATE TABLE public.donor_notes (id uuid, donor_id uuid REFERENCES public.donors (id));",
    ],
  ])("passes a key to a listed table %s", (_case, sql) => {
    expect(kinds(sql)).toEqual([]);
  });
});

describe("statements that lock or rewrite a listed table outright", () => {
  it("reports each listed table a LOCK names, and only those", () => {
    expect(
      kinds(
        "LOCK TABLE public.funds, ONLY public.donors *, posted_gifts IN EXCLUSIVE MODE NOWAIT;",
      ),
    ).toEqual([
      ["LOCK_TABLE", DONORS],
      ["LOCK_TABLE", "public.posted_gifts"],
    ]);
  });

  it.each([
    "REINDEX TABLE CONCURRENTLY public.donors;",
    "REINDEX (CONCURRENTLY) TABLE public.donors;",
    "REINDEX (VERBOSE, CONCURRENTLY true) TABLE public.donors;",
    "REINDEX INDEX CONCURRENTLY public.donors_city_idx;",
    "REINDEX SYSTEM;",
    "REINDEX SCHEMA reporting;",
    "VACUUM public.donors;",
    "VACUUM ANALYZE public.donors;",
    "VACUUM (FULL false, ANALYZE) public.donors;",
    "ANALYZE public.donors;",
  ])("passes %s, which does not block writes", (sql) => {
    expect(kinds(sql)).toEqual([]);
  });

  it("judges REINDEX INDEX on the table the same file built the index on", () => {
    expect(
      kinds(
        "CREATE INDEX donors_city_idx ON public.donors (city);\nREINDEX INDEX donors_city_idx;",
      ),
    ).toEqual([
      ["INDEX_NOT_CONCURRENT", DONORS],
      ["REINDEX_NOT_CONCURRENT", DONORS],
    ]);
    expect(
      kinds(
        "CREATE INDEX funds_name_idx ON public.funds (name);\nREINDEX INDEX public.funds_name_idx;",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "REINDEX INDEX public.donors_city_idx;",
      "index public.donors_city_idx, whose table the file does not name",
    ],
    [
      "REINDEX INDEX funds_name_idx;",
      "index public.funds_name_idx, whose table the file does not name",
    ],
    ["REINDEX SCHEMA public;", "every listed table in schema public"],
    ["REINDEX DATABASE;", "every listed table in the database"],
    ["VACUUM FULL;", "every listed table in the database"],
    ["CLUSTER;", "every table clustered before"],
  ])("fails %s, whose tables the file does not name, closed", (sql, target) => {
    expect(findLockHazards(sql).map((f) => f.table)).toEqual([target]);
  });

  it("judges ALTER COLUMN ... TYPE, which the expand-only exception alone no longer lets through", () => {
    const sql =
      "ALTER TABLE public.donors ALTER COLUMN total_given TYPE numeric(14,2);\n";

    expect(kinds(sql)).toEqual([["COLUMN_TYPE_REWRITES_TABLE", DONORS]]);
    expect(
      kinds(sql.replace("TYPE", "SET DATA TYPE").replace("COLUMN ", "")),
    ).toEqual([["COLUMN_TYPE_REWRITES_TABLE", DONORS]]);
    expect(kinds(sql.replace("public.donors", "public.funds"))).toEqual([]);
    expect(
      kinds(
        `CREATE TABLE public.donors (id uuid, total_given bigint);\n${sql}`,
      ),
    ).toEqual([]);
  });
});

describe("the safe forms the rule names", () => {
  it("passes a concurrent index alone in its file", () => {
    expect(
      kinds(
        "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
      ),
    ).toEqual([]);
    expect(
      kinds(
        "-- Builds the city index without blocking writes.\nCREATE UNIQUE INDEX CONCURRENTLY donors_code_key ON public.donors (code);\n",
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "public.donors_city_idx",
      "CREATE INDEX CONCURRENTLY donors_city_idx ON public.donors (city);",
    ],
    [
      "donors_city_idx",
      "CREATE INDEX CONCURRENTLY donors_city_idx ON donors (city);",
    ],
    [
      '"donors_city_idx"',
      "CREATE INDEX CONCURRENTLY IF NOT EXISTS donors_city_idx ON public.donors (city);",
    ],
  ])(
    "passes a concurrent index preceded only by DROP INDEX CONCURRENTLY IF EXISTS %s",
    (dropped, create) => {
      expect(
        kinds(`DROP INDEX CONCURRENTLY IF EXISTS ${dropped};\n${create}`),
      ).toEqual([]);
    },
  );

  it("passes constraints added NOT VALID, their later validation, and a unique constraint over a built index", () => {
    expect(
      kinds(
        [
          "BEGIN;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_fund_fk FOREIGN KEY (fund_id) REFERENCES public.funds (id) NOT VALID;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_total_check CHECK (total_given >= 0) NOT VALID;",
          "ALTER TABLE public.donors VALIDATE CONSTRAINT donors_other_fk;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_code_key UNIQUE USING INDEX donors_code_key;",
          "ALTER TABLE public.donors ADD CONSTRAINT donors_pkey PRIMARY KEY USING INDEX donors_id_key;",
          "COMMIT;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it.each([
    "DEFAULT 0",
    "DEFAULT -1.5",
    "DEFAULT 'pending'",
    "DEFAULT E'pending'",
    "DEFAULT '{}'::jsonb",
    "DEFAULT ARRAY[]::text[]",
    "DEFAULT 'a'::character varying(10)",
    "DEFAULT CAST('0' AS integer)",
    "DEFAULT interval '1 day'",
    "DEFAULT (false)",
    "DEFAULT NULL",
    "DEFAULT true NOT NULL",
    "NOT NULL DEFAULT 'x'",
    "DEFAULT now()",
    "DEFAULT pg_catalog.now()",
    "DEFAULT CURRENT_TIMESTAMP",
    "DEFAULT CURRENT_DATE NOT NULL",
    "REFERENCES public.funds (id)",
    "REFERENCES public.funds (id) ON DELETE SET NULL",
    "",
  ])("passes a new column with %s", (clause) => {
    expect(
      kinds(`ALTER TABLE public.donors ADD COLUMN extra text ${clause};`),
    ).toEqual([]);
  });

  it("passes a call to a function no statement of the file defines, and other statements that only name the table", () => {
    expect(
      kinds(
        [
          "SELECT public.backfill_donors_in_batches(1000);",
          "CREATE TRIGGER donors_touch BEFORE UPDATE ON public.donors FOR EACH ROW EXECUTE FUNCTION public.touch();",
          "GRANT SELECT, UPDATE, DELETE ON public.donors TO service_role;",
          "ALTER TABLE public.donors ENABLE ROW LEVEL SECURITY;",
          "ALTER TABLE public.donors DROP CONSTRAINT IF EXISTS donors_old_check;",
          "ALTER TABLE public.donors ALTER COLUMN email DROP NOT NULL;",
          "ALTER TABLE public.donors ALTER COLUMN status SET DEFAULT gen_random_uuid()::text;",
          "COMMENT ON COLUMN public.donors.status IS 'UPDATE public.donors SET x = 1';",
          "CREATE POLICY donors_read ON public.donors FOR SELECT USING (true);",
          "DO $$ BEGIN PERFORM 1 FROM public.donors FOR UPDATE; END $$;",
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe("row changes beyond UPDATE, DELETE and MERGE", () => {
  const INSERT = "INSERT_IN_MIGRATION";

  it.each([
    "INSERT INTO public.donors (id, status) VALUES ('00000000-0000-0000-0000-000000000001', 'active');",
    "INSERT INTO public.donors (id) VALUES ('00000000-0000-0000-0000-000000000001'), ('00000000-0000-0000-0000-000000000002') ON CONFLICT (id) DO NOTHING;",
    "INSERT INTO public.donors DEFAULT VALUES;",
    "INSERT INTO public.donors AS d (id) OVERRIDING SYSTEM VALUE VALUES (1) ON CONFLICT DO NOTHING RETURNING d.id;",
    "DO $$ BEGIN INSERT INTO public.donors (id) VALUES (gen_random_uuid()); END $$;",
    "INSERT INTO public.funds (id) SELECT id FROM public.donors;",
  ])("passes %s", (sql) => {
    expect(kinds(sql)).toEqual([]);
  });

  it.each([
    "INSERT INTO public.donors SELECT * FROM public.funds;",
    "INSERT INTO donors AS d (id) OVERRIDING SYSTEM VALUE SELECT id FROM public.funds;",
    "INSERT INTO public.donors (id) (SELECT id FROM public.funds);",
    "INSERT INTO public.donors TABLE public.funds;",
    "INSERT INTO public.donors (id) WITH f AS (SELECT id FROM public.funds) SELECT id FROM f;",
    "INSERT INTO public.donors (id) SELECT gen_random_uuid() WHERE false ON CONFLICT (id) DO UPDATE SET status = 'x';",
    "INSERT INTO public.donors (id) VALUES (1) ON CONFLICT ON CONSTRAINT donors_pkey DO UPDATE SET status = 'x';",
  ])("fails %s", (sql) => {
    expect(kinds(sql)).toEqual([[INSERT, DONORS]]);
  });

  it("judges each INSERT of a statement on its own source and conflict clause", () => {
    expect(
      kinds(
        "WITH a AS (INSERT INTO public.donors (id) VALUES (1) RETURNING id) INSERT INTO public.posted_gifts (id) SELECT id FROM a ON CONFLICT DO NOTHING;",
      ),
    ).toEqual([[INSERT, "public.posted_gifts"]]);
  });
});

describe("commands after a pg_locks guard", () => {
  const guard = (alias: string, command: string) => `BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_locks AS ${alias}
                 WHERE ${alias}.relation = 'public.donors'::regclass
                   AND ${alias}.granted AND ${alias}.mode = 'RowExclusiveLock') THEN
    ${command}
  END IF;
END`;

  const index = "CREATE INDEX donors_email_lookup ON public.donors (email);";

  it.each(["lock", "l"])(
    "reports the index in a DO block with alias %s",
    (alias) => {
      expect(findLockHazards(`DO $$ ${guard(alias, index)} $$;`)).toMatchObject(
        [{ line: 5, kind: "INDEX_NOT_CONCURRENT", table: DONORS }],
      );
    },
  );

  it.each(["lock", "l"])(
    "reports the index at the call with alias %s",
    (alias) => {
      const sql = `CREATE FUNCTION public.add_index() RETURNS void LANGUAGE plpgsql AS $$ ${guard(alias, index)} $$;
SELECT public.add_index();`;

      expect(findLockHazards(sql)).toMatchObject([
        { line: 8, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
      ]);
    },
  );

  it.each([
    "CREATE TABLE donors AS SELECT * FROM public.donors;",
    "CREATE TABLE public.donors (email text);",
    "PERFORM 1; CREATE TABLE public.donors (email text);",
  ])(
    "keeps the later index check after a guarded DO creation: %s",
    (create) => {
      const sql = `CREATE SCHEMA IF NOT EXISTS archive;
SET search_path = archive, public;
DO $$ ${guard("lock", create)} $$;
${index}`;

      expect(findLockHazards(sql)).toMatchObject([
        { line: 10, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
      ]);
    },
  );

  it("cannot infer the schema of an unqualified table created in DO", () => {
    const sql = `SET search_path = archive, public;
DO $$ BEGIN CREATE TABLE donors AS SELECT * FROM public.donors; END $$;
${index}`;

    expect(kinds(sql)).toEqual([["INDEX_NOT_CONCURRENT", DONORS]]);
  });

  it("keeps an unconditional, qualified DO creation fresh", () => {
    expect(
      kinds(`DO $$ BEGIN CREATE TABLE public.donors (email text); END $$;
${index}`),
    ).toEqual([]);
  });

  it("reports a real LOCK after the alias exactly once", () => {
    const body = guard("lock", "LOCK public.donors IN SHARE MODE;");
    expect(findLockHazards(`DO $$ ${body} $$;`)).toMatchObject([
      { line: 5, kind: "LOCK_TABLE", table: DONORS },
    ]);
  });
});

describe("tables created by a helper", () => {
  const saveDonors = (
    statement: string,
    call = "SELECT archive.save_donors();",
  ) =>
    `CREATE SCHEMA IF NOT EXISTS archive;
CREATE FUNCTION archive.save_donors() RETURNS void LANGUAGE plpgsql SET search_path = archive AS $$
BEGIN
  ${statement}
END $$;
${call}`;

  const index = "CREATE INDEX donors_email_lookup ON public.donors (email);";

  it.each([
    "CREATE TABLE donors AS SELECT * FROM public.donors;",
    "CREATE TABLE archive.donors AS SELECT * FROM public.donors;",
    "IF false THEN CREATE TABLE public.donors (email text); END IF;",
  ])("still judges the caller's index after %s", (statement) => {
    expect(findLockHazards(`${saveDonors(statement)}\n${index}`)).toMatchObject(
      [{ line: 7, kind: "INDEX_NOT_CONCURRENT", table: DONORS }],
    );
  });

  it("does not confuse an unqualified archive copy with public.donors inside the helper", () => {
    const sql = saveDonors(
      `CREATE TABLE donors AS SELECT * FROM public.donors;\n  ${index}`,
    );

    expect(findLockHazards(sql)).toMatchObject([
      { line: 7, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
    ]);
  });

  it.each([
    "IF false THEN CREATE TABLE public.donors (email text); END IF;",
    "IF false THEN PERFORM 1; CREATE TABLE public.donors (email text); END IF;",
    "IF true THEN NULL; ELSE CREATE TABLE public.donors (email text); END IF;",
    "WHILE false LOOP CREATE TABLE public.donors (email text); END LOOP;",
    "IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_tables AS lock WHERE lock.schemaname = 'public' AND lock.tablename = 'donors') THEN CREATE TABLE public.donors (email text); END IF;",
  ])(
    "judges the helper's own index after a conditional creation: %s",
    (create) => {
      const sql = saveDonors(`${create}\n  ${index}`);
      expect(findLockHazards(sql)).toMatchObject([
        { line: 7, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
      ]);
    },
  );

  it("keeps an explicitly created table fresh inside the helper", () => {
    expect(
      kinds(saveDonors(`CREATE TABLE public.donors (email text);\n  ${index}`)),
    ).toEqual([]);
  });

  it("isolates a skipped creation even when the caller is another helper", () => {
    const sql = saveDonors(
      "IF false THEN CREATE TABLE public.donors (email text); END IF;",
      `CREATE PROCEDURE public.run_all() LANGUAGE plpgsql AS $$
BEGIN
  PERFORM archive.save_donors();
  ${index}
END $$;
CALL public.run_all();`,
    );

    expect(findLockHazards(sql)).toMatchObject([
      { line: 11, kind: "INDEX_NOT_CONCURRENT", table: DONORS },
    ]);
  });

  it("preserves a fresh table from the caller across a helper call", () => {
    const sql = saveDonors(
      "CREATE TABLE donors AS SELECT * FROM public.donors;",
    );

    expect(
      kinds(`CREATE TABLE donors (email text);\n${sql}\n${index}`),
    ).toEqual([]);
  });
});

describe("a function the same file defines and calls at top level", () => {
  const BACKFILL =
    "CREATE OR REPLACE FUNCTION public.backfill_donor_status() RETURNS void LANGUAGE plpgsql AS $f$\nBEGIN\n  UPDATE public.donors SET status = 'active' WHERE status IS NULL;\nEND\n$f$;\n";

  it("reports the change at the line of the call and names the function", () => {
    const findings = findLockHazards(
      `${BACKFILL}GRANT EXECUTE ON FUNCTION public.backfill_donor_status() TO service_role;\n\nSELECT * FROM public.backfill_donor_status();\n`,
    );

    expect(findings.map((f) => [f.line, f.kind, f.table])).toEqual([
      [8, "UPDATE_IN_MIGRATION", DONORS],
    ]);
    expect(findings[0]).toHaveProperty(
      "detail",
      expect.stringContaining("public.backfill_donor_status"),
    );
  });

  it.each([
    ["only defined", ""],
    [
      "granted, commented on and named by a trigger",
      "GRANT EXECUTE ON FUNCTION public.backfill_donor_status() TO service_role;\nCOMMENT ON FUNCTION public.backfill_donor_status() IS 'x';\nCREATE TRIGGER donors_status AFTER INSERT ON public.funds FOR EACH ROW EXECUTE FUNCTION public.backfill_donor_status();\nALTER FUNCTION public.backfill_donor_status() OWNER TO postgres;",
    ],
    [
      "dropped in a DO block",
      "DO $$ BEGIN DROP FUNCTION public.backfill_donor_status(); END $$;",
    ],
  ])("passes a function %s and never called", (_case, rest) => {
    expect(kinds(BACKFILL + rest)).toEqual([]);
  });

  it.each([
    ["unqualified, defined qualified", "SELECT backfill_donor_status();"],
    [
      "in a common table expression",
      "WITH r AS (SELECT public.backfill_donor_status()) SELECT 1 FROM r;",
    ],
    [
      "in an assignment in a DO block",
      "DO $$ DECLARE r void; BEGIN r := public.backfill_donor_status(); END $$;",
    ],
  ])("fails a call written %s", (_case, call) => {
    expect(kinds(BACKFILL + call)).toEqual([["UPDATE_IN_MIGRATION", DONORS]]);
  });

  it("judges a SQL-standard body and a body that builds an index, as if they ran at top level", () => {
    expect(
      kinds(
        "CREATE FUNCTION public.touch_donors() RETURNS void LANGUAGE sql\nBEGIN ATOMIC\n  UPDATE public.donors SET status = 'x';\nEND;\nSELECT public.touch_donors();",
      ),
    ).toEqual([["UPDATE_IN_MIGRATION", DONORS]]);
    expect(
      kinds(
        "CREATE FUNCTION pg_temp.add_index() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN CREATE INDEX donors_city_idx ON public.donors (city); END $f$;\nSELECT pg_temp.add_index();",
      ),
    ).toEqual([["INDEX_NOT_CONCURRENT", DONORS]]);
  });

  it("follows a call from one of the file's functions to another, once", () => {
    expect(
      kinds(
        `${BACKFILL}CREATE FUNCTION public.run_all() RETURNS void LANGUAGE plpgsql AS $r$ BEGIN PERFORM public.backfill_donor_status(); PERFORM public.run_all(); END $r$;\nSELECT public.run_all();`,
      ),
    ).toEqual([["UPDATE_IN_MIGRATION", DONORS]]);
  });

  it("judges the body the file last defined before the call", () => {
    const harmless =
      "CREATE OR REPLACE FUNCTION public.backfill_donor_status() RETURNS void LANGUAGE sql AS $f$ SELECT 1 $f$;\n";

    expect(
      kinds(`${harmless}SELECT public.backfill_donor_status();\n${BACKFILL}`),
    ).toEqual([]);
    expect(
      kinds(`${harmless}${BACKFILL}SELECT public.backfill_donor_status();`),
    ).toEqual([["UPDATE_IN_MIGRATION", DONORS]]);
  });
});

describe("a DO block that runs dynamic SQL", () => {
  const DYNAMIC = "DYNAMIC_SQL_NAMES_LARGE_TABLE";

  it("reports each listed table its text names, however the statement is built", () => {
    expect(
      kinds(
        "DO $$\nBEGIN\n  EXECUTE format('UPDATE %I.%I SET status = %L', 'public', 'donors', 'x');\n  EXECUTE 'DELETE FROM \"posted_gifts\" WHERE false';\nEND\n$$;",
      ),
    ).toEqual([
      [DYNAMIC, DONORS],
      [DYNAMIC, "public.posted_gifts"],
    ]);
  });

  it.each([
    [
      "names no listed table",
      "DO $$ BEGIN EXECUTE 'ANALYZE public.funds'; EXECUTE format('SELECT %I FROM public.donor_notes', 'id'); END $$;",
    ],
    [
      "names a listed table but runs no dynamic SQL",
      "DO $$ BEGIN PERFORM 1 FROM public.donors; END $$;",
    ],
    [
      "only creates a trigger that executes a function",
      "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'donors_touch') THEN CREATE TRIGGER donors_touch BEFORE UPDATE ON public.donors FOR EACH ROW EXECUTE FUNCTION public.touch(); END IF; END $$;",
    ],
    [
      "only grants EXECUTE",
      "DO $$ BEGIN GRANT EXECUTE ON FUNCTION public.donors_count() TO service_role; END $$;",
    ],
    [
      "names a listed table the same file creates",
      "CREATE TABLE public.donors (id uuid);\nDO $$ BEGIN EXECUTE 'UPDATE public.donors SET id = id'; END $$;",
    ],
  ])("passes a DO block that %s", (_case, sql) => {
    expect(kinds(sql)).toEqual([]);
  });
});

describe("a temporary table of the same name", () => {
  it.each([
    "CREATE TEMP TABLE donors AS SELECT id FROM public.funds;",
    "CREATE TEMPORARY TABLE donors (id uuid) ON COMMIT DROP;",
    "CREATE LOCAL TEMP TABLE IF NOT EXISTS donors (id uuid);",
    "CREATE GLOBAL TEMPORARY TABLE donors (id uuid);",
  ])("does not hide public.donors after %s", (temp) => {
    expect(
      kinds(`${temp}\nUPDATE public.donors SET status = 'x' WHERE true;`),
    ).toEqual([["UPDATE_IN_MIGRATION", DONORS]]);
  });

  it("passes work on the temporary table itself, and an unlogged table still counts as created", () => {
    expect(
      kinds(
        "CREATE TEMP TABLE donors (id uuid);\nCREATE INDEX ON pg_temp.donors (id);\nUPDATE pg_temp.donors SET id = id;",
      ),
    ).toEqual([]);
    expect(
      kinds(
        "CREATE UNLOGGED TABLE public.donors (id uuid, city text);\nCREATE INDEX donors_city_idx ON public.donors (city);",
      ),
    ).toEqual([]);
  });
});
