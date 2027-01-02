/**
 * #2255 static acceptance (spec r2 §4, the (S) parts of criteria 6, 8, 9, 15,
 * 16, plus §1 migration discipline and In 5). Reads files only. Owned by
 * Acceptance; implementers must not edit.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CI_STEP,
  CI_STEP_FILE,
  CLAIMS,
  DOC,
  INVITES,
  MIGRATION,
  POLICIES,
  ROLLBACK,
  TABLES,
  code,
  sqlFile,
} from "./harness";
import { expectRealstackStep } from "../shared/realstack-step";

const DIR = path.dirname(MIGRATION);
const OWN = path.basename(MIGRATION);

const statements = (sql: string) =>
  code(sql)
    .replaceAll(/'(?:[^']|'')*'/g, "''")
    .split(";")
    .map((s) => s.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

const TARGET = String.raw`(?:public\.)?"?(${TABLES.join("|")})"?`;
const guardedTable = String.raw`(?:(?:public|"public")\s*\.\s*)?"?(${TABLES.join("|")})"?(?=\s|\(|;)`;

function claimTableChanges(sql: string) {
  const ddl = new RegExp(
    String.raw`\b(CREATE|DROP|ALTER)\s+TABLE\s+((?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:ONLY\s+)?)${guardedTable}\s*([^;]*);`,
    "gi",
  );

  return Array.from(sql.matchAll(ddl), (match) => {
    const [, verb, modifiers, table, clause] = z
      .tuple([z.string(), z.string(), z.string(), z.string(), z.string()])
      .parse(match);

    return [
      verb.toUpperCase(),
      modifiers.trim(),
      table.toLowerCase(),
      clause.replaceAll(/\s+/g, " ").trim(),
    ];
  });
}

/** Statement 2's form after statements() blanks its literal (rulings (a)/(b)). */
const LT_STMT = /^SET LOCAL lock_timeout (?:=|TO) ''$/i;

/** Rulings (a)/(b): statement 2 is the file's only SET, `SET LOCAL lock_timeout = '<n>ms'|'<n>s'` (raw text, literal kept), 1s to 10s. */
function expectLockTimeout(sql: string) {
  const st = statements(sql);
  expect(
    st.filter((s) => /^SET\b/i.test(s)),
    "exactly one SET",
  ).toHaveLength(1);
  expect(st[1], "statement 2").toMatch(LT_STMT);

  const m =
    /^\s*BEGIN\s*;\s*SET\s+LOCAL\s+lock_timeout(?:\s*=\s*|\s+TO\s+)'(\d+)(ms|s)'\s*;/i.exec(
      code(sql),
    );

  expect(m, "BEGIN; SET LOCAL lock_timeout = '<n>ms'|'<n>s';").not.toBeNull();

  if (!m) {
    throw new Error("Missing lock_timeout");
  }

  expect(m[2], "unit is lower case, as Postgres requires").toMatch(/^(ms|s)$/);
  const ms = Number(m[1]) * (m[2] === "s" ? 1000 : 1);
  expect(ms, "lock_timeout ms").toBeGreaterThanOrEqual(1000);
  expect(ms, "lock_timeout ms").toBeLessThanOrEqual(10_000);
}

describe("#2255 forward migration text", () => {
  it(`${MIGRATION} exists, is BEGIN; ... COMMIT; and its version is unique and after #2254`, () => {
    const st = statements(sqlFile(MIGRATION));
    expect(st[0]).toBe("BEGIN");
    expect(st.at(-1)).toBe("COMMIT");
    expect(st.filter((s) => /^(BEGIN|COMMIT)$/i.test(s))).toHaveLength(2);
    const version = OWN.slice(0, 14);
    expect(OWN).toMatch(/^\d{14}_account_claim_and_invitation_tables\.sql$/);
    expect(readdirSync(DIR).filter((f) => f.startsWith(`${version}_`))).toEqual(
      [OWN],
    );
    expect(
      OWN > "20261024141000_begin_donation_saga_donor_conflict_reuse.sql",
    ).toBe(true);
  });

  it("rulings (a)/(b): statement 2 is the file's only SET: SET LOCAL lock_timeout = '<n>ms'|'<n>s', 1s to 10s", () => {
    expect.hasAssertions();
    expectLockTimeout(sqlFile(MIGRATION));
  });

  it("6/§1: TEXT + CHECK only: no CREATE TYPE or DOMAIN; brand-new tables need no NOT VALID", () => {
    const sql = code(sqlFile(MIGRATION));
    expect(sql).not.toMatch(/\bCREATE\s+(TYPE|DOMAIN)\b/i);
    expect(sql).not.toMatch(/\bNOT\s+VALID\b/i);
    expect(sql).not.toMatch(/\bCONCURRENTLY\b/i);
  });

  it("8: no lower( applied to an email", () => {
    expect(code(sqlFile(MIGRATION))).not.toMatch(
      /\blower\s*\(\s*[\w."]*email/i,
    );
  });

  it("§1 idempotence: CREATE TABLE/INDEX IF NOT EXISTS; each CREATE POLICY preceded by its DROP POLICY IF EXISTS", () => {
    const st = statements(sqlFile(MIGRATION));

    for (const s of st.filter((x) =>
      /^CREATE (UNIQUE )?(TABLE|INDEX)\b/i.test(x),
    )) {
      expect(s).toMatch(/^CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS /i);
    }

    for (const [t, n] of POLICIES) {
      const c = st.findIndex((s) =>
        new RegExp(`^CREATE POLICY "?${n}"? ON ${TARGET}`, "i").test(s),
      );

      const d = st.findIndex((s) =>
        new RegExp(
          `^DROP POLICY IF EXISTS "?${n}"? ON (?:public\\.)?"?${t}"?$`,
          "i",
        ).test(s),
      );

      expect(c, `CREATE POLICY ${n}`).toBeGreaterThan(-1);
      expect(d, `DROP POLICY IF EXISTS ${n} ON ${t} before it`).toBeGreaterThan(
        -1,
      );
      expect(d).toBeLessThan(c);
    }
  });

  it("4/§1: each table REVOKEs ALL from PUBLIC, anon, authenticated before any GRANT; never grants anon or PUBLIC", () => {
    const st = statements(sqlFile(MIGRATION));

    for (const t of TABLES) {
      const on = new RegExp(
        `\\bON (TABLE )?([\\w."]+, )*(public\\.)?"?${t}"?\\b`,
        "i",
      );

      const rev = st.findIndex(
        (s) =>
          /^REVOKE ALL( PRIVILEGES)? ON /i.test(s) &&
          on.test(s) &&
          /FROM PUBLIC, anon, authenticated$/i.test(s),
      );

      const grants = st
        .map((s, i) => [s, i] as const)
        .filter(([s]) => /^GRANT /i.test(s) && on.test(s));

      expect(
        rev,
        `${t}: REVOKE ALL ... FROM PUBLIC, anon, authenticated`,
      ).toBeGreaterThan(-1);
      expect(grants.length, `${t}: GRANTs`).toBeGreaterThan(0);

      for (const [s, i] of grants) {
        expect(i, s).toBeGreaterThan(rev);
        expect(s).not.toMatch(/\bTO\b.*\b(anon|PUBLIC)\b/i);
      }
    }
  });

  it("§3: touches only its two tables: no other table, function, default privilege or owner change; the only SET is statement 2's lock_timeout", () => {
    const sql = code(sqlFile(MIGRATION));
    expect(sql).not.toMatch(
      /\bALTER\s+DEFAULT\s+PRIVILEGES\b|\bOWNER\s+TO\b|\bCREATE\s+(OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE|TRIGGER|VIEW|SCHEMA|ROLE)\b/i,
    );

    for (const [i, s] of statements(sql).entries()) {
      const m =
        /^(?:ALTER TABLE(?: IF EXISTS)?(?: ONLY)?|CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \S+ ON|CREATE TABLE IF NOT EXISTS|(?:DROP|CREATE) POLICY(?: IF EXISTS)? \S+ ON|COMMENT ON (?:TABLE|COLUMN)) ([\w."]+)/i.exec(
          s,
        );

      if (!m && i === 1 && LT_STMT.test(s)) {
        continue;
      }

      const subject = m
        ? z
            .string()
            .parse(m[1])
            .replaceAll('"', "")
            .replace(/^public\./, "")
            .split(".")[0]
        : s;

      const allowed = m
        ? new RegExp(`^(${TABLES.join("|")})$`)
        : /^(BEGIN|COMMIT|REVOKE|GRANT)\b/i;

      expect(subject, m ? s : "unexpected statement kind").toMatch(allowed);
    }
  });

  it("9: COMMENT ON COLUMN legacy_account_invitations.link_token_sha256 states the never-raw rule", () => {
    const c = new RegExp(
      `COMMENT ON COLUMN (public\\.)?"?${INVITES}"?\\."?link_token_sha256"?\\s+IS\\s+'((?:[^']|'')*)'`,
      "i",
    ).exec(code(sqlFile(MIGRATION)))?.[2];

    expect(c).toBeDefined();
    expect(c).toMatch(/never/i);
    expect(c).toMatch(/raw/i);
  });

  it("recognizes quoted claim tables and retains every DDL operation and modifier", () => {
    expect(
      claimTableChanges(
        'CREATE TABLE "public"."account_claim_requests"(id uuid); DROP TABLE IF EXISTS public."legacy_account_invitations"; ALTER TABLE ONLY "public".account_claim_requests DROP COLUMN id;',
      ),
    ).toEqual([
      ["CREATE", "", "account_claim_requests", "(id uuid)"],
      ["DROP", "IF EXISTS", "legacy_account_invitations", ""],
      ["ALTER", "ONLY", "account_claim_requests", "DROP COLUMN id"],
    ]);
  });

  it("no other forward migration creates or alters these tables (redefinition scan, all forward files) (D-18, AL-2678: the account claim migration of WP5, which builds the claim, adds the token's proof columns and the claim commands to account_claim_requests and ends its requester read; it creates and drops neither table and leaves legacy_account_invitations alone; D-18, AL-2675: WP2c rest B's migration moves the same two staff reads to the staff-read helper, by ALTER POLICY, and touches nothing else of these tables; D-18, AL-2678 WP5 rest 2: the party-lock migration replaces the claim redemption, which reads and updates claim rows, and creates, drops or alters neither table; D-18, AL-2678 WP5 rest 2b: the claim-and-key-order migration replaces the claim redemption again, READ COMMITTED only, and creates, drops or alters neither table either; D-18, AL-2678 WP5 claim A: the claim's proof migration adds one column to account_claim_requests, the donor's address revision at the token step, grants the guard UPDATE of it, and replaces the three claim commands, which read and update claim rows; it creates and drops neither table, only its own private provenance table, and leaves legacy_account_invitations alone; AL-2671: the field policy migration only inserts rows into field_policies, where the tables are names in the data; AL-2671 FR-114: the imported donor's claim migration closes pending claims in one command, and creates, drops or alters neither table; AL-2671 FR-114: the registration link's claim migration reads claim rows in one command, and creates, drops or alters neither table; AL-2671: the donor login migration replaces the claim's start and redemption, which read and update claim rows, and creates, drops or alters neither table)", () => {
    const re = new RegExp(`\\b(${TABLES.join("|")})\\b`, "i");
    const CLAIM_MIGRATION = /^\d{14}_account_claim_commands\.sql$/;
    const PARTY_LOCK_MIGRATION = /^\d{14}_wp5_rest2_party_lock\.sql$/;

    const CLAIM_ORDER_MIGRATION =
      /^\d{14}_wp5_rest2b_claim_and_key_order\.sql$/;

    const LINK_MIGRATION = /^\d{14}_wp5_claim_b_link\.sql$/;
    const SIGNUP_MIGRATION = /^\d{14}_wp5_claim_d_end_signup_membership\.sql$/;
    const IMPORT_MIGRATION = /^\d{14}_al2671_imported_donor_claim\.sql$/;

    const REGISTRATION_CLAIM_MIGRATION =
      /^\d{14}_al2671_registration_link_claims_record\.sql$/;

    const DONOR_LOGIN_MIGRATION = /^\d{14}_al2671_donor_logins\.sql$/;

    const functionChanges = [
      PARTY_LOCK_MIGRATION,
      CLAIM_ORDER_MIGRATION,
      LINK_MIGRATION,
      SIGNUP_MIGRATION,
      IMPORT_MIGRATION,
      REGISTRATION_CLAIM_MIGRATION,
      DONOR_LOGIN_MIGRATION,
      /^\d{14}_al2671_donor_account_move\.sql$/,
      /^\d{14}_al2683_tenant_offboarding_export\.sql$/,
      /^\d{14}_al2683_erase_person\.sql$/,
    ];

    for (const replacing of functionChanges) {
      expect(
        claimTableChanges(
          code(
            readFileSync(
              path.join(
                DIR,
                z
                  .string()
                  .parse(readdirSync(DIR).find((f) => replacing.test(f))),
              ),
              "utf-8",
            ),
          ),
        ),
      ).toEqual([]);
    }

    const PROOF_MIGRATION = /^\d{14}_wp5_claim_a_proof\.sql$/;
    const CLAIM_LINK_MIGRATION = /^\d{14}_wp5_claim_b_link\.sql$/;

    const claimLinkFiles = readdirSync(DIR).filter((f) =>
      CLAIM_LINK_MIGRATION.test(f),
    );

    expect(claimLinkFiles).toHaveLength(1);

    const claimLink = code(
      sqlFile(path.join(DIR, z.string().parse(claimLinkFiles[0]))),
    );

    const tableDdl = claimLink
      .replaceAll(/\s+/g, " ")
      .match(
        /\b(?:CREATE|DROP|ALTER) (?:(?:GLOBAL|LOCAL|TEMP(?:ORARY)?|UNLOGGED|FOREIGN) )*TABLE\b[^;]*/gi,
      );

    expect(tableDdl).toEqual([
      "ALTER TABLE public.email_send_logs DROP CONSTRAINT email_send_logs_purpose_check, DROP CONSTRAINT email_send_logs_gateway_record_check",
      expect.stringMatching(
        /^ALTER TABLE public\.email_send_logs ADD CONSTRAINT email_send_logs_purpose_check CHECK \(.+\), ADD CONSTRAINT email_send_logs_gateway_record_check CHECK \(.+\)$/,
      ),
    ]);
    expect(claimLink).not.toMatch(/\blegacy_account_invitations\b/i);

    const proof = code(
      readFileSync(
        path.join(
          DIR,
          z
            .string()
            .parse(readdirSync(DIR).find((f) => PROOF_MIGRATION.test(f))),
        ),
        "utf-8",
      ),
    );

    expect(proof).not.toMatch(/\blegacy_account_invitations\b/i);
    expect(claimTableChanges(proof)).toEqual([
      [
        "ALTER",
        "",
        "account_claim_requests",
        "ADD COLUMN donor_email_revision_at_issue BIGINT",
      ],
    ]);

    const claimMigration = readdirSync(DIR).find((f) =>
      CLAIM_MIGRATION.test(f),
    );

    const claim = code(
      readFileSync(path.join(DIR, z.string().parse(claimMigration)), "utf-8"),
    );

    expect(claim).not.toMatch(/\b(CREATE|DROP)\s+TABLE\b/i);
    expect(claim).not.toMatch(/\blegacy_account_invitations\b/i);
    // Amended by AL-2675 (WP2b, second release; record D-18): the policy
    // migration rewrites the two staff policies in place, by ALTER POLICY,
    // and touches nothing else of these tables. Any other statement there,
    // and any other migration, still fails.
    const POLICY_MIGRATION = /^\d{14}_request_tenant_policies\.sql$/;
    const HELPER_MIGRATION = /^\d{14}_wp2c_rest_no_super_admin\.sql$/;

    const FIELD_POLICY_MIGRATION =
      /^\d{14}_al2671_field_policy_program_tables_and_columns\.sql$/;

    const hits = readdirSync(DIR)
      .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f !== OWN)
      .filter(
        (f) =>
          !POLICY_MIGRATION.test(f) &&
          !CLAIM_MIGRATION.test(f) &&
          !functionChanges.some((pattern) => pattern.test(f)) &&
          !PROOF_MIGRATION.test(f) &&
          !FIELD_POLICY_MIGRATION.test(f),
      )
      .filter((f) => !HELPER_MIGRATION.test(f))
      .filter((f) => re.test(code(readFileSync(path.join(DIR, f), "utf-8"))));

    expect(hits).toEqual([]);

    const fieldPolicyFiles = readdirSync(DIR).filter((f) =>
      FIELD_POLICY_MIGRATION.test(f),
    );

    expect(fieldPolicyFiles).toHaveLength(1);
    expect(
      statements(
        sqlFile(path.join(DIR, z.string().parse(fieldPolicyFiles[0]))),
      ).map((s) => s.split("(")[0]?.trim()),
    ).toEqual([
      "BEGIN",
      "SET LOCAL lock_timeout = ''",
      "INSERT INTO public.field_policies",
      "COMMIT",
    ]);

    for (const migration of [POLICY_MIGRATION, HELPER_MIGRATION]) {
      const file = readdirSync(DIR).find((f) => migration.test(f));

      const naming = code(
        readFileSync(path.join(DIR, z.string().parse(file)), "utf-8"),
      )
        .split("\n")
        .filter((line) => re.test(line));

      expect(naming, file).toEqual([
        'ALTER POLICY "account_claim_requests_staff_select" ON public.account_claim_requests',
        'ALTER POLICY "legacy_account_invitations_staff_select" ON public.legacy_account_invitations',
      ]);
    }
  });
});

describe("#2255 rollback", () => {
  it(`In 5: ${ROLLBACK} drops both tables and nothing else; the forward runner skips it`, () => {
    const st = statements(sqlFile(ROLLBACK)).filter(
      (s) => !/^(BEGIN|COMMIT)$/i.test(s),
    );

    const dropped = st.map((s) => {
      const m = /^DROP TABLE (?:IF EXISTS )?([\w.", ]+?)(?: RESTRICT)?$/i.exec(
        s,
      );

      expect(m, `only DROP TABLE statements (no CASCADE): ${s}`).not.toBeNull();

      return z
        .string()
        .parse(m?.[1])
        .split(",")
        .map((x) =>
          x
            .trim()
            .replaceAll('"', "")
            .replace(/^public\./, ""),
        );
    });

    expect(dropped.flat().sort()).toEqual([...TABLES].sort());
    expect(/^\d{14}_/.test(path.basename(ROLLBACK))).toBe(false);
  });
});

describe("#2255 consumers and docs", () => {
  it("15: no code in apps/, packages/, scripts/, tooling/ names either table (D-18: AL-2671 ruling-pin-tax Q2)", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "apps", "packages", "scripts", "tooling"],
      { encoding: "utf-8" },
    )
      .split("\0")
      .filter(Boolean);

    const re = new RegExp(`${CLAIMS}|${INVITES}`);
    expect(
      files.filter(
        (f) =>
          f !== "packages/database/types/supabase.generated.ts" &&
          re.test(readFileSync(f, "utf-8")),
      ),
    ).toEqual([]);
  });

  it(`16: ${DOC} covers both tables, columns, access matrix, Q15, Q16, writers and rollback order`, () => {
    const doc = sqlFile(DOC);

    for (const t of TABLES) {
      expect(doc).toContain(t);
    }

    for (const c of [
      "donor_id",
      "email_normalized",
      "requested_by",
      "resolved_by",
      "invited_by",
      "link_token_sha256",
      "link_token_expires_at",
      "expires_at",
      "status",
    ]) {
      expect(doc, `column ${c}`).toContain(c);
    }

    for (const r of [
      /\banon\b/,
      /\bauthenticated\b/,
      /\bservice_role\b/,
      /has_staff_membership/,
    ]) {
      expect(doc, `access matrix ${r}`).toMatch(r);
    }

    expect(doc, "Q15").toMatch(/auth\.uid\(\)/);
    expect(doc, "Q16 hash").toMatch(/SHA-256/i);
    expect(doc, "Q16 never raw").toMatch(/never[^.]*raw|raw[^.]*never/i);
    expect(doc, "S3 hashed_token").toMatch(/hashed_token/);
    expect(doc, "writers").toMatch(/#509/);
    expect(doc, "writers").toMatch(/#510/);
    expect(doc, "rollback file").toContain(path.basename(ROLLBACK));
    expect(doc, "rollback before #2254").toMatch(/#2254/);

    for (const s of ["42501", "23514"]) {
      expect(doc, `contract ${s}`).toContain(s);
    }
  });
});

describe("#2255 CI step (Samson's ruling: own migrate step)", () => {
  it("ci-integration.yml migrate has one blocking 'Verify claim tables (real stack)' step that runs #2255's real-stack file", () => {
    expect.hasAssertions();
    expectRealstackStep(CI_STEP.name, [CI_STEP_FILE], CI_STEP.env);
  });
});
