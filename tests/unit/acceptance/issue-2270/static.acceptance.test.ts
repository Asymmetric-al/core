/**
 * #2270 acceptance, no database (runs in the normal unit run). Final spec r1
 * criteria 6, 7, 9 and 12 plus the §7 append-only pins, approved with all
 * defaults on 2026-10-24. Owned by Acceptance. Implementers must not edit
 * this file to satisfy their PR.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  DOC,
  GRANTS,
  MIGRATION,
  SPEC_STATEMENTS,
  read,
  statements,
} from "./harness";
import { expectRealstackStep } from "../shared/realstack-step";

const MIG = "supabase/migrations";

const forward = () =>
  readdirSync(MIG)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .sort();

const sql = () => read(MIGRATION);

describe("#2270 C9: the new migration is exactly spec §1.4", () => {
  it(`${MIGRATION} exists`, () =>
    expect(existsSync(MIGRATION), "spec §6 file name").toBe(true));

  it("contains exactly the §1.4 statements, in order (comments/whitespace ignored)", () =>
    expect(statements(sql())).toEqual(statements(SPEC_STATEMENTS)));

  it("has no DROP, CREATE, SECURITY change or ALTER DEFAULT PRIVILEGES", () => {
    const body = statements(sql()).join(";\n");
    expect(body).not.toBe("");
    expect(body).not.toMatch(/\b(DROP|CREATE|SECURITY)\b/i);
    expect(body).not.toMatch(/ALTER\s+DEFAULT\s+PRIVILEGES/i);
  });
});

describe("#2270 C6/C7: authz grant-list guard across every forward migration", () => {
  it("C6: the authz SECURITY DEFINER functions are exactly the three §1.2 helpers (D-18, AL-2678: and caller_missionary_ids, which the identity-key migration adds with the same owner, search path and grants as AL-2675's three; D-18, AL-2910 under ADR-0241:23-24: and caller_is_verified_operator, the Eve read policies' operator predicate, owned by postgres with an empty search path and executable by authenticated alone; D-18, AL-2681: and receipt_target_log_current, receipt_target_withhold and reissued_receipt_owed, the receipt mail gates' target checks, owned by postgres with an empty search path and executable by service_role and tenant_guard alone; AL-2671: and caller_member_care_tenant_ids, the editor-image folder's Member Care tenants, with the same owner, search path and marks as caller_tenant_ids and executable by authenticated alone; AL-2671: and caller_donor_ids, the caller's own donor records in the request's organization, with the same owner and search path and executable by authenticated alone; AL-3534: and caller_partner_assignments, the ministry assignments whose partners-only updates the caller may read, with the same owner and search path and executable by authenticated alone. D-18, AL-2899 adds staff_pending_support_mail to return only the pending mail IDs visible to staff in the current organization. It is owned by postgres with an empty search path and executable by authenticated alone, including AL-1141 caller_support_assignment_ids; AL-2683: and request_support_grant, the operator support grant a request names, with the same owner, search path and grants as request_assignment)", () => {
    const definers = new Set<string>();

    for (const f of forward()) {
      // Dollar-quoted bodies are blanked so each CREATE FUNCTION is one statement.
      const src = read(`${MIG}/${f}`).replaceAll(
        /\$(\w*)\$[\s\S]*?\$\1\$/g,
        "$$$$",
      );

      for (const s of statements(src)) {
        const m =
          /^CREATE (?:OR REPLACE )?FUNCTION "?authz"?\."?(\w+)"?\s*\(/i.exec(s);

        if (m && /\bSECURITY DEFINER\b/i.test(s)) {
          definers.add(z.string().parse(m[1]));
        }
      }
    }

    // Amended by AL-2675 (WP2b, second release; record D-18): the policy
    // migration adds three reviewed authz definers, each owned by postgres
    // with an empty search path and executable by authenticated and
    // service_role only: request_assignment (the one row a request acts
    // under), assignment_holds (a capability of that row) and
    // caller_tenant_ids (the caller's live tenants, for Storage). The list is
    // as exact as before.
    expect([...definers].sort()).toEqual(
      [
        ...Object.keys(GRANTS)
          .filter((k) => k.startsWith("authz."))
          .map((k) => k.slice(6, k.indexOf("("))),
        "assignment_holds",
        "caller_donor_ids",
        "caller_is_verified_operator",
        "caller_member_care_tenant_ids",
        "caller_missionary_ids",
        "caller_partner_assignments",
        "caller_support_assignment_ids",
        "caller_tenant_ids",
        "crm_note_author_names",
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
        "request_assignment",
        "request_support_grant",
        "staff_pending_support_mail",
      ].sort(),
    );
  });

  it("C7: no migration grants authz functions or current_user_memberships to PUBLIC/anon, or authz USAGE to anon", () => {
    const bad: string[] = [];

    for (const f of forward()) {
      for (const s of statements(read(`${MIG}/${f}`))) {
        const fn =
          /^GRANT\b.*\bON\s+FUNCTION\s+(authz\.|(public\.)?current_user_memberships\b)/i.test(
            s,
          );

        const usage = /^GRANT\b.*\bUSAGE\b.*\bON\s+SCHEMA\s+authz\b/i.test(s);
        const to = /\bTO\s+(.*)$/i.exec(s)?.[1] ?? "";

        if (
          (fn && /\b(PUBLIC|anon)\b/i.test(to)) ||
          (usage && /\banon\b/i.test(to))
        ) {
          bad.push(`${f}: ${s}`);
        }
      }
    }

    expect(bad).toEqual([]);
  });
});

describe("#2270 C12 and §7 pins", () => {
  it(`C12: ${DOC} has the §1.2 table for every standing function and a "Production deploy" section (D-18, AL-2675: WP2c rest B dropped authz.is_super_admin(), so its row left the table and the document records its drop and authz.staff_read() in its place)`, () => {
    const doc = read(DOC);
    expect(existsSync(DOC), DOC).toBe(true);
    expect(doc).toMatch(/^#+\s*Production deploy\b/im);
    const rows = doc.split("\n").filter((l) => l.trim().startsWith("|"));

    const rowsFor = (fn: string) => {
      const name = fn.slice(0, fn.indexOf("("));

      return rows.filter((l) =>
        new RegExp(`\`(public\\.)?${name.replace(".", "\\.")}\\(`).test(l),
      );
    };

    const retired = "authz.is_super_admin()";
    expect(rowsFor(retired), `${retired} left the §1.2 table`).toHaveLength(0);
    expect(doc).toMatch(/authz\.is_super_admin\(\)[^\n]*\n[^\n]*dropped/);
    expect(doc).toContain("authz.staff_read()");

    const standing = Object.entries(GRANTS).filter(([fn]) => fn !== retired);

    for (const [fn, want] of standing) {
      const row = rowsFor(fn);
      expect(row, `one §1.2 table row for ${fn}`).toHaveLength(1);

      const cells = z
        .string()
        .parse(row[0])
        .split("|")
        .map((c) => c.trim());

      expect(
        cells.some((c) => /^DEFINER$/i.test(c)),
        fn,
      ).toBe(true);

      const roles = z
        .string()
        .parse(cells.findLast((cell) => cell !== ""))
        .match(/\b(postgres|authenticated|service_role|anon|PUBLIC)\b/g);

      expect([...new Set(roles)].sort(), `${fn} grantees`).toEqual(want);
    }
  });

  it.each([
    [
      "20260226113000_authz_memberships_foundation.sql",
      "f301ded06fa98fd93d82d8b2260db08e01b764cece8583edfe2692ee39f1d305",
    ],
    [
      "20260507234343_crm_command_logs.sql",
      "98f96eb57233e85e65a03543347f8e6fd91e52fc8245c0f8d84991cd9b8e42b0",
    ],
    [
      "20260508000413_crm_identity_mapping.sql",
      "5cd0f7f29238df7d8d07d90923094701b329d5ab378ae062ddaac3f4e9519c91",
    ],
    [
      "20260802041500_current_user_memberships_rpc.sql",
      "f17ac524c738494050ea33e1a7a6608aa081e294266d71d73e7fb31efec38451",
    ],
  ])("§7: %s is unchanged (migrations are append-only)", (f, h) =>
    expect(
      createHash("sha256")
        .update(read(`${MIG}/${f}`))
        .digest("hex"),
    ).toBe(h),
  );
});

describe("#2270 CI step (Samson's ruling: own explicit-path step)", () => {
  it("'Verify authz EXECUTE grants (real stack)' is a blocking migrate step that runs #2270's real-stack file", () => {
    expect.hasAssertions();
    expectRealstackStep(
      "Verify authz EXECUTE grants (real stack)",
      [
        "tests/unit/acceptance/issue-2270/authz-execute-grants.realstack.acceptance.test.ts",
      ],
      { TENANT_GUARD_IT_ADMIN_DATABASE_URL: `\${{ env.DATABASE_URL }}` },
    );
  });
});
