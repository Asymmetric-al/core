/**
 * #2251: shape of docs/security/rls-deny-by-default-exceptions.json, the
 * reviewed list of public tenant tables that stay deny-by-default (ENABLE +
 * FORCE RLS, zero policies). No database: the catalog side is checked by
 * tests/unit/acceptance/issue-2251/rls-posture.realstack.acceptance.test.ts.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, assert, expect, it } from "vitest";
import { z } from "zod";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const LIST = "docs/security/rls-deny-by-default-exceptions.json";
const MIGRATIONS = path.join(root, "supabase/migrations");

const raw = readFileSync(path.join(root, LIST), "utf-8");
const parsed: unknown = JSON.parse(raw);

const doc = z
  .strictObject({
    version: z.number(),
    ruling: z.string(),
    entries: z.array(
      z.strictObject({
        table: z.string(),
        outcome: z.string(),
        reason: z.string(),
        code_paths: z.array(z.string()),
        reviewed_by: z.string(),
      }),
    ),
  })
  .parse(parsed);

const migrationSql = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .map((f) => readFileSync(path.join(MIGRATIONS, f), "utf-8"))
  .join("\n");

const read = (file: string) => readFileSync(path.join(root, file), "utf-8");

/** `path/to/file.ts:123` -> [file, line]; null when it is not a file reference. */
const fileRef = (p: string): [string, number] | null => {
  const m = /^([\w./-]+\.\w+):(\d+)$/.exec(p);

  if (!m) {
    return null;
  }

  const [, file, line] = m;
  assert.isDefined(file);

  return [file, Number(line)];
};

const ROUTINE = /^(\w+)\.(\w+) \(SECURITY (DEFINER|INVOKER), owner postgres\)$/;

const BACKFILL_CALLS = new Map([
  ["private.crm_donor_giving", "private.record_crm_donor_giving("],
  ["private.crm_donor_giving_pending", "private.record_crm_donor_giving("],
  ["private.donor_giving", "private.rebuild_donor_giving("],
  ["private.giving_month", "private.rebuild_giving_month("],
  ["private.giving_month_coverage", "private.record_giving_month_coverage("],
]);

const WP3A_ENTITY_TABLES = new Set(["giving_target_entity_locks"]);
const WP7_4B_TABLES = new Set(["locations"]);
const WP8B_3_P3B_2_TABLES = new Set(["email_events", "email_suppressions"]);
const WP8B_3_P4_TABLES = new Set(["gift_receipt_files"]);
const AL_2350_TABLES = new Set(["email_suppression_groups"]);
const AL_620_TABLES = new Set(["donor_merge_redirects"]);

const LEGACY_CORRECTION_NOTIFICATION_TABLES = new Set([
  "contribution_approval_notification_preferences",
  "contribution_approval_notification_settings",
  "contribution_approval_notifications",
  "contribution_notification_events",
  "contribution_notification_settings",
]);

const AL_2683_IDENTITY_TABLES = new Set([
  "private.erased_parties",
  "private.identity_obligations",
  "private.person_erasures",
]);

const AL_2266_TABLES = new Set([
  "platform.tenant_provisioning",
  "private.crm_donor_giving",
  "private.crm_donor_giving_pending",
  "private.crm_duplicate_filings",
  "private.domain_onboarding_enabled_tenants",
  "private.donor_email_provenance",
  "private.donor_giving",
  "private.eve_launch_runtime_attestations",
  "private.giving_month",
  "private.giving_month_coverage",
  "private.intake_rate_attempts",
  "private.login_address_changes",
  "private.receipt_reissues",
  "private.receipt_resend_authorizations",
  "private.site_release_withdrawals",
  "private.staff_session_proofs",
  "private.staged_gift_auto_post_failures",
  "private.workflow_mail_outcomes",
]);

const AL_570_TABLES = new Set(["private.party_kind_donor_exclusions"]);
const AL_1355_BOOK_TABLES = new Set(["private.site_page_addresses"]);

const AL_1390_TABLES = new Set([
  "private.cms_media_release_answers",
  "private.cms_media_site_uses",
]);

const AL_1355_REPAIR_TABLES = new Set(["private.site_address_receipts"]);

const AL_1140_TABLES = new Set([
  "private.field_account_coverage",
  "private.field_account_entries",
  "private.field_account_occurrences",
]);

const DONOR_MOVE_INVOKERS = new Set([
  "private.donor_account_names: private.lock_donor_move (SECURITY INVOKER, owner postgres)",
  "private.donor_logins: private.finish_donor_reservations (SECURITY INVOKER, owner postgres)",
  "private.donor_logins: private.move_donor_account (SECURITY INVOKER, owner postgres)",
  "private.donor_logins: private.move_donor_account_back (SECURITY INVOKER, owner postgres)",
]);

const AL_1148_TABLES = new Set([
  "private.field_account_assessment_determinations",
  "private.field_account_close_items",
  "private.field_account_close_lines",
  "private.field_account_closes",
  "private.field_account_ingestion",
  "private.field_account_integrity_cases",
  "private.field_account_integrity_checkpoints",
  "private.field_account_integrity_events",
]);

const AL_1144_TABLES = new Set(["private.field_account_provider_dates"]);

const AL_1221_TABLES = new Set([
  "private.field_account_opening_corrections",
  "private.field_account_opening_successors",
  "private.field_account_starts",
]);

function reviewer(table: string) {
  if (AL_1221_TABLES.has(table)) {
    return /^AL-1221 Field Accounts access review, 2027-01-02$/;
  }

  if (
    table === "private.donor_account_names" ||
    table === "private.donor_logins"
  ) {
    return /^Coordinator's AL-2671 donor account review, 2026-12-29$/;
  }

  if (AL_1140_TABLES.has(table)) {
    return /^AL-1140 Field Accounts access review, 2026-12-30$/;
  }

  if (AL_1148_TABLES.has(table)) {
    return /^AL-1148 Field Accounts access review, 2027-01-01$/;
  }

  if (AL_1144_TABLES.has(table)) {
    return /^AL-1144 Field Accounts access review, 2026-12-31$/;
  }

  if (AL_570_TABLES.has(table)) {
    return /^AL-570 party-kind fill review, 2026-12-29$/;
  }

  if (AL_1355_BOOK_TABLES.has(table)) {
    return /^AL-1355 address book review, 2026-12-30$/;
  }

  if (AL_1390_TABLES.has(table)) {
    return /^AL-1390 picture permission review, 2026-12-30$/;
  }

  if (AL_2683_IDENTITY_TABLES.has(table)) {
    return /^AL-2683 identity lifecycle, 2027-01-01$/;
  }

  if (AL_1355_REPAIR_TABLES.has(table)) {
    return /^AL-1355 address repair review, 2026-12-30$/;
  }

  if (AL_2266_TABLES.has(table)) {
    return /^AL-2266 database security review, 2026-12-28$/;
  }

  if (WP3A_ENTITY_TABLES.has(table)) {
    return /^Coordinator's WP3a-1 council, 2026-11-21$/;
  }

  if (WP7_4B_TABLES.has(table)) {
    return /^Coordinator's WP7 part 4b ruling, 2026-12-03$/;
  }

  if (WP8B_3_P3B_2_TABLES.has(table)) {
    return /^Coordinator's WP8b part 3b-2 ruling, 2026-12-05$/;
  }

  if (WP8B_3_P4_TABLES.has(table)) {
    return /^Coordinator's WP8b part 3 P4 ruling, 2026-12-06$/;
  }

  if (AL_2350_TABLES.has(table)) {
    return /^Coordinator's AL-2350 list opt-out ruling, 2026-12-23$/;
  }

  if (AL_620_TABLES.has(table)) {
    return /^Coordinator's AL-620 create-person review, 2026-12-26$/;
  }

  if (LEGACY_CORRECTION_NOTIFICATION_TABLES.has(table)) {
    return /^Coordinator's legacy correction notification retirement ruling, 2026-12-14$/;
  }

  return /^Samson \(factory lead\), \d{4}-\d{2}-\d{2}$/;
}

describe(LIST, () => {
  it("has version 1 and the Q5 + clash 2 ruling (D-18: AL-2671 ruling-pin-tax Q2)", () => {
    expect(JSON.stringify(doc)).toBe(JSON.stringify(parsed));
    expect(Object.keys(doc)).toEqual(["version", "ruling", "entries"]);
    expect(doc.version).toBe(1);
    expect(doc.ruling).toBe("Samson Q5 + clash 2, Oct 24, 2026");
  });

  it("keeps one entry per line, sorted by table and unique", () => {
    const lines = raw.split("\n").filter((l) => l.includes('"table"'));
    expect(lines).toHaveLength(doc.entries.length);
    lines.forEach((l, i) =>
      expect(JSON.parse(l.trim().replace(/,$/, ""))).toEqual(doc.entries[i]),
    );
    const tables = doc.entries.map((e) => e.table);
    expect(tables).toEqual([...tables].sort());
    expect(new Set(tables).size).toBe(tables.length);
  });

  it("gives every entry exactly the reviewed shape", () => {
    for (const e of doc.entries) {
      expect(Object.keys(e), e.table).toEqual([
        "table",
        "outcome",
        "reason",
        "code_paths",
        "reviewed_by",
      ]);
      expect(e.table, e.table).toMatch(
        /^(?:(?:authz|private|platform)\.)?[a-z][a-z0-9_]*$/,
      );
      expect(["service_role_needed", "deny_by_default"], e.table).toContain(
        e.outcome,
      );
      expect(e.reason.trim().length, e.table).toBeGreaterThan(20);
      expect(e.reviewed_by, e.table).toMatch(reviewer(e.table));
      expect(e.code_paths.length, e.table).toBeGreaterThan(0);
      expect(new Set(e.code_paths).size, e.table).toBe(e.code_paths.length);
    }
  });

  it("names only tables that a forward migration creates", () => {
    const missing = doc.entries
      .map((e) => e.table)
      .filter(
        (t) =>
          !new RegExp(
            `CREATE TABLE (IF NOT EXISTS )?(public\\.)?"?${t.replace(".", "\\.")}"?[\\s(]`,
            "i",
          ).test(migrationSql),
      );

    expect(missing).toEqual([]);
  });

  // Files must name the table; the line is a pointer and is not pinned, so
  // unrelated edits to those files do not fail this test.
  it("points each service_role_needed code path at an existing file line in a file that names the table", () => {
    const bad: string[] = [];

    for (const e of doc.entries.filter(
      (x) => x.outcome === "service_role_needed",
    )) {
      for (const p of e.code_paths) {
        const ref = fileRef(p);

        const text =
          ref && existsSync(path.join(root, ref[0])) ? read(ref[0]) : "";

        if (
          !ref ||
          !text.includes(`"${e.table}"`) ||
          ref[1] > text.split("\n").length
        ) {
          bad.push(`${e.table}: ${p}`);
        }
      }
    }

    expect(bad).toEqual([]);
  });

  it('names each deny_by_default path as "none", a script line, a function or a view', () => {
    const bad: string[] = [];

    for (const e of doc.entries.filter(
      (x) => x.outcome === "deny_by_default",
    )) {
      for (const p of e.code_paths) {
        const ref = fileRef(p);
        const routine = ROUTINE.exec(p);

        let ok = false;

        if (p === "none") {
          ok = e.code_paths.length === 1;
        } else if (ref?.[0] === "scripts/db/backfill-donor-giving.mjs") {
          const call = BACKFILL_CALLS.get(e.table);
          ok =
            !!call &&
            read(ref[0]).split("\n")[ref[1] - 1]?.includes(call) === true;
        } else if (ref) {
          ok =
            existsSync(path.join(root, ref[0])) &&
            read(ref[0]).includes(e.table);
        } else if (
          p === "tenant_guard.mail_gateway_anchors (view, owner postgres)"
        ) {
          ok =
            e.table === "private.login_address_changes" &&
            /VIEW\s+tenant_guard\.mail_gateway_anchors\b/i.test(migrationSql);
        } else if (
          p ===
          "private.field_account_provider_date_conflicts (view, owner postgres)"
        ) {
          ok =
            (e.table === "private.field_account_provider_dates" ||
              e.table === "private.field_account_occurrences") &&
            /VIEW\s+private\.field_account_provider_date_conflicts\b/i.test(
              migrationSql,
            );
        } else if (
          p === "private.field_account_integrity_state (view, owner postgres)"
        ) {
          ok =
            (e.table === "private.field_account_integrity_events" ||
              e.table === "private.field_account_integrity_cases") &&
            migrationSql.includes("VIEW private.field_account_integrity_state");
        } else if (
          p === "private.field_account_integrity_scopes (view, owner postgres)"
        ) {
          ok =
            e.table === "private.field_account_integrity_checkpoints" &&
            migrationSql.includes(
              "VIEW private.field_account_integrity_scopes",
            );
        } else if (
          routine &&
          (routine[3] === "DEFINER" ||
            AL_2266_TABLES.has(e.table) ||
            AL_1140_TABLES.has(e.table) ||
            AL_1144_TABLES.has(e.table) ||
            AL_1148_TABLES.has(e.table) ||
            AL_1221_TABLES.has(e.table) ||
            AL_570_TABLES.has(e.table) ||
            DONOR_MOVE_INVOKERS.has(`${e.table}: ${p}`))
        ) {
          ok = new RegExp(
            `FUNCTION\\s+${routine[1]}\\.${routine[2]}\\s*\\(`,
            "i",
          ).test(migrationSql);
        }

        if (!ok) {
          bad.push(`${e.table}: ${p}`);
        }
      }
    }

    expect(bad).toEqual([]);
  });
});
