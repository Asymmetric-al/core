import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  functionBodies,
  newestFunctionBodies,
  reaches,
} from "../../helpers/newest-function-bodies";

const bodiesOf = (file: string) =>
  functionBodies([
    readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../../../supabase/migrations",
        file,
      ),
      "utf-8",
    ),
  ]);

const SPLIT = bodiesOf("20270357364910_al2898_report_split.sql");

const REPORTS = bodiesOf("20270357360000_al3702_reports.sql");

const ENTITIES = bodiesOf(
  "20270276100000_al3581_assignment_legal_entities.sql",
);

function bodyOf(bodies: ReadonlyMap<string, string>, name: string) {
  const body = bodies.get(name);

  if (body === undefined) {
    throw new Error(`Expected the text of ${name}`);
  }

  return body.replaceAll(/\s+/gu, " ").trim();
}

function without(text: string, part: string, instead = "") {
  expect(text.split(part), part).toHaveLength(2);

  return text.replace(part, () => instead);
}

const DECLARED = "v_ctx tenant_guard.command_context; ";

const OPENING =
  "v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view'); ";

const PARTS = [
  {
    entry: "tenant_guard.read_accounting_report",
    inner: "private.accounting_report",
    given: "p_legal_entity_id, p_first_month, p_last_month",
  },
  {
    entry: "tenant_guard.read_accounting_report_gaps",
    inner: "private.accounting_report_gaps",
    given: "p_legal_entity_id, p_last_month",
  },
] as const;

const ASKS_WHO_IS_SIGNED_IN = [
  "tenant_guard.begin_human_command",
  "tenant_guard.caller_id",
  "tenant_guard.request_assignment_id",
  "tenant_guard.request_claims",
  "authz.request_assignment",
  "authz.request_tenant_id",
  "authz.current_tenant_id",
  "authz.caller_tenant_ids",
  "auth.uid",
  "auth.jwt",
  "private.caller_profile_id",
  "private.staff_request_session_id",
] as const;

describe("AL-2898: the two report reads, split into who asks and what is read", () => {
  it.each(PARTS)(
    "moves the text of $entry whole into $inner",
    ({ entry, inner }) => {
      const before = bodyOf(REPORTS, entry);

      const moved = without(
        without(without(before, DECLARED), OPENING),
        "private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id)",
        "private.accounting_legal_entity_of( v_ctx.tenant_id, v_ctx.assignment_id, p_legal_entity_id)",
      ).replaceAll("v_ctx.", "p_ctx.");

      expect(bodyOf(SPLIT, inner)).toBe(moved);
    },
  );

  it.each(PARTS)(
    "leaves $entry its opening line and one call",
    ({ entry, inner, given }) => {
      expect(bodyOf(SPLIT, entry)).toBe(
        `DECLARE ${DECLARED}BEGIN ${OPENING}RETURN ${inner}(v_ctx, ${given}); END;`,
      );
    },
  );

  it("moves the search for the legal entity whole, with the assignment as an argument", () => {
    const helper = "private.accounting_legal_entity";

    expect(bodyOf(SPLIT, `${helper}_of`)).toBe(
      without(
        bodyOf(ENTITIES, helper),
        "AND m.user_id = tenant_guard.caller_id() AND m.id = COALESCE(tenant_guard.request_assignment_id(), m.id) ",
        "AND m.id = p_assignment_id ",
      ),
    );
  });

  it("still finds the assignment of the signed-in person for the other accounting commands", () => {
    const helper = "private.accounting_legal_entity";

    const found =
      "FROM authz.memberships AS m WHERE m.tenant_id = p_tenant_id AND m.user_id = tenant_guard.caller_id() AND m.id = COALESCE(tenant_guard.request_assignment_id(), m.id) AND m.is_active AND m.revoked_at IS NULL;";

    expect(bodyOf(ENTITIES, helper)).toContain(found);
    expect(bodyOf(SPLIT, helper)).toBe(
      `DECLARE v_assignment_id UUID; BEGIN SELECT m.id INTO v_assignment_id ${found} SELECT e.legal_entity_id, e.problem INTO legal_entity_id, problem FROM ${helper}_of( p_tenant_id, v_assignment_id, p_legal_entity_id) AS e; END;`,
    );
  });

  it.each(PARTS)("lets nothing $inner reaches ask who is signed in", (part) => {
    const bodies = newestFunctionBodies();
    expect(bodies.has(part.inner)).toBe(true);

    for (const asked of ASKS_WHO_IS_SIGNED_IN) {
      expect(reaches(bodies, part.inner, asked), asked).toBe(false);
    }

    expect(reaches(bodies, part.entry, "tenant_guard.caller_id")).toBe(true);
  });
});
