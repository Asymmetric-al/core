import { afterEach, assert, describe, expect, it } from "vitest";

import {
  DONORS,
  kinds,
  migrationsRepo,
  removeTempDirs,
  verifyNew,
} from "./support/migration-lock-fixtures";
import { findLockHazards } from "../../../scripts/lib/migration-locks.mjs";
import {
  findDestructiveStatements,
  verifyMigrationExpandOnly,
} from "../../../scripts/verify/migration-expand-only.mjs";

afterEach(removeTempDirs);

const index = "CREATE INDEX city ON public.donors (email);";

const add =
  "ALTER TABLE public.donors ADD CONSTRAINT nn CHECK (email IS NOT NULL) NOT VALID;";

const validate = "ALTER TABLE public.donors VALIDATE CONSTRAINT nn;";
const enforce = "ALTER TABLE public.donors ALTER COLUMN email SET NOT NULL;";
const scan = [["SET_NOT_NULL_SCANS", DONORS]];
const update = [["UPDATE_IN_MIGRATION", DONORS]];

describe("migration statement boundaries", () => {
  it.each(["amount$usd$", "amount$$", "café$usd$"])(
    "keeps %s in one identifier",
    (alias) => {
      const sql = `SELECT 1 AS ${alias};\n${index}\nDROP TABLE public.legacy;\nSELECT 2 AS ${alias};`;
      expect(findLockHazards(sql)).toMatchObject([
        { kind: "INDEX_NOT_CONCURRENT", line: 2 },
      ]);
      expect(findDestructiveStatements(sql)).toMatchObject([
        { kind: "DROP_TABLE", line: 3 },
      ]);
    },
  );

  it.each(["case", "end", "case /* alias */"])(
    "ends an atomic body after AS %s",
    (alias) => {
      const sql = `CREATE FUNCTION public.a() RETURNS integer LANGUAGE sql
BEGIN ATOMIC
  SELECT CASE WHEN true THEN CASE WHEN false THEN 2 ELSE 1 END ELSE 3 END AS ${alias};
  UPDATE public.donors SET email = email;
  SELECT 1;
END;
DROP TABLE public.legacy;
${index}`;

      expect(findDestructiveStatements(sql)).toMatchObject([
        { kind: "DROP_TABLE", line: 7 },
      ]);
      expect(findLockHazards(sql)).toMatchObject([
        { kind: "INDEX_NOT_CONCURRENT", line: 8 },
      ]);
    },
  );

  it("still masks genuine dollar quotes and does not treat an END alias as a terminator", () => {
    expect(
      kinds(`SELECT $msg$${index}$msg$, $$${index}$$;
CREATE FUNCTION public.a() RETURNS integer LANGUAGE sql BEGIN ATOMIC SELECT 1 AS end; UPDATE public.donors SET email = email; SELECT 1; END;`),
    ).toEqual([]);
  });

  it.each([
    ["UPDATE public.donors SET id = id", "UPDATE_IN_MIGRATION"],
    ["DELETE FROM public.donors", "DELETE_IN_MIGRATION"],
    [
      "INSERT INTO public.donors(id) SELECT id FROM public.parties",
      "INSERT_IN_MIGRATION",
    ],
  ])("retains the modifying CTE before MERGE: %s", (write, kind) => {
    const sql = `WITH changed AS (\n  ${write} RETURNING id)
MERGE INTO public.funds f USING changed c ON f.id = c.id WHEN MATCHED THEN DO NOTHING;`;

    expect(findLockHazards(sql)).toMatchObject([
      { kind, line: 2, table: DONORS },
    ]);
  });

  it("counts MERGE action clauses only once and in source order after CTE writes", () => {
    expect(
      kinds(`WITH changed AS (DELETE FROM public.parties RETURNING id)
MERGE INTO public.donors d USING changed c ON d.id = c.id
WHEN MATCHED AND d.email IS NULL THEN DELETE
WHEN MATCHED THEN UPDATE SET email = NULL
WHEN NOT MATCHED THEN INSERT (id) VALUES (c.id);`),
    ).toEqual([
      ["DELETE_IN_MIGRATION", "public.parties"],
      ["MERGE_IN_MIGRATION", DONORS],
    ]);
  });
});

describe("proof of a fresh relation or validated check", () => {
  const childKey =
    "ALTER TABLE public.small_child ADD CONSTRAINT child_fk FOREIGN KEY (donor_id) REFERENCES public.donors(id);";

  it("does not exempt a possibly populated child", () => {
    expect(
      kinds(
        `CREATE TABLE IF NOT EXISTS public.small_child (donor_id uuid); ${childKey}`,
      ),
    ).toEqual([["CONSTRAINT_VALIDATES_IN_PLACE", DONORS]]);
    expect(
      kinds(`CREATE TABLE public.small_child (donor_id uuid); ${childKey}`),
    ).toEqual([]);
  });

  it.each([
    [
      "a skipped branch",
      `DO $$ BEGIN IF false THEN ${add} ${validate} END IF; END $$;`,
    ],
    [
      "a conditional validation",
      `${add} DO $$ BEGIN IF false THEN ${validate} END IF; END $$;`,
    ],
    [
      "a loop",
      `${add} DO $$ BEGIN WHILE false LOOP ${validate} END LOOP; END $$;`,
    ],
    [
      "an exception handler",
      `${add} DO $$ BEGIN NULL; EXCEPTION WHEN OTHERS THEN ${validate} END $$;`,
    ],
    [
      "a potentially skipped function",
      `${add} CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$BEGIN ${validate} END$$; SELECT f() WHERE false;`,
    ],
    [
      "a different relation in a DO block",
      `SET search_path = archive, public; DO $$ BEGIN ${add.replace("public.", "")} ${validate.replace("public.", "")} END $$;`,
    ],
    [
      "a temporary relation",
      `CREATE TEMP TABLE donors(email text); ${add.replace("public.", "")} ${validate.replace("public.", "")}`,
    ],
    [
      "an explicitly qualified temporary relation",
      `CREATE TABLE pg_temp.donors(email text); ${add.replace("public.", "")} ${validate.replace("public.", "")}`,
    ],
    [
      "a block exited before the validation",
      `${add} DO $$ <<done>> BEGIN EXIT done; ${validate} END done $$;`,
    ],
    [
      "a changed search path",
      `SET search_path TO archive, public; ${add.replace("public.", "")} ${validate.replace("public.", "")}`,
    ],
    [
      "a replacement column",
      `${add} ${validate} ALTER TABLE public.donors DROP email, ADD email text DEFAULT '';`,
    ],
    [
      "a renamed column",
      `${add} ${validate} ALTER TABLE public.donors RENAME COLUMN email TO old_email; ALTER TABLE public.donors ADD email text;`,
    ],
    [
      "a previously removed table",
      `${add} ${validate} DROP TABLE public.donors; ALTER TABLE public.replacement RENAME TO donors;`,
    ],
    [
      "a validation rolled back in a transaction",
      `${add} BEGIN; ${validate} ROLLBACK;`,
    ],
    [
      "an aborted validation",
      `${add} START TRANSACTION; ${validate} ABORT WORK;`,
    ],
    [
      "a savepoint rollback",
      `${add} BEGIN; SAVEPOINT a; ${validate} ROLLBACK TO SAVEPOINT a; COMMIT;`,
    ],
    [
      "a chained rollback",
      `${add} BEGIN; COMMIT AND CHAIN; ${validate} ROLLBACK;`,
    ],
  ])("rejects evidence from %s", (_case, sql) => {
    expect(kinds(`${sql} ${enforce}`)).toEqual(scan);
  });

  it.each([
    `DO $$ BEGIN ${add} ${validate} END $$;`,
    `${add} BEGIN; ${validate} COMMIT;`,
    `${add} BEGIN; SAVEPOINT a; ${validate} RELEASE SAVEPOINT a; END;`,
    `${add} ${validate} BEGIN; ALTER TABLE public.donors DROP CONSTRAINT nn; ROLLBACK;`,
    `${add} ${validate} ALTER TABLE public.donors DROP COLUMN IF EXISTS city;`,
    `${add} ${validate} BEGIN; SAVEPOINT a; ALTER TABLE public.donors DROP CONSTRAINT nn; ROLLBACK TO a; COMMIT;`,
  ])("keeps surviving evidence after %s", (sql) => {
    expect(kinds(`${sql} ${enforce}`)).toEqual([]);
  });

  it("invalidates a proof on a possible drop even when validation is conditional", () => {
    expect(
      kinds(
        `${add} ${validate} DO $$ BEGIN IF true THEN ALTER TABLE public.donors DROP CONSTRAINT nn; END IF; END $$; ${enforce}`,
      ),
    ).toEqual(scan);
  });

  it("never exports a transaction left open at the end of a replay file", () => {
    const { result } = verifyNew(enforce, {
      "20270101000000_uncommitted.sql": `${add} BEGIN; ${validate}`,
    });

    expect(result.lockViolations).toMatchObject([
      { kind: "SET_NOT_NULL_SCANS" },
    ]);
  });

  it("checks the exact replacement column across files even under an expand exception", () => {
    const { result } = verifyNew(
      `-- EXPAND-EXCEPTION: replace email issue=AL-2671
ALTER TABLE public.donors DROP COLUMN email;
ALTER TABLE public.donors ADD COLUMN email text DEFAULT '';
${enforce}`,
      { "20270101000000_check.sql": add + validate },
    );

    expect(result.violations).toEqual([]);
    expect(result.lockViolations).toMatchObject([
      { kind: "SET_NOT_NULL_SCANS", line: 4 },
    ]);
  });

  it.each([
    "ALTER COLUMN email SET NOT NULL, DROP CONSTRAINT nn",
    "DROP CONSTRAINT IF EXISTS nn, ALTER COLUMN email SET NOT NULL",
  ])("excludes a check dropped anywhere in the command: %s", (actions) => {
    expect(
      kinds(`${add} ${validate} ALTER TABLE public.donors ${actions};`),
    ).toEqual(scan);
  });

  it("uses only surviving proofs already valid before this command", () => {
    expect(
      kinds(
        `${add} ALTER TABLE public.donors VALIDATE CONSTRAINT nn, ALTER email SET NOT NULL;`,
      ),
    ).toEqual(scan);
    expect(
      kinds(
        `${add} ${validate} ${add.replace(" nn ", " other ")} ALTER TABLE public.donors ALTER email SET NOT NULL, DROP CONSTRAINT other;`,
      ),
    ).toEqual([]);
  });

  it("restores relation and function identity on rollback", () => {
    expect(
      kinds(
        `BEGIN; CREATE TABLE public.donors(id integer); ROLLBACK; ${index}`,
      ),
    ).toEqual([["INDEX_NOT_CONCURRENT", DONORS]]);
    expect(
      kinds(`CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$UPDATE public.donors SET id=id$$;
BEGIN; CREATE OR REPLACE FUNCTION f() RETURNS void LANGUAGE sql AS $$SELECT 1$$; ROLLBACK; SELECT f();`),
    ).toEqual(update);
  });
});

describe("same-file overloads", () => {
  it("counts the OUT slots supplied by a SQL procedure call", () => {
    expect(
      kinds(`CREATE PROCEDURE public.touch(OUT n integer) LANGUAGE plpgsql AS $$ BEGIN UPDATE public.donors SET id=id; n := 1; END $$;
CALL public.touch(NULL);`),
    ).toEqual(update);
  });

  it("does not count commas within an array default as extra required inputs", () => {
    expect(
      kinds(`CREATE FUNCTION public.touch(n integer[] DEFAULT ARRAY[1,2]) RETURNS void LANGUAGE sql AS $$UPDATE public.donors SET id=id$$;
SELECT public.touch();`),
    ).toEqual(update);
  });

  const write =
    "CREATE FUNCTION public.backfill(n integer) RETURNS void LANGUAGE sql AS $$UPDATE public.donors SET id=id$$;";

  const safe = (args: string) =>
    `CREATE OR REPLACE FUNCTION public.backfill(${args}) RETURNS void LANGUAGE sql AS $$SELECT 1$$;`;

  it.each(["", "text"])(
    "keeps the integer overload after defining (%s)",
    (args) => {
      expect(
        kinds(`${write} ${safe(args)} SELECT public.backfill(1);`),
      ).toEqual(update);
    },
  );

  it("replaces only the same input signature and handles a different arity", () => {
    expect(
      kinds(`${write} ${safe("n int4")} SELECT public.backfill(1);`),
    ).toEqual([]);
    expect(kinds(`${safe("")} ${write} SELECT public.backfill();`)).toEqual([]);
  });

  it.each(["n integer DEFAULT 1", "VARIADIC n integer[]"])(
    "considers optional arguments for %s",
    (arg) => {
      const call = arg.startsWith("VARIADIC") ? "1, 2" : "";
      expect(
        kinds(
          `${write.replace("n integer", arg)} ${safe("text")} SELECT public.backfill(${call});`,
        ),
      ).toEqual(update);
    },
  );
});

describe("transaction and file boundaries for concurrent work", () => {
  it.each([
    "CREATE INDEX IF NOT EXISTS city ON public.funds(code);",
    "DO $$ BEGIN IF false THEN CREATE INDEX city ON public.funds(code); END IF; END $$;",
    "BEGIN; CREATE INDEX city ON public.funds(code); ROLLBACK;",
    "CREATE INDEX city ON public.funds(code); DROP INDEX public.city; ALTER INDEX public.donor_email RENAME TO city;",
  ])(
    "does not infer the owner of a possibly pre-existing or replaced index from %s",
    (sql) => {
      expect(
        findLockHazards(`${sql} REINDEX INDEX public.city;`),
      ).toMatchObject([{ kind: "REINDEX_NOT_CONCURRENT" }]);
    },
  );

  it.each([
    "REINDEX TABLE CONCURRENTLY public.donors",
    "REINDEX (CONCURRENTLY true) TABLE public.donors",
    "REINDEX INDEX CONCURRENTLY public.city",
  ])("rejects %s inside a transaction only", (reindex) => {
    expect(findLockHazards(`BEGIN;\n${reindex};\nCOMMIT;`)).toMatchObject([
      { kind: "CONCURRENT_INDEX_IN_TRANSACTION", line: 2 },
    ]);
    expect(kinds(`BEGIN; COMMIT; ${reindex};`)).toEqual([]);
    expect(kinds(`BEGIN; ROLLBACK; ${reindex};`)).toEqual([]);
  });

  const first = "CREATE INDEX CONCURRENTLY city ON public.donors(email);";
  const second = "CREATE INDEX CONCURRENTLY code ON public.funds(code);";

  it.each([
    [first, second],
    [second, first],
  ])("checks both build positions after %s", (a, b) => {
    expect(kinds(a + b)).toEqual([["CONCURRENT_INDEX_NOT_ALONE", DONORS]]);
  });

  it("admits only one preceding matching drop", () => {
    const drop = "DROP INDEX CONCURRENTLY IF EXISTS public.city;";
    expect(kinds(drop + first)).toEqual([]);
    expect(kinds(drop + drop + first)).toEqual([
      ["CONCURRENT_INDEX_NOT_ALONE", DONORS],
    ]);
  });

  it("requires an explanation beyond issue keys", () => {
    const header = "-- LOCK-REVIEWED: issue=AL-2671 issue=AL-2672";
    const { result, output } = verifyNew(`${header}\n${index}`);
    expect(result.ok).toBe(false);
    expect(output).toContain("gives no reason");
    expect(verifyNew(`${header} empty until rebuild\n${index}`).result.ok).toBe(
      true,
    );
  });
});

describe("migration order", () => {
  it("never borrows proof from the future", () => {
    const { result } = verifyNew(enforce, {
      "20270401000000_validate.sql": add + validate,
    });

    expect(result.lockViolations).toMatchObject([
      { kind: "SET_NOT_NULL_SCANS" },
    ]);
  });

  it("merges unsorted targets with intervening history and reports only targets", () => {
    const { dir, paths } = migrationsRepo({
      "20270101000000_early.sql": enforce,
      "20270201000000_add.sql": add,
      "20270301000000_history.sql": validate + index,
      "20270401000000_late.sql": enforce,
    });

    const early = paths["20270101000000_early.sql"];
    const added = paths["20270201000000_add.sql"];
    const late = paths["20270401000000_late.sql"];
    assert.isDefined(early);
    assert.isDefined(added);
    assert.isDefined(late);

    const result = verifyMigrationExpandOnly({
      files: [late, added, early],
      repoRoot: dir,
      log: () => {},
      error: () => {},
    });

    expect(result.checkedFiles).toBe(3);
    expect(result.lockViolations).toMatchObject([
      { file: early, kind: "SET_NOT_NULL_SCANS" },
    ]);
  });
});
