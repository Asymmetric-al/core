import { describe, expect, it } from "vitest";

import * as gate from "../../../scripts/verify/tenant-rls-catalog.mjs";

type Mark = { volatility: string; parallel: string };

type Entry = Mark & {
  function: string;
  leaf: boolean;
  calls: (Mark & { function: string })[];
};

const LEAF =
  "private.staff_session_is_current(p_user_id uuid, p_session_id uuid)";

const statementTime = {
  function: "pg_catalog.statement_timestamp()",
  volatility: "s",
  parallel: "s",
};

const clockTime = {
  function: "pg_catalog.clock_timestamp()",
  volatility: "v",
  parallel: "s",
};

const leaf = (mark: Mark, calls = [statementTime]): Entry => ({
  function: LEAF,
  leaf: true,
  ...mark,
  calls,
});

const caller = (name: string, mark: Mark, callee: Entry): Entry => ({
  function: name,
  leaf: false,
  ...mark,
  calls: [
    {
      function: callee.function,
      volatility: callee.volatility,
      parallel: callee.parallel,
    },
  ],
});

const problems = (reach: Entry[]) =>
  gate
    .staffSessionMarkingProblems(reach)
    .map((p: { code: string; function: string }) => `${p.code} ${p.function}`);

const STABLE_SAFE = { volatility: "s", parallel: "s" };
const STABLE_UNSAFE = { volatility: "s", parallel: "u" };
const VOLATILE_UNSAFE = { volatility: "v", parallel: "u" };

describe("the staff session leaf's markings (item 6)", () => {
  it("passes a stable leaf on the statement's time under stable callers", () => {
    const l = leaf(STABLE_SAFE);
    const a = caller("authz.caller_tenant_ids()", STABLE_SAFE, l);
    const b = caller("authz.staff_read()", STABLE_UNSAFE, a);
    expect(problems([l, a, b])).toEqual([]);
  });

  it("fails a stable caller of a volatile leaf", () => {
    const l = leaf(VOLATILE_UNSAFE, [clockTime]);
    const a = caller("authz.request_assignment()", STABLE_SAFE, l);
    expect(problems([l, a])).toEqual([
      "STAFF_SESSION_MARKED_STRICTER authz.request_assignment()",
      "STAFF_SESSION_PARALLEL_SAFER authz.request_assignment()",
    ]);
  });

  it("follows the reach to any depth", () => {
    const l = leaf(STABLE_SAFE);
    const a = caller("authz.caller_tenant_ids()", STABLE_SAFE, l);
    const b = caller("crm.write_note(uuid)", VOLATILE_UNSAFE, a);
    const c = caller("crm.read_note(uuid)", STABLE_SAFE, b);

    const d = caller(
      "crm.note_page(uuid)",
      { volatility: "i", parallel: "s" },
      c,
    );

    expect(problems([l, a, b, c, d])).toEqual([
      "STAFF_SESSION_MARKED_STRICTER crm.read_note(uuid)",
      "STAFF_SESSION_PARALLEL_SAFER crm.read_note(uuid)",
      "STAFF_SESSION_MARKED_STRICTER crm.note_page(uuid)",
    ]);
  });

  it("fails any function in the reach marked safer for parallel workers than what it calls", () => {
    const l = leaf(STABLE_SAFE);
    const a = caller("authz.caller_tenant_ids()", STABLE_SAFE, l);

    const b = caller(
      "authz.staff_read()",
      { volatility: "s", parallel: "r" },
      a,
    );

    const c = caller("crm.note_page(uuid)", STABLE_SAFE, b);
    const d = caller("crm.note_count(uuid)", STABLE_UNSAFE, b);
    expect(problems([l, a, b, c, d])).toEqual([
      "STAFF_SESSION_PARALLEL_SAFER crm.note_page(uuid)",
    ]);
  });

  it("fails a stable leaf that reads the clock", () => {
    expect(problems([leaf(STABLE_SAFE, [clockTime])])).toEqual([
      `STAFF_SESSION_MARKED_STRICTER ${LEAF}`,
    ]);
  });

  it("fails a leaf marked safer for parallel workers than what it calls", () => {
    const restricted = { ...statementTime, parallel: "r" };
    expect(problems([leaf(STABLE_SAFE, [restricted])])).toEqual([
      `STAFF_SESSION_PARALLEL_SAFER ${LEAF}`,
    ]);
    expect(
      problems([leaf({ volatility: "s", parallel: "r" }, [restricted])]),
    ).toEqual([]);
  });

  it("reads auth.uid() as parallel safe, its unsafe mark being only Supabase's default, and no other function", () => {
    const l = leaf(STABLE_SAFE);

    const supabase = (name: string) => ({
      function: name,
      volatility: "s",
      parallel: "u",
    });

    const reader = (name: string, callee: string): Entry => ({
      function: name,
      leaf: false,
      ...STABLE_SAFE,
      calls: [
        { function: l.function, volatility: "s", parallel: "s" },
        supabase(callee),
      ],
    });

    expect(
      problems([
        l,
        reader("authz.caller_tenant_ids()", "auth.uid()"),
        reader("authz.caller_claims()", "auth.jwt()"),
        reader("authz.caller_role()", "auth.uid(p_user uuid)"),
      ]),
    ).toEqual([
      "STAFF_SESSION_PARALLEL_SAFER authz.caller_claims()",
      "STAFF_SESSION_PARALLEL_SAFER authz.caller_role()",
    ]);
    expect(
      problems([
        l,
        {
          ...reader("authz.caller_tenant_ids()", "auth.uid()"),
          calls: [{ function: "auth.uid()", volatility: "v", parallel: "u" }],
        },
      ]),
    ).toEqual(["STAFF_SESSION_MARKED_STRICTER authz.caller_tenant_ids()"]);
  });

  it("fails when the leaf is missing", () => {
    expect(problems([])).toEqual([`STAFF_SESSION_LEAF_MISSING ${LEAF}`]);
  });

  it("is part of the catalog gate", () => {
    const l = leaf(VOLATILE_UNSAFE, [clockTime]);

    const result = gate.evaluateTenantRlsCatalog(
      {
        tables: [],
        definers: [],
        commands: [],
        wrappers: [],
        grants: [],
        policies: [],
        published: [],
        staff_session_reach: [
          l,
          caller("authz.caller_tenant_ids()", STABLE_SAFE, l),
        ],
      },
      { entries: [] },
      { entries: [] },
      { entries: [] },
      [],
      { entries: [] },
      [],
    );

    expect(
      result.failures
        .filter((f: { code: string }) => f.code.startsWith("STAFF_SESSION_"))
        .map(
          (f: { code: string; function: string }) => `${f.code} ${f.function}`,
        ),
    ).toEqual([
      "STAFF_SESSION_MARKED_STRICTER authz.caller_tenant_ids()",
      "STAFF_SESSION_PARALLEL_SAFER authz.caller_tenant_ids()",
    ]);
  });
});
