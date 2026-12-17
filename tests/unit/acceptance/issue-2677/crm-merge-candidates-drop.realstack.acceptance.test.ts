import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  migration,
  read,
} from "../issue-2675/harness";

const DROP = read(migration("_drop_crm_merge_candidates"));
const BODY = DROP.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

test("is one migration that drops the table and nothing else", () => {
  expect(DROP).toMatch(/^BEGIN;$/m);
  expect(DROP).toMatch(/^COMMIT;$/m);
  expect(DROP).toMatch(/SET LOCAL lock_timeout = '5s';/);
  expect(
    DROP.split("\n")
      .filter((line) => /^\s*DROP\b/i.test(line))
      .map((line) => line.trim()),
  ).toEqual(["DROP TABLE public.crm_merge_candidates;"]);
  expect(
    DROP.split("\n").filter(
      (line) => !line.trimStart().startsWith("--") && /\bCASCADE\b/i.test(line),
    ),
  ).toEqual([]);
  expect(DROP).toMatch(/superseded for this one table by\s+-- decision D-14/);
  expect(DROP).toMatch(
    /^DROP TABLE public\.crm_merge_candidates;\n+NOTIFY pgrst, 'reload schema';\n+COMMIT;$/m,
  );
});

test("names the build that must be live before it applies, and the one it breaks", () => {
  const header = DROP.split("\n")
    .filter((line) => line.startsWith("--"))
    .map((line) => line.replace(/^--\s?/, ""))
    .join(" ")
    .replaceAll(/\s+/g, " ");

  expect(header).toContain(
    "Precondition: the application build live when this migration applies must contain part 2a's read move, commit e4b7f1765 or later",
  );
  expect(header).toContain(
    "Build c2c8e9173 still reads this table in CRM donor detail and answers 500 once it is gone",
  );
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("crm_merge_candidates is retired", () => {
  let db: Client;
  const notices: string[] = [];

  beforeEach(async () => {
    notices.length = 0;
    db = new Client({ connectionString: ADMIN_URL });
    db.on("notice", (notice) => {
      notices.push(notice.message ?? "");
    });
    await db.connect();
    await db.query("begin");
  });

  afterEach(async () => {
    await db.query("rollback");
    await db.end();
  });

  it("is gone from the migrated chain, and CRM detail's table stays", async () => {
    const { rows } = await db.query(
      "select to_regclass('public.crm_merge_candidates')::text as retired, to_regclass('public.donor_merge_candidates')::text as kept",
    );

    expect(rows).toEqual([{ retired: null, kept: "donor_merge_candidates" }]);
  });

  async function attempt() {
    await db.query("savepoint drop_attempt");

    try {
      await db.query(BODY);
      await db.query("release savepoint drop_attempt");

      return { code: null, message: "" };
    } catch (error) {
      await db.query("rollback to savepoint drop_attempt");

      if (!isRecord(error)) {
        throw error;
      }

      return { code: error.code ?? "?", message: error.message ?? "" };
    }
  }

  it("refuses while a function, a view or a policy still names the table, and reports the rows it drops", async () => {
    const suffix = randomUUID().replaceAll("-", "");
    await db.query(
      "create table public.crm_merge_candidates (id integer); insert into public.crm_merge_candidates values (1), (2), (3)",
    );
    const reader = `public.wp4a2b_reader_${suffix}`;
    const view = `public.wp4a2b_view_${suffix}`;
    const guarded = `public.wp4a2b_guarded_${suffix}`;

    for (const [name, sql, drop] of [
      [
        `function ${reader}()`,
        `create function ${reader}() returns bigint language plpgsql as $f$ begin return (select count(*) from public.crm_merge_candidates); end $f$`,
        `drop function ${reader}()`,
      ],
      [
        `view ${view}`,
        `create view ${view} as select id from public.crm_merge_candidates`,
        `drop view ${view}`,
      ],
      [
        `policy wp4a2b_policy on ${guarded}`,
        `create table ${guarded} (id integer); create policy wp4a2b_policy on ${guarded} using (exists (select 1 from public.crm_merge_candidates))`,
        `drop table ${guarded}`,
      ],
    ] as const) {
      await db.query(sql);
      const refused = await attempt();
      expect(refused.code, name).toBe("2BP01");
      expect(refused.message, name).toContain(name);
      await db.query(drop);
    }

    await expect(attempt()).resolves.toEqual({ code: null, message: "" });
    expect(notices).toContain("crm_merge_candidates: dropping 3 row(s)");

    const { rows } = await db.query(
      "select to_regclass('public.crm_merge_candidates') as retired",
    );

    expect(rows).toEqual([{ retired: null }]);
  });

  it("refuses on any mention of the table in a function's raw text, comments and literals included", async () => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
    await db.query("create table public.crm_merge_candidates (id integer)");

    for (const [variant, body] of [
      [
        "comments",
        `-- once read public.crm_merge_candidates
         /* and crm_merge_candidates
            over two lines */
         return 1;`,
      ],
      [
        "dashes_in_literal",
        `perform 'a -- b'; return (select count(*)::integer from public.crm_merge_candidates);`,
      ],
      [
        "dashes_in_dollar_literal",
        `perform $q$ -- $q$; return (select count(*)::integer from public.crm_merge_candidates);`,
      ],
      [
        "block_opened_in_line_comment",
        `-- see /* the old notes
         return (select count(*)::integer from public.crm_merge_candidates);
         -- */`,
      ],
    ] as const) {
      const name = `public.wp4a2b_${variant}_${suffix}`;
      await db.query(
        `create function ${name}() returns integer language plpgsql as $f$
         begin
           ${body}
         end $f$`,
      );
      const refused = await attempt();
      expect(refused.code, variant).toBe("2BP01");
      expect(refused.message, variant).toContain(`function ${name}()`);
      await db.query(`drop function ${name}()`);
    }

    const longer = `public.wp4a2b_longer_${suffix}`;
    await db.query(
      `create function ${longer}() returns integer language plpgsql as $f$
       begin
         return (select count(*)::integer from public.crm_merge_candidates_archive);
       end $f$`,
    );
    await expect(attempt()).resolves.toEqual({ code: null, message: "" });
  });
});
