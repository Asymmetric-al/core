/**
 * #2258 static/unit acceptance, no database. Spec r2 (comment 6388953289) plus
 * pins addendum 1 (6419311427, approved 6419380148). Covers the S halves of
 * criteria 1-17 at acceptance level (c7 S is the spec's named content of this
 * file); Builder's own unit/compile-fail/poison suites live under
 * tests/unit/packages/api/principal/**. The opt-in criterion 11 checks (diff
 * scope, the one workflow run: line, base version) were retired by #2706.
 * The principal modules are loaded with import() so each test fails on its own
 * while they are missing. R criteria are in current-user-assignments.realstack.
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 *
 * Amended by AL-2675 (WP2a, plan 5.1): the resolver takes the surface's role
 * class and no longer prefers a staff row (criterion 17 restated), rows carry
 * the tenant-administrator flag, the resolver moved to packages/auth/principal
 * and is wired behind getAuthContext, the proxies and the Payload strategy
 * (criterion 15 restated), and the guide's section says so (criterion 13).
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import * as H from "./harness";
import { expectRealstackStep } from "../shared/realstack-step";

const ver = (f: string) => f.slice(0, 14);
const forward = (fs: string[]) => fs.filter((f) => /^\d{14}_.+\.sql$/.test(f));

const sql = () => {
  expect(existsSync(H.MIGRATION), `${H.MIGRATION} must exist`).toBe(true);

  return H.read(H.MIGRATION);
};

async function load(m: keyof typeof H.MOD, name: string) {
  const mod: unknown =
    m === "assignment"
      ? await H.MOD.assignment()
      : await import(/* @vite-ignore */ H.MOD[m]);

  const fn = z.looseObject({}).parse(mod)[name];

  return z.function({ input: z.array(z.unknown()) }).parse(fn);
}

const resolver = () => load("assignment", "resolveActiveAssignment");

const STEP = "Verify tenant isolation (real stack)";

/* ---------- DI fakes ---------- */
const TA = randomUUID();
const TB = randomUUID();
const U1 = randomUUID();

const row = (
  tenant: string,
  role: string,
  staff: string | null = null,
  user = U1,
): H.Row => ({
  id: randomUUID(),
  user_id: user,
  tenant_id: tenant,
  role,
  staff_role: staff,
  is_tenant_admin: false,
  updated_at: "2026-10-26T15:00:00.000000+00:00",
});

type FixtureRow = Omit<H.Row, "updated_at" | "is_tenant_admin"> & {
  updated_at?: string;
  is_tenant_admin: boolean | string;
};

function fake<T extends FixtureRow>(...pages: T[][]) {
  const f = {
    calls: 0,
    async listActiveAssignments() {
      const p = pages[Math.min(f.calls, pages.length - 1)] ?? [];
      f.calls += 1;

      return p;
    },
  };

  return f;
}

const failing = () => ({
  calls: 0,
  async listActiveAssignments(): Promise<H.Row[]> {
    this.calls += 1;
    throw new Error("rpc down");
  },
});

const ok = (r: H.Row, selection: string) => ({
  ok: true,
  assignment: H.asAssignment(r),
  selection,
});

describe("#2258 resolver (criteria 3, 4, 5, 9, 17 S; DI fakes, no vi.mock)", () => {
  const STAFF = row(TA, "staff", "finance");
  const DONOR_TB = row(TB, "donor");

  it("3: an owned proposal gives ok, selection 'proposed' (r2)", async () => {
    const res = await (
      await resolver()
    )(
      { userId: U1, roleClass: "staff", proposedAssignmentId: STAFF.id },
      fake([STAFF, DONOR_TB]),
    );

    expect(res).toEqual(ok(STAFF, "proposed"));
  });

  it("3: a random UUID, another user's id, or an inactive id (absent from the reader output) gives not_owned_or_inactive", async () => {
    const r = await resolver();
    const other = row(TA, "donor", null, randomUUID()).id;
    const inactive = row(TB, "missionary").id;

    for (const p of [randomUUID(), other, inactive]) {
      await expect(
        r(
          { userId: U1, roleClass: "staff", proposedAssignmentId: p },
          fake([STAFF, DONOR_TB]),
        ),
      ).resolves.toEqual({ ok: false, reason: "not_owned_or_inactive" });
    }
  });

  it("3: a non-UUID proposal gives not_owned_or_inactive with 0 reader calls", async () => {
    const f = fake([STAFF]);
    await expect(
      (await resolver())(
        { userId: U1, roleClass: "staff", proposedAssignmentId: "1 or 1=1" },
        f,
      ),
    ).resolves.toEqual({ ok: false, reason: "not_owned_or_inactive" });
    expect(f.calls).toBe(0);
  });

  it("3: a proposal whose tenant differs from expectedTenantId gives tenant_mismatch", async () => {
    await expect(
      (await resolver())(
        {
          userId: U1,
          roleClass: "staff",
          proposedAssignmentId: STAFF.id,
          expectedTenantId: TB,
        },
        fake([STAFF, DONOR_TB]),
      ),
    ).resolves.toEqual({ ok: false, reason: "tenant_mismatch" });
  });

  it("3/4: 0 rows gives no_assignment with no tenantId key (super_admin profile, NULL tenant, no memberships)", async () => {
    const res = await (
      await resolver()
    )({ userId: U1, roleClass: "staff" }, fake([]));

    expect(res).toEqual({ ok: false, reason: "no_assignment" });
    expect(JSON.stringify(res)).not.toMatch(/tenantId/);
  });

  it("3: a reader rejection gives reader_error", async () => {
    await expect(
      (await resolver())({ userId: U1, roleClass: "staff" }, failing()),
    ).resolves.toEqual({
      ok: false,
      reason: "reader_error",
    });
  });

  it("3: a non-UUID userId gives reader_error with 0 reader calls", async () => {
    const f = fake([STAFF]);
    await expect(
      (await resolver())({ userId: "u1", roleClass: "staff" }, f),
    ).resolves.toEqual({
      ok: false,
      reason: "reader_error",
    });
    expect(f.calls).toBe(0);
  });

  const MALFORMED: [string, (r: H.Row) => FixtureRow][] = [
    ["non-UUID id", (r) => ({ ...r, id: "x" })],
    ["non-UUID tenant", (r) => ({ ...r, tenant_id: "x" })],
    [
      "user_id other than input.userId",
      (r) => ({ ...r, user_id: randomUUID() }),
    ],
    ["unknown role", (r) => ({ ...r, role: "admin", staff_role: null })],
    ["unknown staff role", (r) => ({ ...r, role: "staff", staff_role: "ceo" })],
    [
      "staff without staff_role",
      (r) => ({ ...r, role: "staff", staff_role: null }),
    ],
    [
      "staff_role on a non-staff row",
      (r) => ({ ...r, role: "donor", staff_role: "finance" }),
    ],
    ["missing updated_at", ({ updated_at: _missing, ...rest }) => rest],
    ["a non-boolean flag", (r) => ({ ...r, is_tenant_admin: "yes" })],
    ["the flag on a donor row", (r) => ({ ...r, is_tenant_admin: true })],
  ];

  it.each(MALFORMED)(
    "3: a malformed row (%s) beside a valid one gives reader_error, with and without a proposal",
    async (_n, bad) => {
      const r = await resolver();

      const rows = [STAFF, bad(row(TA, "donor"))];
      await expect(
        r(
          { userId: U1, roleClass: "staff", proposedAssignmentId: STAFF.id },
          fake(rows),
        ),
      ).resolves.toEqual({ ok: false, reason: "reader_error" });
      await expect(
        r(
          { userId: U1, roleClass: "staff", expectedTenantId: TA },
          fake(rows.reverse()),
        ),
      ).resolves.toEqual({ ok: false, reason: "reader_error" });
    },
  );

  it("5: per request: a flipping fake gives ok, then not_owned_or_inactive, with 2 reader calls", async () => {
    const r = await resolver();
    const f = fake([STAFF], []);

    const input = {
      userId: U1,
      roleClass: "staff" as const,
      proposedAssignmentId: STAFF.id,
    };

    expect(z.object({ ok: z.boolean() }).parse(await r(input, f)).ok).toBe(
      true,
    );
    await expect(r(input, f)).resolves.toEqual({
      ok: false,
      reason: "not_owned_or_inactive",
    });
    expect(f.calls).toBe(2);
  });

  it("9 (Gate 2): U1 proposing the TA row gets tenantId TA and exactly one assignment, never a tenant array", async () => {
    const res = z
      .looseObject({
        ok: z.boolean(),
        assignment: z.looseObject({ tenantId: z.string() }),
      })
      .parse(
        await (
          await resolver()
        )(
          { userId: U1, roleClass: "staff", proposedAssignmentId: STAFF.id },
          fake([DONOR_TB, STAFF]),
        ),
      );

    expect(res.ok && res.assignment.tenantId).toBe(TA);
    expect(Object.values(res).some(Array.isArray)).toBe(false);
    expect(res.ok && Object.values(res.assignment).some(Array.isArray)).toBe(
      false,
    );
  });

  // criterion 17 (S), as restated by AL-2675: the surface's role class
  // filters the candidates and nothing ranks one class over another.
  // "label | reader rows | input | expected ([row] selection, or reason)".
  //
  // Criterion 3's narrowing by expectedTenantId holds for every class. Its
  // case was written with donor rows; since the joined release's JB12 the
  // donor surface refuses a person with donor rows in two organizations
  // before any narrowing, by plan 12's interim rule until WP3. So the
  // narrowing is shown on missionary rows, and the donor refusal beside it.
  const R = {
    D: row(TA, "donor"),
    M: row(TA, "missionary"),
    S1: row(TA, "staff", "finance"),
    S2: row(TA, "staff", "member_care"),
    DB: row(TB, "donor"),
    MB: row(TB, "missionary"),
  };

  const rowKey = z.enum(["D", "M", "S1", "S2", "DB", "MB"]);
  const fixtureRow = (key: string | undefined) => R[rowKey.parse(key)];

  const CASES = `3/17: one row of the class → sole | staff | S1 | - | S1 sole
3/17: expectedTenantId TA, rows in TA and TB → the TA row, sole | missionary | M MB | TA | M sole
3/17 with WP2's interim rule: donor rows in TA and TB, narrowed to TA → ambiguous | donor | D DB | TA | ambiguous
3/17: donor rows in TA and TB, no expectedTenantId → ambiguous | donor | D DB | - | ambiguous
17a: staff + donor, staff surface → the staff row, sole | staff | S1 D | - | S1 sole
17a': staff + donor, donor portal → the donor row, never the staff row | donor | S1 D | - | D sole
17b: staff + missionary, missionary workspace → the missionary row | missionary | M S1 | - | M sole
17c: staff + donor + missionary, staff surface → the staff row | staff | D S1 M | - | S1 sole
17e: two staff roles in one tenant → ambiguous | staff | S1 S2 | - | ambiguous
17f: donor + missionary, staff surface → no_assignment | staff | D M | - | no_assignment
17g: staff in TA + donor in TB, staff surface → the staff row | staff | S1 DB | - | S1 sole
17h: staff in TA + donor in TB, donor portal narrowed to TB → the donor row | donor | S1 DB | TB | DB sole
17i: staff + donor, proposing the donor id on the staff surface → role_class_mismatch | staff | S1 D | propose:D | role_class_mismatch
17j: staff + donor, proposing the donor id on the donor portal → proposed | donor | S1 D | propose:D | D proposed`
    .split("\n")
    .map((l) =>
      z
        .tuple([
          z.string(),
          z.enum(["donor", "missionary", "staff"]),
          z.string(),
          z.string(),
          z.string(),
        ])
        .parse(l.split(" | ")),
    );

  it.each(CASES)("%s", async (_n, roleClass, rows, input, want) => {
    function selection() {
      if (input === "-") {
        return {};
      }

      if (input.startsWith("propose:")) {
        return { proposedAssignmentId: fixtureRow(input.slice(8)).id };
      }

      return { expectedTenantId: input === "TA" ? TA : TB };
    }

    const [k, sel] = want.split(" ");

    const res = await (
      await resolver()
    )(
      {
        userId: U1,
        roleClass,
        ...selection(),
      },
      fake(rows.split(" ").map(fixtureRow)),
    );

    expect(res).toEqual(
      sel ? ok(fixtureRow(k), sel) : { ok: false, reason: k },
    );
  });
});

describe("#2258 mapper and reader (criteria 2, 7 S)", () => {
  it("2: toHumanProjectionAssignment maps exactly (revision = currentRevision = a.revision)", async () => {
    const toHumanProjectionAssignment = await load(
      "projection",
      "toHumanProjectionAssignment",
    );

    const a = H.asAssignment(row(TA, "staff", "finance"));

    expect(toHumanProjectionAssignment(a)).toEqual({
      id: a.assignmentId,
      revision: a.revision,
      currentRevision: a.revision,
      principalId: a.userId,
      tenantId: a.tenantId,
    });
  });

  const client = (res: { data: unknown; error: unknown }) => {
    const calls: unknown[][] = [];

    return {
      calls,
      rpc: async (...a: unknown[]) => {
        calls.push(a);

        return res;
      },
    };
  };

  const reader = z.looseObject({
    listActiveAssignments: z.function({ input: [] }),
  });

  it("7 (Reader): calls rpc('current_user_assignments') with no args and returns rows unchanged", async () => {
    const createRpcAssignmentReader = await load(
      "reader",
      "createRpcAssignmentReader",
    );

    const rows = [row(TA, "donor"), row(TB, "staff", "hr")];
    const c = client({ data: rows, error: null });
    const assignmentReader = reader.parse(createRpcAssignmentReader(c));
    const out = await assignmentReader.listActiveAssignments();
    expect(c.calls).toEqual([["current_user_assignments"]]);
    expect(out).toEqual(rows);
    z.array(z.unknown())
      .parse(out)
      .forEach((r, i) => expect(r).toBe(rows[i]));
  });

  it.each([
    ["{ error }", { data: null, error: { message: "boom", code: "42501" } }],
    ["non-array data (object)", { data: { id: "x" }, error: null }],
    ["non-array data (null)", { data: null, error: null }],
  ])("7 (Reader): throws on %s", async (_n, res) => {
    const createRpcAssignmentReader = await load(
      "reader",
      "createRpcAssignmentReader",
    );

    await expect(
      reader
        .parse(createRpcAssignmentReader(client(res)))
        .listActiveAssignments(),
    ).rejects.toThrow(/current_user_assignments/);
  });

  it("7 (Reader): reader.ts imports no admin module and reads no service-role key", () => {
    const src = H.read(`${H.PRINCIPAL_DIR}/reader.ts`);
    expect(src, "reader.ts must exist").not.toBe("");
    expect(src).not.toMatch(
      /supabase\/admin|getAdminClient|SERVICE_ROLE|service[_-]role/i,
    );
  });
});

describe("#2258 migration and rollback text (criteria 6, 7 S, 12, 16)", () => {
  it(`7: the forward file is exactly ${H.MIGRATION_NAME} (addendum 1 item 1); 12: version unique and > develop ${H.DEVELOP_LATEST}`, () => {
    sql();
    const all = forward(readdirSync(H.MIG));
    expect(
      all.filter((f) => f.endsWith("_current_user_assignments_rpc.sql")),
    ).toEqual([H.MIGRATION_NAME]);
    expect(all.filter((f) => ver(f) === ver(H.MIGRATION_NAME))).toHaveLength(1);
    expect(ver(H.MIGRATION_NAME)).toSatisfy(
      (version: string) => version > H.DEVELOP_LATEST,
    );
  });

  it.each([
    String.raw`CREATE OR REPLACE FUNCTION public\.current_user_assignments\(\)`,
    "SECURITY INVOKER",
    "SET search_path = ''",
    String.raw`m\.user_id = auth\.uid\(\)`,
    String.raw`m\.is_active = true`,
    String.raw`FROM authz\.memberships`,
    String.raw`REVOKE ALL ON FUNCTION public\.current_user_assignments\(\) FROM PUBLIC, anon, authenticated, service_role`,
    String.raw`GRANT EXECUTE ON FUNCTION public\.current_user_assignments\(\) TO authenticated`,
    String.raw`pg_notify\('pgrst', 'reload schema'\)`,
  ])("7: the migration matches /%s/", (re) =>
    expect(sql()).toMatch(new RegExp(re)),
  );

  it.each([
    ["SECURITY DEFINER", /SECURITY\s+DEFINER/i],
    ["a uuid parameter", /current_user_assignments\s*\(\s*[^)\s]/i],
    ["app_metadata (r2)", /app_metadata/i],
    ["current_tenant_id (r2)", /current_tenant_id/i],
  ])("7: the migration does not match %s", (_n, re) =>
    expect(sql()).not.toMatch(re),
  );

  it("7: the rollback exists and drops exactly this function", () => {
    expect(existsSync(H.ROLLBACK), H.ROLLBACK).toBe(true);
    const body = H.code(H.read(H.ROLLBACK));
    expect(body).toMatch(
      /DROP\s+FUNCTION\s+(IF\s+EXISTS\s+)?public\.current_user_assignments\s*\(\s*\)/i,
    );
    expect(body.match(/\bDROP\b/gi)).toHaveLength(1);
    expect(body).not.toMatch(
      /\b(CREATE|ALTER|GRANT|REVOKE|INSERT|UPDATE|DELETE)\b/i,
    );
  });

  it("6: exactly one CREATE ... FUNCTION; no CREATE TABLE, ALTER TABLE, ADD COLUMN, CREATE POLICY, set_config or tenant_guard", () => {
    const body = H.code(sql());
    expect(body.match(/CREATE\s+(OR\s+REPLACE\s+)?FUNCTION/gi)).toHaveLength(1);
    expect(body).not.toMatch(
      /CREATE\s+TABLE|ALTER\s+TABLE|ADD\s+COLUMN|CREATE\s+POLICY|set_config|tenant_guard/i,
    );
  });

  it("16: the migration has no INSERT/UPDATE/DELETE and names neither person_id nor missionaries", () => {
    const body = H.code(sql());
    expect(body).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM)\b/i);
    expect(sql()).not.toMatch(/person_id|missionaries/i);
  });
});

/**
 * Gate 4 (c10): names-never-authorize scan. Returns findings for one file's
 * text. Since AL-2675 no role name selects either, so a default-selection
 * marker is a finding wherever it appears.
 */
function gate4(file: string, text: string): string[] {
  const out: string[] = [];
  const lines = text.split("\n");
  lines.forEach((l, i) => {
    if (/\/\/ authz-exempt: display-only\s*$/.test(l)) {
      return;
    }

    if (/\/\/ authz-exempt: default-selection\s*$/.test(l)) {
      out.push(`${file}:${i + 1} default-selection: no role name selects`);

      return;
    }

    if (
      /role\s*===|role\s*!==|\.role\)|profileRole|hasRole\(|is_super_admin|"super_admin"/.test(
        l,
      )
    ) {
      out.push(`${file}:${i + 1} ${l.trim()}`);
    }
  });

  return out;
}

describe("#2258 principal/** scans (criteria 1, 4, 5, 8, 10, 15, 17 S)", () => {
  const src = () => {
    const files = H.principalSources();
    expect(
      files.map((f) => z.string().parse(f.split("/").pop())).sort(),
      "In 1-4 (AL-2675): the resolver's principal/{types,reader,assignment,index}.ts",
    ).toEqual(
      expect.arrayContaining([
        "assignment.ts",
        "index.ts",
        "reader.ts",
        "types.ts",
      ]),
    );

    return files.map((f) => [f, H.read(f)] as const);
  };

  it("1: types.ts declares the four principal kinds", () => {
    const t = [
      H.read(`${H.PRINCIPAL_DIR}/types.ts`),
      H.read(`${H.API_PRINCIPAL_DIR}/types.ts`),
    ].join("\n");

    for (const k of [
      "human",
      "external",
      "service_account",
      "platform_operator",
    ]) {
      expect(t).toMatch(new RegExp(`kind\\s*:\\s*"${k}"`));
    }
  });

  it.each([
    "profiles",
    "profileRole",
    "DEMO_TENANT_ID",
    "DEFAULT_TENANT_ID",
    "getAuthContext",
    "@asym/auth",
    "app_metadata",
    "current_tenant_id",
  ])("4: no principal/** source names %s", (w) =>
    expect(
      src()
        .filter(([, s]) => s.includes(w))
        .map(([f]) => f),
    ).toEqual([]),
  );

  it("5: no top-level let, new Map or new Set in principal/**", () =>
    expect(
      src().flatMap(([f, s]) =>
        s
          .split("\n")
          .filter((l) =>
            /^(export\s+)?let\s|^(export\s+)?(const|let|var)\s[^=]*=\s*new\s+(Map|Set)\b/.test(
              l,
            ),
          )
          .map((l) => `${f}: ${l}`),
      ),
    ).toEqual([]));

  it("8: no toAssignmentRef or revalidateAssignmentAtFireTime in principal/**", () =>
    expect(
      src()
        .filter(([, s]) =>
          /toAssignmentRef|revalidateAssignmentAtFireTime/.test(s),
        )
        .map(([f]) => f),
    ).toEqual([]));

  it("10: the Gate 4 scan passes principal/**, with no default-selection line", () => {
    expect(src().flatMap(([f, s]) => gate4(f, s))).toEqual([]);
  });

  it.each([
    [
      "poison-gate4",
      'if (x.profileRole === "super_admin") return { ok: true };',
    ],
    [
      "poison-gate4-default",
      'if (c.staffRole === "finance") return c; // authz-exempt: default-selection',
    ],
  ])("10: the Gate 4 scan reports %s", (_n, poison) =>
    expect(
      gate4(`${H.PRINCIPAL_DIR}/assignment.ts`, `${poison}\n`),
    ).not.toEqual([]),
  );

  it("10: a default-selection marker is reported in any file", () => {
    const l =
      'return m.membershipRole === "staff"; // authz-exempt: default-selection';

    expect(gate4(`${H.PRINCIPAL_DIR}/assignment.ts`, `${l}\n`)).not.toEqual([]);
    expect(gate4(`${H.PRINCIPAL_DIR}/reader.ts`, `${l}\n`)).not.toEqual([]);
  });

  it("17 (AL-2675): pickDefaultAssignment is gone; the role class selects", () => {
    expect(
      src()
        .filter(([, s]) => /pickDefaultAssignment|default_staff/.test(s))
        .map(([f]) => f),
    ).toEqual([]);
    expect(H.read(`${H.PRINCIPAL_DIR}/assignment.ts`)).toMatch(
      /a\.membershipRole === roleClass/,
    );
  });

  it("15 (AL-2675): the resolver is wired behind getAuthContext, the proxies' role check and the Payload strategy, and only its reader calls current_user_assignments", () => {
    const grep = (pattern: string) => {
      const r = spawnSync(
        "git",
        [
          "grep",
          "-l",
          "--untracked",
          "-E",
          pattern,
          "--",
          "*.ts",
          "*.tsx",
          "*.mts",
          "*.js",
          "*.mjs",
          ":!tests/**",
          ":!**/*.test.*",
          `:!${H.PRINCIPAL_DIR}/**`,
          `:!${H.API_PRINCIPAL_DIR}/**`,
        ],
        { encoding: "utf-8" },
      );

      expect([0, 1], `git grep: ${r.stderr}`).toContain(r.status);

      return r.stdout.trim().split("\n").filter(Boolean).sort();
    };

    // Comments may name the RPC; only the reader calls it.
    expect(
      grep(String.raw`rpc\([[:space:]]*["']current_user_assignments`),
    ).toEqual([]);

    const directory = "apps/admin/src/cms/website-directory.ts";
    expect(stripTypeScriptTypes(H.read(directory))).not.toMatch(
      /@asym\/(auth|api)\/principal|from ['"][^'"]*\/principal(\/[^'"]*)?['"]/,
    );
    expect(
      grep(
        String.raw`@asym/(auth|api)/principal|from ['"][^'"]*/principal(/[^'"]*)?['"]`,
      ),
    ).toEqual([
      "apps/admin/src/cms/auth/supabase-strategy.ts",
      directory,
      // The WP2a sweep (AL-2675): the sign-in callback lands a person on the
      // home of a live membership class, read through the same reader.
      "packages/api/src/auth/callback.ts",
      "packages/api/src/auth/doorway-monthly-gift-proof.ts",
      "packages/api/src/storage/media-store.ts",
      "packages/auth/context.ts",
      "packages/auth/middleware.ts",
      "packages/auth/request-headers.ts",
      "packages/auth/resolve-user-role.ts",
      "packages/auth/suspended-member.ts",
      // WP2b slice C (AL-2675): Web Studio decides its organization with the
      // resolver's own rule (selectAssignment) over the person's live rows,
      // for the admin proxy, the Web Studio layout and Payload's strategy.
      "packages/auth/web-studio.ts",
    ]);
  });
});

describe("#2258 pins (criteria 12, 13)", () => {
  it('In 8/addendum 1 item 4: packages/api/package.json exports "./principal" right after "./projection"', () => {
    const keys = Object.keys(
      z
        .object({ exports: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(H.read("packages/api/package.json"))).exports,
    );

    expect(keys[keys.indexOf("./projection") + 1]).toBe("./principal");
    expect(
      z
        .object({ exports: z.record(z.string(), z.unknown()) })
        .parse(JSON.parse(H.read("packages/api/package.json"))).exports[
        "./principal"
      ],
    ).toBe("./src/principal/index.ts");
  });

  it(`addendum 1 item 4: '${STEP}' runs ${H.REALSTACK}`, () => {
    // The path must be a vitest argument, not just a word on the line.
    expect.hasAssertions();
    expectRealstackStep(STEP, [H.REALSTACK]);
  });

  it("13: the In 7 section sits before '## Key files' and names the required phrases; one Key-files line", () => {
    const doc = H.read(H.DOC);

    const start = doc.search(
      /^##+ Principal and active assignment \(wired by AL-2675\)/m,
    );

    const keyFiles = doc.indexOf("\n## Key files");
    expect(start, "section heading").toBeGreaterThan(-1);
    expect(start).toBeLessThan(keyFiles);
    const section = doc.slice(start, keyFiles);

    for (const p of [
      "getAuthContext",
      "#2259",
      "roleClass",
      "SECURITY INVOKER",
      "x-asym-role-class",
      "is_tenant_admin",
    ]) {
      expect(section).toContain(p);
    }

    expect(doc.slice(keyFiles)).toMatch(/principal/);
  });

  // oxlint-disable-next-line vitest/warn-todo -- AL-2728: Only the pull request on the host can demonstrate the two issue references and the base branch required by criterion 14.
  it.todo(
    "14: PR body has `Closes #2258` and `Refs #669`, base develop (review check; not visible in the tree)",
  );

  // oxlint-disable-next-line vitest/warn-todo -- AL-2728: Criterion 12 records the completed CI run. Running the suite from inside itself cannot verify that outcome.
  it.todo(
    "12: `bun run typecheck`, `test:unit` and `test:acceptance` pass (CI result, not assertable from inside a test)",
  );
});
