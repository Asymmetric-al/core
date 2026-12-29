import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  findDownOwnershipViolations,
  findPatchedOwnershipViolations,
  verifyDownSqlOwnership,
} from "../../../scripts/verify/down-sql-ownership.mjs";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeMigrationsDir(files: Record<string, string>) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "down-sql-ownership-"));
  tempDirs.push(dir);

  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), content, "utf-8");
  }

  return dir;
}

describe("down-sql-ownership static gate", () => {
  it("flags an unbracketed DROP FUNCTION tenant_guard.foo() inside an inline -- Down block", () => {
    const sql = [
      "-- Down (run by hand, in one transaction):",
      "--   BEGIN;",
      "--   DROP FUNCTION public.foo(uuid);",
      "--   DROP FUNCTION tenant_guard.foo(uuid);",
      "--   COMMIT;",
      "BEGIN;",
      "SELECT 1;",
      "COMMIT;",
    ].join("\n");

    const violations = findDownOwnershipViolations(sql, {
      file: "20270199010000_bad_down.sql",
      isRollbackFile: false,
    });

    expect(violations).toEqual([
      expect.objectContaining({
        file: "20270199010000_bad_down.sql",
        fn: "tenant_guard.foo(uuid)",
        kind: "DROP FUNCTION",
      }),
    ]);
  });

  it("flags an unbracketed DROP FUNCTION tenant_guard.foo() inside a rollback_*.sql file", () => {
    const sql = [
      "BEGIN;",
      "DROP FUNCTION IF EXISTS public.foo(uuid);",
      "DROP FUNCTION IF EXISTS tenant_guard.foo(uuid);",
      "COMMIT;",
    ].join("\n");

    const violations = findDownOwnershipViolations(sql, {
      file: "rollback_20270199010000_bad.sql",
      isRollbackFile: true,
    });

    expect(violations).toEqual([
      expect.objectContaining({
        file: "rollback_20270199010000_bad.sql",
        fn: "tenant_guard.foo(uuid)",
        kind: "DROP FUNCTION",
      }),
    ]);
  });

  it("flags unbracketed REVOKE, GRANT, ALTER FUNCTION and comma-separated drops targeting tenant_guard.*", () => {
    const sql = [
      "BEGIN;",
      "REVOKE ALL ON FUNCTION tenant_guard.alpha(uuid) FROM PUBLIC;",
      "GRANT EXECUTE ON FUNCTION tenant_guard.beta(uuid) TO authenticated;",
      "ALTER FUNCTION tenant_guard.gamma(uuid) SET search_path = '';",
      "DROP FUNCTION IF EXISTS public.delta(uuid), tenant_guard.delta(uuid);",
      "COMMIT;",
    ].join("\n");

    const violations = findDownOwnershipViolations(sql, {
      file: "rollback_20270199020000_mixed.sql",
      isRollbackFile: true,
    });

    expect(violations.map((v) => `${v.kind}:${v.fn}`)).toEqual([
      "REVOKE ON FUNCTION:tenant_guard.alpha(uuid)",
      "GRANT ON FUNCTION:tenant_guard.beta(uuid)",
      "ALTER FUNCTION:tenant_guard.gamma(uuid)",
      "DROP FUNCTION:tenant_guard.delta(uuid)",
    ]);
  });

  it("flags a dangling SET LOCAL ROLE tenant_guard without RESET ROLE", () => {
    const sql = [
      "BEGIN;",
      "SET LOCAL ROLE tenant_guard;",
      "DROP FUNCTION tenant_guard.foo(uuid);",
      "COMMIT;",
    ].join("\n");

    const violations = findDownOwnershipViolations(sql, {
      file: "rollback_20270199030000_dangling.sql",
      isRollbackFile: true,
    });

    expect(violations).toEqual([
      expect.objectContaining({
        file: "rollback_20270199030000_dangling.sql",
        kind: "UNBALANCED_ROLE",
      }),
    ]);
  });

  it("passes properly bracketed SET LOCAL ROLE tenant_guard ... RESET ROLE in inline -- Down and rollback_*.sql", () => {
    const inlineDown = [
      "-- Down begins",
      "-- BEGIN;",
      "-- DROP FUNCTION public.foo(uuid);",
      "-- SET LOCAL ROLE tenant_guard;",
      "-- DROP FUNCTION IF EXISTS tenant_guard.foo(uuid);",
      "-- REVOKE ALL ON FUNCTION tenant_guard.bar(uuid) FROM PUBLIC;",
      "-- GRANT EXECUTE ON FUNCTION tenant_guard.bar(uuid) TO authenticated;",
      "-- RESET ROLE;",
      "-- REVOKE EXECUTE ON FUNCTION public.helper(uuid) FROM tenant_guard;",
      "-- COMMIT;",
      "-- Down ends",
      "BEGIN;",
      "SELECT 1;",
      "COMMIT;",
    ].join("\n");

    const rollbackFile = [
      "BEGIN;",
      "SET LOCAL ROLE tenant_guard;",
      "DROP FUNCTION IF EXISTS tenant_guard.foo(uuid);",
      "RESET ROLE;",
      "DROP FUNCTION IF EXISTS public.foo(uuid);",
      "COMMIT;",
    ].join("\n");

    expect(
      findDownOwnershipViolations(inlineDown, {
        file: "20270199040000_good.sql",
        isRollbackFile: false,
      }),
    ).toEqual([]);

    expect(
      findDownOwnershipViolations(rollbackFile, {
        file: "rollback_20270199040000_good.sql",
        isRollbackFile: true,
      }),
    ).toEqual([]);
  });

  it("allows dropping postgres-owned helpers in tenant_guard schema outside SET ROLE tenant_guard", () => {
    const dir = makeMigrationsDir({
      "20261024150000_helper.sql": [
        "-- Down:",
        "--   BEGIN;",
        "--   DROP FUNCTION tenant_guard.helper();",
        "--   SET LOCAL ROLE tenant_guard;",
        "--   DROP FUNCTION tenant_guard.cmd();",
        "--   RESET ROLE;",
        "--   COMMIT;",
        "BEGIN;",
        "CREATE FUNCTION tenant_guard.helper() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "ALTER FUNCTION tenant_guard.helper() OWNER TO postgres;",
        "CREATE FUNCTION tenant_guard.cmd() RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        "ALTER FUNCTION tenant_guard.cmd() OWNER TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "COMMIT;",
      ].join("\n"),
    });

    const result = verifyDownSqlOwnership({ migrationsDir: dir });
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it("keys ownership by normalized signature so overloaded tenant_guard functions with different owners do not collide", () => {
    const dir = makeMigrationsDir({
      "20261024150000_overloads.sql": [
        "-- Down:",
        "--   BEGIN;",
        "--   DROP FUNCTION tenant_guard.overloaded(uuid);",
        "--   DROP FUNCTION tenant_guard.overloaded(uuid, text);",
        "--   COMMIT;",
        "BEGIN;",
        "CREATE FUNCTION tenant_guard.overloaded(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "ALTER FUNCTION tenant_guard.overloaded(UUID) OWNER TO postgres;",
        "CREATE FUNCTION tenant_guard.overloaded(p_id UUID, p_note TEXT DEFAULT '') RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        "ALTER FUNCTION tenant_guard.overloaded(UUID, TEXT) OWNER TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "COMMIT;",
      ].join("\n"),
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "20261024150000_overloads.sql",
        kind: "DROP FUNCTION",
        fn: "tenant_guard.overloaded(uuid,text)",
      }),
    ]);
  });

  it("preserves tenant_guard ownership when a later migration runs CREATE OR REPLACE FUNCTION as postgres", () => {
    const dir = makeMigrationsDir({
      "20261024150000_create_owned.sql": [
        "BEGIN;",
        "CREATE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        "ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "COMMIT;",
      ].join("\n"),
      "20261025150000_replace_as_postgres.sql": [
        "-- Down:",
        "--   BEGIN;",
        "--   DROP FUNCTION tenant_guard.cmd(uuid);",
        "--   COMMIT;",
        "BEGIN;",
        "CREATE OR REPLACE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 2 $$;",
        "COMMIT;",
      ].join("\n"),
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.ok).toBe(false);
    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "20261025150000_replace_as_postgres.sql",
        kind: "DROP FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      }),
    ]);
  });

  it("passes across all migrations and rollback files in supabase/migrations", () => {
    const result = verifyDownSqlOwnership();
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checkedFiles).toBeGreaterThan(300);
  });
});

const ROLE_OWNED_RECREATE = [
  "BEGIN;",
  "DROP FUNCTION tenant_guard.cmd(uuid);",
  "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
  "SET LOCAL ROLE tenant_guard;",
  "CREATE OR REPLACE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 2 $$;",
  "RESET ROLE;",
  "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
  "COMMIT;",
].join("\n");

const UNBRACKETED_DOWN_DROP = [
  "-- Down:",
  "--   BEGIN;",
  "--   DROP FUNCTION tenant_guard.cmd(uuid);",
  "--   COMMIT;",
].join("\n");

describe("AL-2671 lane A3: migration gate hardening (Down ownership)", () => {
  it("N5: a forward DROP FUNCTION clears the recorded owner, so a function re-created under tenant_guard does not keep postgres's", () => {
    const dir = makeMigrationsDir({
      "20261024150000_helper.sql":
        "BEGIN;\nCREATE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;\nCOMMIT;",
      "20261025150000_recreate.sql": ROLE_OWNED_RECREATE,
      "20261026150000_later.sql": `${UNBRACKETED_DOWN_DROP}\nBEGIN;\nSELECT 1;\nCOMMIT;`,
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "20261026150000_later.sql",
        kind: "DROP FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      }),
    ]);
  });

  it("keeps quoted commas, parentheses and doubled quotes inside function lists", () => {
    const names = [
      'tenant_guard."a,b"(uuid)',
      'tenant_guard."q""("()',
      "tenant_guard.c()",
    ];

    const sql = `DROP FUNCTION ${names.join(", ")};`;
    expect(
      findDownOwnershipViolations(sql, { isRollbackFile: true }).map(
        (v) => v.fn,
      ),
    ).toEqual(names);
  });

  it.each(["ROLLBACK;", "ROLLBACK TO s; COMMIT;"])(
    "restores forward ownership after %s",
    (end) => {
      const dir = makeMigrationsDir({
        "20261024150000_helper.sql":
          "ALTER FUNCTION tenant_guard.cmd(uuid) OWNER TO tenant_guard;",
        "20261025150000_replace.sql": [
          "BEGIN; SAVEPOINT s; DROP FUNCTION tenant_guard.cmd(uuid);",
          end,
          "CREATE OR REPLACE FUNCTION tenant_guard.cmd(p uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL $$;",
          UNBRACKETED_DOWN_DROP,
        ].join("\n"),
      });

      expect(
        verifyDownSqlOwnership({
          migrationsDir: dir,
          error: () => {},
        }).violations,
      ).toMatchObject([{ fn: "tenant_guard.cmd(uuid)" }]);
    },
  );

  it("item 10: an inline Down is judged against the owners right after its own Up, not at the end of the chain", () => {
    const dir = makeMigrationsDir({
      "20261024150000_cmd.sql": [
        UNBRACKETED_DOWN_DROP,
        "BEGIN;",
        "CREATE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        "ALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO tenant_guard;",
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "COMMIT;",
      ].join("\n"),
      "20261025150000_hand_back.sql":
        "BEGIN;\nALTER FUNCTION tenant_guard.cmd(UUID) OWNER TO postgres;\nCOMMIT;",
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "20261024150000_cmd.sql",
        kind: "DROP FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      }),
    ]);
  });

  it("judges a rollback file by the owners around its own migration, also after a later one drops the helper", () => {
    const createHelper =
      "CREATE FUNCTION tenant_guard.helper(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;";

    const createCommand = [
      "SET LOCAL ROLE tenant_guard;",
      "CREATE FUNCTION tenant_guard.cmd(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
      "RESET ROLE;",
    ];

    const dir = makeMigrationsDir({
      "20270401010000_helper.sql": [
        "BEGIN;",
        createHelper,
        ...createCommand,
        "COMMIT;",
      ].join("\n"),
      "rollback_20270401010000_helper.sql": [
        "BEGIN;",
        "DROP FUNCTION tenant_guard.helper(uuid);",
        "DROP FUNCTION tenant_guard.cmd(uuid);",
        "COMMIT;",
      ].join("\n"),
      "20270402010000_without_helper.sql":
        "BEGIN;\nDROP FUNCTION tenant_guard.helper(uuid);\nCOMMIT;",
      "rollback_20270402010000_without_helper.sql": [
        "BEGIN;",
        createHelper,
        "ALTER FUNCTION tenant_guard.helper(uuid) OWNER TO postgres;",
        "REVOKE ALL ON FUNCTION tenant_guard.cmd(uuid) FROM PUBLIC;",
        "COMMIT;",
      ].join("\n"),
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.violations).toHaveLength(2);
    expect(result.violations).toMatchObject([
      {
        file: "rollback_20270401010000_helper.sql",
        kind: "DROP FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      },
      {
        file: "rollback_20270402010000_without_helper.sql",
        kind: "REVOKE ON FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      },
    ]);
  });

  it("restores both the guard role and its line when a rollback undoes SET or RESET", () => {
    const fn = "tenant_guard.end_data_import(uuid,uuid,uuid,text)";
    const revoke = `REVOKE EXECUTE ON FUNCTION ${fn} FROM authenticated;`;
    const guard = "SET LOCAL ROLE tenant_guard;";
    const reset = "RESET ROLE;";

    const afterRollback = (...body: string[]) =>
      findDownOwnershipViolations(["BEGIN;", ...body, "COMMIT;"].join("\n"), {
        isRollbackFile: true,
        owners: new Map([[fn, "tenant_guard"]]),
      });

    expect(
      afterRollback(
        "SAVEPOINT s;",
        guard,
        "ROLLBACK TO SAVEPOINT s;",
        revoke,
        reset,
      ),
    ).toMatchObject([{ kind: "REVOKE ON FUNCTION", fn, line: 5 }]);
    expect(
      afterRollback(
        guard,
        "SAVEPOINT s;",
        reset,
        "ROLLBACK TO s;",
        revoke,
        reset,
      ),
    ).toEqual([]);
    expect(
      afterRollback(
        guard,
        "SAVEPOINT s;",
        reset,
        guard,
        "ROLLBACK TO s;",
        revoke,
      ),
    ).toMatchObject([{ kind: "UNBALANCED_ROLE", line: 2 }]);
  });

  describe("a rollback file is judged by what its own statements did so far", () => {
    const HELPER =
      "CREATE FUNCTION tenant_guard.h(p UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;";

    const OVERLOAD =
      "CREATE FUNCTION tenant_guard.h(p UUID, q TEXT) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;";

    const DROP = "DROP FUNCTION tenant_guard.h(uuid);";
    const REVOKE = "REVOKE ALL ON FUNCTION tenant_guard.h(uuid) FROM PUBLIC;";

    const owner = (name: string) =>
      `ALTER FUNCTION tenant_guard.h(uuid) OWNER TO ${name};`;

    const asGuard = (...statements: readonly string[]) => [
      "SET LOCAL ROLE tenant_guard;",
      ...statements,
      "RESET ROLE;",
    ];

    const cases: readonly {
      readonly name: string;
      readonly before: readonly string[];
      readonly change: readonly string[];
      readonly rollback: readonly string[];
      readonly refused: readonly string[];
    }[] = [
      {
        name: "A: restores a dropped helper as the guard's",
        before: [HELPER],
        change: [DROP],
        rollback: [...asGuard(HELPER), REVOKE],
        refused: ["REVOKE ON FUNCTION tenant_guard.h(uuid)"],
      },
      {
        name: "B: restores it and hands it to the guard",
        before: [HELPER],
        change: [DROP],
        rollback: [HELPER, owner("tenant_guard"), REVOKE],
        refused: ["REVOKE ON FUNCTION tenant_guard.h(uuid)"],
      },
      {
        name: "C: gives back what the migration took from the guard",
        before: asGuard(HELPER),
        change: [owner("postgres")],
        rollback: [REVOKE, owner("tenant_guard"), REVOKE],
        refused: ["REVOKE ON FUNCTION tenant_guard.h(uuid)"],
      },
      {
        name: "takes from the guard outside its role what the migration gave to it",
        before: [HELPER],
        change: [owner("tenant_guard")],
        rollback: [owner("postgres"), REVOKE],
        refused: ["ALTER FUNCTION tenant_guard.h(uuid)"],
      },
      {
        name: "swaps an overload back outside the role",
        before: [HELPER],
        change: [DROP, ...asGuard(OVERLOAD)],
        rollback: ["DROP FUNCTION tenant_guard.h(uuid, text);", HELPER, REVOKE],
        refused: ["DROP FUNCTION tenant_guard.h(uuid,text)"],
      },
      {
        name: "undoes a helper that was made again as the guard's, in the right roles",
        before: [HELPER],
        change: [DROP, ...asGuard(HELPER)],
        rollback: [...asGuard(DROP), HELPER, REVOKE],
        refused: [],
      },
      {
        name: "drops outside the role what was made again as the guard's",
        before: [HELPER],
        change: [DROP, ...asGuard(HELPER)],
        rollback: [DROP, HELPER, REVOKE],
        refused: ["DROP FUNCTION tenant_guard.h(uuid)"],
      },
      {
        name: "takes back to a savepoint what it had restored",
        before: asGuard(HELPER),
        change: asGuard(DROP),
        rollback: [
          "SAVEPOINT s;",
          HELPER,
          REVOKE,
          "ROLLBACK TO SAVEPOINT s;",
          ...asGuard(HELPER),
          REVOKE,
        ],
        refused: ["REVOKE ON FUNCTION tenant_guard.h(uuid)"],
      },
    ];

    it.each(cases)("$name", ({ before, change, rollback, refused }) => {
      const inTransaction = (statements: readonly string[]) =>
        ["BEGIN;", ...statements, "COMMIT;"].join("\n");

      const { violations } = verifyDownSqlOwnership({
        migrationsDir: makeMigrationsDir({
          "20270401010000_before.sql": inTransaction(before),
          "20270402010000_change.sql": inTransaction(change),
          "rollback_20270402010000_change.sql": inTransaction(rollback),
        }),
        log: () => {},
        error: () => {},
      });

      expect(violations.map(({ kind, fn }) => `${kind} ${fn}`)).toEqual(
        refused,
      );
    });
  });

  it('item 8: folds only unquoted identifier parts, so tenant_guard."F" and tenant_guard.f keep separate owners', () => {
    const dir = makeMigrationsDir({
      "20261024150000_quoted.sql": [
        "BEGIN;",
        'CREATE FUNCTION tenant_guard."F"(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;',
        "GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;",
        'ALTER FUNCTION tenant_guard."F"(UUID) OWNER TO tenant_guard;',
        "REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;",
        "CREATE FUNCTION tenant_guard.f(p_id UUID) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;",
        "COMMIT;",
      ].join("\n"),
      "20261025150000_later.sql": [
        "-- Down:",
        "--   BEGIN;",
        '--   DROP FUNCTION tenant_guard."F"(uuid);',
        "--   DROP FUNCTION tenant_guard.f(uuid);",
        "--   COMMIT;",
        "BEGIN;",
        "SELECT 1;",
        "COMMIT;",
      ].join("\n"),
    });

    const result = verifyDownSqlOwnership({
      migrationsDir: dir,
      error: () => {},
    });

    expect(result.violations).toEqual([
      expect.objectContaining({
        file: "20261025150000_later.sql",
        kind: "DROP FUNCTION",
        fn: 'tenant_guard."F"(uuid)',
      }),
    ]);
  });

  it("item 9: a blank line inside a Down block does not end the scan; the next forward statement does", () => {
    const sql = [
      "-- Down:",
      "",
      "--   BEGIN;",
      "--   DROP FUNCTION tenant_guard.foo(uuid);",
      "",
      "--   DROP FUNCTION tenant_guard.bar(uuid);",
      "--   COMMIT;",
      "",
      "BEGIN;",
      "DROP FUNCTION tenant_guard.forward_only(uuid);",
      "COMMIT;",
    ].join("\n");

    expect(
      findDownOwnershipViolations(sql, {
        file: "20270199010000_blank.sql",
        isRollbackFile: false,
      }).map((v) => [v.kind, v.fn, v.line]),
    ).toEqual([
      ["DROP FUNCTION", "tenant_guard.foo(uuid)", 4],
      ["DROP FUNCTION", "tenant_guard.bar(uuid)", 6],
    ]);
  });
});

describe("AL-3702: functions replaced from their own text", () => {
  const patch = (body: string, target = "tenant_guard.cmd(uuid)") =>
    [
      "BEGIN;",
      "DO $patch$",
      "DECLARE change record; definition text;",
      "BEGIN",
      ` FOR change IN SELECT * FROM (VALUES ('${target}',$old$a$old$,$new$b$new$)) v(target,old_text,new_text) LOOP`,
      "   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);",
      body,
      " END LOOP;",
      "END $patch$;",
      "COMMIT;",
    ].join("\n");

  const REPLACED =
    "   EXECUTE replace(definition,change.old_text,change.new_text);";

  it("flags a replacement that doesn't become the owner", () => {
    expect(
      findPatchedOwnershipViolations(patch(REPLACED), {
        file: "rollback_20270357366510_patch.sql",
      }),
    ).toEqual([
      expect.objectContaining({
        file: "rollback_20270357366510_patch.sql",
        line: 2,
        kind: "REPLACE FUNCTION",
        fn: "tenant_guard.cmd(uuid)",
      }),
    ]);
  });

  it("doesn't take a comment for the change of role", () => {
    expect(
      findPatchedOwnershipViolations(
        patch(`   -- SET LOCAL ROLE tenant_guard;\n${REPLACED}`),
      ),
    ).toHaveLength(1);
  });

  it("flags a replacement after the role was given back", () => {
    expect(
      findPatchedOwnershipViolations(
        `SET LOCAL ROLE tenant_guard;\nRESET ROLE;\n${patch(REPLACED)}`,
      ),
    ).toHaveLength(1);
  });

  it.each([
    [
      "after an inner reset",
      `SET LOCAL ROLE tenant_guard; RESET ROLE; ${REPLACED}`,
    ],
    ["before the switch", `${REPLACED} SET LOCAL ROLE tenant_guard;`],
    [
      "after a different role",
      `SET LOCAL ROLE tenant_guard; SET LOCAL ROLE postgres; ${REPLACED}`,
    ],
    [
      "after a guarded execution",
      `SET LOCAL ROLE tenant_guard; ${REPLACED} RESET ROLE; ${REPLACED}`,
    ],
    [
      "after a quoted role change",
      `PERFORM 'SET LOCAL ROLE tenant_guard;'; ${REPLACED}`,
    ],
    ["after a block comment", `/* SET LOCAL ROLE tenant_guard; */ ${REPLACED}`],
    [
      "after a false branch",
      `IF false THEN SET LOCAL ROLE tenant_guard; END IF; ${REPLACED}`,
    ],
    [
      "after a switch for another schema",
      `IF starts_with(change.target,'private.') THEN SET LOCAL ROLE tenant_guard; END IF; ${REPLACED}`,
    ],
  ])("flags a replacement %s", (_when, body) => {
    expect(findPatchedOwnershipViolations(patch(body))).toHaveLength(1);
  });

  it.each(["COMMIT", "ROLLBACK"])("forgets the local role after %s", (end) => {
    expect(
      findPatchedOwnershipViolations(
        `BEGIN; SET LOCAL ROLE tenant_guard; ${end};\n${patch(REPLACED)}`,
      ),
    ).toHaveLength(1);
  });

  it("holds each overload to its own owner", () => {
    expect(
      findPatchedOwnershipViolations(
        patch(REPLACED, "tenant_guard.cmd(uuid, text)"),
        { postgresOwnedFunctions: new Set(["tenant_guard.cmd(uuid)"]) },
      ),
    ).toHaveLength(1);
  });

  it("recognizes the role switch for a guard target in a mixed loop", () => {
    const guarded =
      "IF starts_with(change.target,'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;";

    expect(
      findPatchedOwnershipViolations(
        patch(`${guarded} ${REPLACED} RESET ROLE;`),
      ),
    ).toEqual([]);
  });

  it("checks the guard loop separately from an earlier private replacement", () => {
    const together = (body: string) =>
      patch(body).replace(
        " FOR change",
        [
          " definition:=pg_catalog.pg_get_functiondef('private.first(uuid)'::regprocedure);",
          " EXECUTE overlay(definition placing 'new' FROM 1 FOR 3);",
          " FOR change",
        ].join("\n"),
      );

    const guarded = together(
      `SET LOCAL ROLE tenant_guard; ${REPLACED} RESET ROLE;`,
    );

    expect(findPatchedOwnershipViolations(guarded)).toEqual([]);
    expect(findPatchedOwnershipViolations(together(REPLACED))).toHaveLength(1);
  });

  it.each([
    [
      "inside the block",
      patch(`   SET LOCAL ROLE tenant_guard;\n${REPLACED}\n   RESET ROLE;`),
    ],
    [
      "around the block",
      `SET LOCAL ROLE tenant_guard;\n${patch(REPLACED)}\nRESET ROLE;`,
    ],
    [
      "never, for a function of another schema",
      patch(REPLACED, "private.cmd(uuid)"),
    ],
  ])("passes when the role changes %s", (_when, sql) => {
    expect(findPatchedOwnershipViolations(sql)).toEqual([]);
  });

  it("passes for a function that postgres owns", () => {
    expect(
      findPatchedOwnershipViolations(patch(REPLACED), {
        postgresOwnedFunctions: new Set(["tenant_guard.cmd(uuid)"]),
      }),
    ).toEqual([]);
  });

  it("compares the normalized argument types of a postgres-owned function", () => {
    expect(
      findPatchedOwnershipViolations(
        patch(REPLACED, "tenant_guard.cmd(uuid, text)"),
        { postgresOwnedFunctions: new Set(["tenant_guard.cmd(uuid,text)"]) },
      ),
    ).toEqual([]);
  });
});
