/**
 * #2270: EXECUTE on the authz SECURITY DEFINER helpers and on
 * public.current_user_memberships must be an explicit grant list, never
 * PUBLIC or anon (hosted Supabase widens `REVOKE ... FROM PUBLIC` alone).
 * Contract: docs/security/function-execute-grants.md.
 */
import { readdirSync, readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

const migrationsDir = new URL("../../../supabase/migrations/", import.meta.url);
const LOCKDOWN = "20261024163000_authz_definer_execute_lockdown.sql";

/**
 * Every authz SECURITY DEFINER helper, with its argument list and exact
 * EXECUTE grantees besides the owner (postgres). Adding a DEFINER helper to
 * authz means adding it here and to the doc's table, with an explicit REVOKE
 * FROM PUBLIC, anon and an explicit GRANT in its migration.
 */
const AUTHZ_DEFINER_GRANTS = {
  is_super_admin: { args: "", to: ["authenticated", "service_role"] },
  has_membership: {
    args: "UUID, authz.membership_role[]",
    to: ["authenticated", "service_role"],
  },
  has_staff_membership: {
    args: "UUID, authz.staff_role[]",
    to: ["authenticated", "service_role"],
  },
};

/**
 * AL-2675 (WP2b, second release; record D-18): the request-tenant migration
 * adds three authz SECURITY DEFINER helpers, each owned by postgres, revoked
 * from PUBLIC, anon, authenticated and service_role by name, and granted to
 * authenticated and service_role only. The #2270 lockdown above is unchanged.
 */
const REQUEST_TENANT_MIGRATION = /^\d{14}_request_tenant_policies\.sql$/;

const REQUEST_TENANT_DEFINERS = {
  request_assignment: "",
  assignment_holds: "TEXT",
  caller_tenant_ids: "",
};

const IDENTITY_KEYS_MIGRATION =
  /^\d{14}_parties_account_links_and_own_rows\.sql$/;

const IDENTITY_KEYS_DEFINERS = {
  caller_missionary_ids: "",
};

const EVE_OPERATOR_MIGRATION = /^\d{14}_al2910_eve_operator_only\.sql$/;
const EVE_OPERATOR_DEFINER = "authz.caller_is_verified_operator()";
const EDITOR_IMAGES_MIGRATION = /^\d{14}_al2671_editor_images_care_only\.sql$/;
const MEMBER_CARE_TENANTS_DEFINER = "authz.caller_member_care_tenant_ids()";

const OWN_RECORD_READERS_MIGRATION =
  /^\d{14}_al2671_donor_and_missionary_gated_readers\.sql$/;

const CALLER_DONORS_DEFINER = "authz.caller_donor_ids()";

const PERSON_RECORD_NOTES_MIGRATION =
  /^\d{14}_al2671_person_record_notes\.sql$/;

const NOTE_AUTHORS_DEFINER = "authz.crm_note_author_names()";

const PEOPLE_RECEIPTS_MIGRATION =
  /^\d{14}_al1141_people_receipts_in_the_command_log\.sql$/;

const CALLER_SUPPORT_ASSIGNMENTS_DEFINER =
  "authz.caller_support_assignment_ids()";

const ENGAGEMENT_MIGRATION = /^\d{14}_al2671_engagement_privacy\.sql$/;

const POLICIES = [
  ["select", "crm_command_logs"],
  ["insert", "crm_command_logs"],
  ["select", "crm_record_links"],
  ["insert", "crm_record_links"],
  ["update", "crm_record_links"],
  ["select", "crm_merge_candidates"],
  ["insert", "crm_merge_candidates"],
  ["update", "crm_merge_candidates"],
];

const HELPERS = Object.entries(AUTHZ_DEFINER_GRANTS).map(
  ([name, { args, to }]) => ({ fn: `authz.${name}(${args})`, to }),
);

const EXPECTED_LOCKDOWN = [
  "BEGIN",
  "REVOKE ALL ON FUNCTION public.current_user_memberships(UUID) FROM PUBLIC, anon, service_role",
  "GRANT EXECUTE ON FUNCTION public.current_user_memberships(UUID) TO authenticated",
  ...HELPERS.map(({ fn }) => `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon`),
  ...HELPERS.map(
    ({ fn, to }) => `GRANT EXECUTE ON FUNCTION ${fn} TO ${to.join(", ")}`,
  ),
  ...POLICIES.map(
    ([cmd, table]) =>
      `ALTER POLICY "authz staff tenant ${cmd} ${table}" ON public.${table} TO authenticated`,
  ),
  "SELECT pg_notify('pgrst', 'reload schema')",
  "COMMIT",
];

function forwardMigrations() {
  return readdirSync(migrationsDir)
    .filter((filename) => /^\d{14}_.*\.sql$/.test(filename))
    .sort()
    .map((filename) => ({
      filename,
      sql: readFileSync(new URL(filename, migrationsDir), "utf-8"),
    }));
}

/** Comment-free, whitespace-normalized statements; dollar-quoted bodies blanked. */
function statements(sql: string) {
  return sql
    .replaceAll(/\/\*[\s\S]*?\*\//g, " ")
    .replaceAll(/--[^\n]*/g, " ")
    .replaceAll(/\$(\w*)\$[\s\S]*?\$\1\$/g, "$$$$")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);
}

describe("authz SECURITY DEFINER EXECUTE grants (#2270)", () => {
  it("lists every authz SECURITY DEFINER helper defined by any forward migration (D-18, AL-2678: the identity-key migration adds caller_missionary_ids; D-18, AL-2681: the receipt mail gates migration adds receipt_target_log_current, receipt_target_withhold and reissued_receipt_owed, the label reissue check for a receipt owed after money went back; AL-2671: the editor-image migration adds caller_member_care_tenant_ids and the gated readers migration caller_donor_ids; AL-3534: the partner updates migration adds caller_partner_assignments, including AL-1141 caller_support_assignment_ids)", () => {
    const definers = new Set<string>();

    for (const { sql } of forwardMigrations()) {
      for (const statement of statements(sql)) {
        const name =
          /^(?:CREATE (?:OR REPLACE )?|ALTER )FUNCTION "?authz"?\."?(\w+)"?/i.exec(
            statement,
          )?.[1];

        if (name && /\bSECURITY DEFINER\b/i.test(statement)) {
          definers.add(name);
        }
      }
    }

    expect([...definers].sort()).toEqual(
      [
        ...Object.keys(AUTHZ_DEFINER_GRANTS),
        ...Object.keys(REQUEST_TENANT_DEFINERS),
        ...Object.keys(IDENTITY_KEYS_DEFINERS),
        "caller_donor_ids",
        "caller_is_verified_operator",
        "caller_member_care_tenant_ids",
        "caller_partner_assignments",
        "crm_note_author_names",
        "caller_support_assignment_ids",
        "crm_search_ids",
        "approved_profile_photo_uses",
        "media_asset_candidates",
        "post_comment_author_names",
        "receipt_target_log_current",
        "receipt_target_withhold",
        "receipt_version_obsolete",
        "reconciled_receipt_parent_accepted",
        "reissued_receipt_owed",
        "reissued_receipt_still_due",
        "request_support_grant",
        "staff_pending_support_mail",
      ].sort(),
    );
  });

  it("limits authz.request_support_grant() to authenticated and service_role only in AL-2683's support-context migration", () => {
    const migration = forwardMigrations().find(
      ({ filename }) =>
        filename === "20270357366949_al2683_support_context.sql",
    );

    assert.isDefined(migration);
    const sql = statements(migration.sql);
    expect(sql).toContain(
      "ALTER FUNCTION authz.request_support_grant() OWNER TO postgres",
    );
    expect(sql).toContain(
      "REVOKE ALL ON FUNCTION authz.request_support_grant(), authz.support_grant_selected(), authz.support_read(), public.current_support_access() FROM PUBLIC, anon, authenticated, service_role, tenant_guard",
    );
    expect(sql).toContain(
      "GRANT EXECUTE ON FUNCTION authz.request_support_grant(), authz.support_grant_selected(), authz.support_read() TO authenticated, service_role",
    );
  });

  it.each([
    [
      "receipt_version_obsolete",
      "uuid,uuid,text",
      "20270121010000_wp8b_3_p6_receipt_reissue.sql",
    ],
    [
      "reconciled_receipt_parent_accepted",
      "uuid,uuid",
      "20270121010000_wp8b_3_p6_receipt_reissue.sql",
    ],
    [
      "reissued_receipt_still_due",
      "uuid,uuid",
      "20270121010000_wp8b_3_p6_receipt_reissue.sql",
    ],
    [
      "receipt_target_log_current",
      "uuid, uuid",
      "20270217010000_al2681_receipt_mail_gates.sql",
    ],
    [
      "receipt_target_withhold",
      "uuid, uuid",
      "20270217010000_al2681_receipt_mail_gates.sql",
    ],
    [
      "reissued_receipt_owed",
      "uuid, uuid",
      "20270217010000_al2681_receipt_mail_gates.sql",
    ],
  ])(
    "limits authz.%s to service_role and tenant_guard only, revoked from PUBLIC, anon, and authenticated",
    (name, args, file) => {
      const migration = forwardMigrations().find(
        ({ filename }) => filename === file,
      );

      assert.isDefined(migration);
      const sql = statements(migration.sql);
      const fn = `authz.${name}(${args})`;

      const revokes = sql.filter(
        (statement) =>
          /^REVOKE ALL ON FUNCTION\b/i.test(statement) &&
          statement.includes(fn),
      );

      expect(revokes).toHaveLength(1);
      assert.isDefined(revokes[0]);

      const revokedRoles = (/\bFROM\s+(.*)$/i.exec(revokes[0])?.[1] ?? "")
        .split(",")
        .map((role) => role.trim().toLowerCase());

      expect(revokedRoles).toEqual(
        expect.arrayContaining(["public", "anon", "authenticated"]),
      );

      const grants = sql.filter((statement) =>
        statement.startsWith(`GRANT EXECUTE ON FUNCTION ${fn} `),
      );

      expect(grants).toHaveLength(1);
      assert.isDefined(grants[0]);

      const grantedRoles = (/\bTO\s+(.*)$/i.exec(grants[0])?.[1] ?? "")
        .split(",")
        .map((role) => role.trim().toLowerCase())
        .sort();

      expect(grantedRoles).toEqual(["service_role", "tenant_guard"]);
    },
  );

  it.each(["media_asset_candidates", "post_comment_author_names"])(
    "limits authz.%s to the signed-in user role in WP7 2a's migration (AL-2671 later takes post_comment_author_names back from it)",
    (name) => {
      const migration = forwardMigrations().find(
        ({ filename }) => filename === "20261129070000_wp7_2a_images.sql",
      );

      assert.isDefined(migration);
      const sql = statements(migration.sql);
      const fn = `authz.${name}(UUID)`;
      expect(sql).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres`);
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated, service_role`,
      );
      expect(
        sql.filter((statement) =>
          statement.startsWith(`GRANT EXECUTE ON FUNCTION ${fn} `),
        ),
      ).toEqual([`GRANT EXECUTE ON FUNCTION ${fn} TO authenticated`]);
    },
  );

  it("grants the missionary own-row definer to authenticated and service_role only, revoked by name first (AL-2678)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      IDENTITY_KEYS_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);

    for (const [name, args] of Object.entries(IDENTITY_KEYS_DEFINERS)) {
      const fn = `authz.${name}(${args})`;
      expect(all).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres`);
      expect(all).toContain(
        `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated, service_role`,
      );
      expect(all).toContain(
        `GRANT EXECUTE ON FUNCTION ${fn} TO authenticated, service_role`,
      );
      expect(
        all.filter((s) => s.startsWith("GRANT") && s.includes(`${fn} `)),
      ).toHaveLength(1);
    }
  });

  it("grants the Eve operator predicate to the signed-in user role only, revoked from every role by name first (AL-2910)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      EVE_OPERATOR_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${EVE_OPERATOR_DEFINER} FROM PUBLIC, anon, authenticated, service_role`,
    );
    expect(
      all.filter(
        (s) => /^GRANT\b/i.test(s) && s.includes(EVE_OPERATOR_DEFINER),
      ),
    ).toEqual([
      `GRANT EXECUTE ON FUNCTION ${EVE_OPERATOR_DEFINER} TO authenticated`,
    ]);
  });

  it("grants the Member Care tenants of the editor-image folder to the signed-in user role only, owned by postgres and revoked from every role by name first (AL-2671)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      EDITOR_IMAGES_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    expect(all).toContain(
      `ALTER FUNCTION ${MEMBER_CARE_TENANTS_DEFINER} OWNER TO postgres`,
    );
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${MEMBER_CARE_TENANTS_DEFINER} FROM PUBLIC, anon, authenticated, service_role`,
    );
    expect(
      all.filter(
        (s) => /^GRANT\b/i.test(s) && s.includes(MEMBER_CARE_TENANTS_DEFINER),
      ),
    ).toEqual([
      `GRANT EXECUTE ON FUNCTION ${MEMBER_CARE_TENANTS_DEFINER} TO authenticated`,
    ]);
  });

  it("grants the caller's own donor ids to the signed-in user role only, owned by postgres and revoked from every role by name first (AL-2671)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      OWN_RECORD_READERS_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    expect(all).toContain(
      `ALTER FUNCTION ${CALLER_DONORS_DEFINER} OWNER TO postgres`,
    );
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${CALLER_DONORS_DEFINER} FROM PUBLIC, anon, authenticated, service_role, tenant_guard`,
    );
    expect(
      all.filter(
        (s) => /^GRANT\b/i.test(s) && s.includes(CALLER_DONORS_DEFINER),
      ),
    ).toEqual([
      `GRANT EXECUTE ON FUNCTION ${CALLER_DONORS_DEFINER} TO authenticated`,
    ]);
  });

  it("grants the names of CRM note authors to the signed-in user role only, owned by postgres and revoked from every role by name first (AL-2671)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      PERSON_RECORD_NOTES_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    expect(all).toContain(
      `ALTER FUNCTION ${NOTE_AUTHORS_DEFINER} OWNER TO postgres`,
    );
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${NOTE_AUTHORS_DEFINER} FROM PUBLIC, anon, authenticated, service_role, tenant_guard`,
    );
    expect(
      all.filter(
        (s) => /^GRANT\b/i.test(s) && s.includes(NOTE_AUTHORS_DEFINER),
      ),
    ).toEqual([
      `GRANT EXECUTE ON FUNCTION ${NOTE_AUTHORS_DEFINER} TO authenticated`,
    ]);
  });

  it("allows only signed-in callers to ask for pending Support mail ids (AL-2899)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      filename.endsWith("_al2899_support_handover.sql"),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    const fn = "authz.staff_pending_support_mail()";
    expect(all).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres`);
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated, service_role, tenant_guard`,
    );
    expect(all.filter((s) => /^GRANT\b/i.test(s) && s.includes(fn))).toEqual([
      `GRANT EXECUTE ON FUNCTION ${fn} TO authenticated`,
    ]);
  });

  it("grants CRM search candidate lookup to the signed-in user role only, revoked from every role by name first (AL-619)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      filename.endsWith("_al619_search.sql"),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    const fn = "authz.crm_search_ids(uuid,text,integer,uuid[])";

    const revokes = all.filter(
      (s) => /^REVOKE ALL ON FUNCTION\b/i.test(s) && s.includes(fn),
    );

    expect(revokes).toHaveLength(1);
    assert.isDefined(revokes[0]);

    const revokedRoles = (/\bFROM\s+(.*)$/i.exec(revokes[0])?.[1] ?? "")
      .split(",")
      .map((role) => role.trim().toLowerCase());

    expect(revokedRoles).toEqual(
      expect.arrayContaining([
        "public",
        "anon",
        "authenticated",
        "service_role",
        "tenant_guard",
      ]),
    );

    const grants = all.filter((s) => /^GRANT\b/i.test(s) && s.includes(fn));

    expect(grants).toHaveLength(1);
    assert.isDefined(grants[0]);

    const grantedRoles = (/\bTO\s+(.*)$/i.exec(grants[0])?.[1] ?? "")
      .split(",")
      .map((role) => role.trim().toLowerCase());

    expect(grantedRoles).toEqual(["authenticated"]);
  });

  it("grants the support assignments a caller may see to the signed-in user role only, owned by postgres and revoked from every role by name first (AL-1141)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      PEOPLE_RECEIPTS_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);
    expect(all).toContain(
      `ALTER FUNCTION ${CALLER_SUPPORT_ASSIGNMENTS_DEFINER} OWNER TO postgres`,
    );
    expect(all).toContain(
      `REVOKE ALL ON FUNCTION ${CALLER_SUPPORT_ASSIGNMENTS_DEFINER} FROM PUBLIC, anon, authenticated, service_role, tenant_guard`,
    );
    expect(
      all.filter(
        (s) =>
          /^GRANT\b/i.test(s) && s.includes(CALLER_SUPPORT_ASSIGNMENTS_DEFINER),
      ),
    ).toEqual([
      `GRANT EXECUTE ON FUNCTION ${CALLER_SUPPORT_ASSIGNMENTS_DEFINER} TO authenticated`,
    ]);
  });

  it("takes EXECUTE on authz.post_comment_author_names back from every role and grants it to none, as only the postgres-owned member comment read calls it (AL-2671)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      ENGAGEMENT_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const fn = "authz.post_comment_author_names(uuid)";

    const touching = statements(migration.sql).filter(
      (s) => /^(?:GRANT|REVOKE)\b/i.test(s) && s.includes(fn),
    );

    expect(touching).toEqual([
      `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated, service_role`,
    ]);
  });

  it("grants the request-tenant definers to authenticated and service_role only, revoked by name first (AL-2675)", () => {
    const migration = forwardMigrations().find(({ filename }) =>
      REQUEST_TENANT_MIGRATION.test(filename),
    );

    assert.isDefined(migration);
    const all = statements(migration.sql);

    for (const [name, args] of Object.entries(REQUEST_TENANT_DEFINERS)) {
      const fn = `authz.${name}(${args})`;
      expect(all).toContain(`ALTER FUNCTION ${fn} OWNER TO postgres`);
      expect(all).toContain(
        `REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC, anon, authenticated, service_role`,
      );
      expect(all).toContain(
        `GRANT EXECUTE ON FUNCTION ${fn} TO authenticated, service_role`,
      );
      expect(
        all.filter((s) => s.startsWith("GRANT") && s.includes(`${fn} `)),
      ).toHaveLength(1);
    }
  });

  it("never grants authz functions or current_user_memberships to PUBLIC or anon", () => {
    const offending: string[] = [];

    for (const { filename, sql } of forwardMigrations()) {
      for (const statement of statements(sql)) {
        if (!/^(?:ALTER DEFAULT PRIVILEGES\b.*\b)?GRANT\b/i.test(statement)) {
          continue;
        }

        const grantees = /\bTO\s+(.*)$/i.exec(statement)?.[1] ?? "";

        const onFunction =
          /\bON\s+(?:FUNCTION\s+(?:authz\.|(?:public\.)?current_user_memberships\b)|(?:ALL\s+)?FUNCTIONS\b.*\bauthz\b)/i.test(
            statement,
          ) || /\bIN SCHEMA\b.*\bauthz\b.*\bON FUNCTIONS\b/i.test(statement);

        const authzUsage = /\bUSAGE\b.*\bON\s+SCHEMA\b.*\bauthz\b/i.test(
          statement,
        );

        if (
          (onFunction && /\b(PUBLIC|anon)\b/i.test(grantees)) ||
          (authzUsage && /\banon\b/i.test(grantees))
        ) {
          offending.push(`${filename}: ${statement}`);
        }
      }
    }

    expect(offending).toEqual([]);
  });

  it("locks down EXECUTE with exactly the approved statements", () => {
    const lockdown = forwardMigrations().find(
      ({ filename }) => filename === LOCKDOWN,
    );

    assert.isDefined(lockdown, LOCKDOWN);
    expect(statements(lockdown.sql)).toEqual(EXPECTED_LOCKDOWN);
    expect(lockdown.sql).toMatch(/^BEGIN;$[\s\S]*^COMMIT;$/m);

    for (const statement of statements(lockdown.sql)) {
      expect(statement).not.toMatch(
        /\b(DROP|CREATE|SECURITY)\b|ALTER DEFAULT PRIVILEGES/i,
      );
    }
  });
});

/**
 * #2402: the CRM table-preference writes. Each public wrapper is EXECUTE for
 * `authenticated` only (besides the owner); the original bodies, moved to
 * `private`, and the private actor helper are owner-only. Every role is
 * revoked by name, never PUBLIC alone.
 */
const CRM_SESSION_IDENTITY =
  "20261025125700_crm_table_preference_session_identity.sql";

/** Wrapper (session identity) and private body (original) argument lists. */
const CRM_FUNCTIONS = {
  create_crm_table_named_view: {
    wrapper: "UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT, JSONB",
    body: "UUID, UUID, TEXT, TEXT, BOOLEAN, INTEGER, TEXT, JSONB",
  },
  update_crm_table_named_view: {
    wrapper:
      "UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, INTEGER, TEXT, BOOLEAN, JSONB, BOOLEAN",
    body: "UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, BOOLEAN, BOOLEAN, INTEGER, TEXT, BOOLEAN, JSONB, BOOLEAN",
  },
  delete_crm_table_named_view: {
    wrapper: "UUID, TEXT, TEXT, TEXT",
    body: "UUID, UUID, TEXT, TEXT, TEXT",
  },
  save_crm_user_table_preference: {
    wrapper: "UUID, TEXT, TEXT, BOOLEAN, INTEGER, JSONB",
    body: "UUID, UUID, TEXT, TEXT, BOOLEAN, INTEGER, JSONB",
  },
  save_crm_tenant_table_default: {
    wrapper: "UUID, TEXT, TEXT, BOOLEAN, INTEGER, JSONB",
    body: "UUID, TEXT, TEXT, BOOLEAN, INTEGER, JSONB, UUID, BOOLEAN",
  },
};

const CRM = Object.entries(CRM_FUNCTIONS);

const EXPECTED_CRM_GRANTS = [
  "REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated",
  ...CRM.map(
    ([name, { body }]) =>
      `REVOKE ALL ON FUNCTION private.${name}(${body}) FROM PUBLIC, anon, authenticated, service_role`,
  ),
  "REVOKE ALL ON FUNCTION private.crm_table_preference_actor(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role",
  ...CRM.map(
    ([name, { wrapper }]) =>
      `REVOKE ALL ON FUNCTION public.${name}(${wrapper}) FROM PUBLIC, anon, service_role`,
  ),
  ...CRM.map(
    ([name, { wrapper }]) =>
      `GRANT EXECUTE ON FUNCTION public.${name}(${wrapper}) TO authenticated`,
  ),
];

describe("CRM table-preference EXECUTE grants (#2402)", () => {
  it("never grants the CRM table-preference functions to PUBLIC or anon", () => {
    const names = new Set([
      ...Object.keys(CRM_FUNCTIONS),
      "crm_table_preference_actor",
    ]);

    const offending: string[] = [];

    for (const { filename, sql } of forwardMigrations()) {
      for (const statement of statements(sql)) {
        if (!/^GRANT\b/i.test(statement)) {
          continue;
        }

        const target = /\bON\s+FUNCTION\s+(?:\w+\.)?(\w+)\s*\(/i.exec(
          statement,
        )?.[1];

        const grantees = /\bTO\s+(.*)$/i.exec(statement)?.[1] ?? "";

        if (
          target &&
          names.has(target) &&
          /\b(PUBLIC|anon)\b/i.test(grantees)
        ) {
          offending.push(`${filename}: ${statement}`);
        }
      }
    }

    expect(offending).toEqual([]);
  });

  it("revokes by name and grants exactly the approved list", () => {
    const migration = forwardMigrations().find(
      ({ filename }) => filename === CRM_SESSION_IDENTITY,
    );

    assert.isDefined(migration, CRM_SESSION_IDENTITY);
    expect(
      statements(migration.sql).filter((statement) =>
        /^(?:GRANT|REVOKE)\b/i.test(statement),
      ),
    ).toEqual(EXPECTED_CRM_GRANTS);
  });

  it("keeps every wrapper and the actor helper owned by postgres", () => {
    const migration = forwardMigrations().find(
      ({ filename }) => filename === CRM_SESSION_IDENTITY,
    );

    assert.isDefined(migration);

    const owners = statements(migration.sql).filter((statement) =>
      /^ALTER FUNCTION\b.*\bOWNER TO\b/i.test(statement),
    );

    expect(owners).toEqual([
      "ALTER FUNCTION private.crm_table_preference_actor(UUID, TEXT) OWNER TO postgres",
      ...CRM.map(
        ([name, { wrapper }]) =>
          `ALTER FUNCTION public.${name}(${wrapper}) OWNER TO postgres`,
      ),
    ]);
  });
});
