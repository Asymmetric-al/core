import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import {
  readRequiredRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const VERSION = "20270335010000";
const NAME = `${VERSION}_al2671_r38a_public_paths_and_update_zone.sql`;

const read = (file: string) =>
  readFileSync(file, "utf-8").replaceAll("\r\n", "\n");

const forwardText = () => read(`supabase/migrations/${NAME}`);
const rollbackText = () => read(`supabase/migrations/rollback_${NAME}`);

type Edit = readonly [from: string, to: string];

const REPLACED: {
  signature: string;
  name: string;
  source: string;
  edits: readonly Edit[];
}[] = [
  {
    signature: "private.normalize_site_page_path(text)",
    name: "private.normalize_site_page_path",
    source: "_wp7_4e_2_site_reads",
    edits: [
      [
        "IF v_first = 'give' AND pg_catalog.cardinality(v_segments) > 1 THEN",
        "IF v_first IN ('give', 'missionaries') AND pg_catalog.cardinality(v_segments) > 1 THEN",
      ],
      [" 'missionaries', 'missionary',", " 'missionary',"],
    ],
  },
  {
    signature: "private.extract_core_links_from_body(uuid,jsonb)",
    name: "private.extract_core_links_from_body",
    source: "_wp7_restriction_rescreen_linear",
    edits: [
      [
        "NOT IN ('workers', 'missionaries', 'funds', 'projects', 'care')",
        "NOT IN ('workers', 'funds', 'projects', 'care')",
      ],
    ],
  },
  {
    signature: "public.read_public_worker_frame(text,text,uuid)",
    name: "public.read_public_worker_frame",
    source: "_wp7_4f_public_media",
    edits: [
      [
        "'created_at', u.created_at\n",
        "'created_at', u.created_at,\n                      'time_zone', t.default_timezone\n",
      ],
      [
        "AND m.id = r.ministry_assignment_id\n",
        "AND m.id = r.ministry_assignment_id\n    JOIN public.tenants AS t\n      ON t.id = m.tenant_id\n",
      ],
    ],
  },
];

const statement = (text: string, name: string) =>
  readText(
    new RegExp(
      `^CREATE (?:OR REPLACE )?FUNCTION ${name.replace(".", "\\.")}\\([\\s\\S]*?\\n\\$\\$;$`,
      "m",
    ).exec(text)?.[0],
  ).replace(/^CREATE FUNCTION /, "CREATE OR REPLACE FUNCTION ");

function applied(text: string, edits: readonly Edit[]) {
  let body = text;

  for (const [from, to] of edits) {
    expect(body.split(from), from).toHaveLength(2);
    body = body.replace(from, () => to);
  }

  return body;
}

const statementsOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => !line.startsWith("--"))
    .join("\n");

describe("the files that free /missionaries and give updates a time zone", () => {
  it.each(REPLACED)(
    "$name differs from the text it replaces only in the intended lines, and the rollback holds that text word for word",
    ({ name, source, edits }) => {
      const original = statement(read(migration(source)), name);

      expect(statement(forwardText(), name)).toBe(applied(original, edits));
      expect(statement(rollbackText(), name)).toBe(original);
    },
  );

  it.each([
    ["the migration", forwardText],
    ["the rollback", rollbackText],
  ])(
    "%s is one transaction under a five-second lock timeout that replaces these three functions and does nothing else",
    (_label, text) => {
      let rest = statementsOf(text());

      for (const { name } of REPLACED) {
        rest = rest.replace(statement(text(), name), "");
      }

      expect(rest.split("\n").filter(Boolean)).toEqual([
        "BEGIN;",
        "SET LOCAL lock_timeout = '5s';",
        "COMMIT;",
      ]);
    },
  );
});

describe.skipIf(!ADMIN_URL)(
  "the migration, its check and its rollback on the real database (rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
    });

    beforeEach(async () => {
      await db.query("savepoint each_case");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_case");
    });

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    const run = (text: string) =>
      db.query(text.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

    const catalog = async () =>
      readRows(
        (
          await db.query(
            `select p.oid::regprocedure::text as signature,
                    pg_catalog.pg_get_functiondef(p.oid) as definition,
                    pg_catalog.pg_get_userbyid(p.proowner) as owner,
                    p.proacl::text as acl,
                    p.provolatile as volatility,
                    p.proparallel as parallel,
                    p.prosecdef as definer
               from pg_catalog.pg_proc as p
              where p.oid = any($1::regprocedure[])
              order by 1`,
            [REPLACED.map(({ signature }) => signature)],
          )
        ).rows,
      );

    const committed = async () => {
      const check = /^-- Check begins\n([\s\S]*?)^-- Check ends$/m.exec(
        forwardText(),
      )?.[1];

      return readRequiredRow(
        (
          await db.query<{ committed: boolean | null }>(
            readText(check).replaceAll(/^-- {0,3}/gm, ""),
          )
        ).rows[0],
      ).committed;
    };

    it("the check answers false, true, false, true around up, down and up again; the rollback restores each original definition, owner and grant; and a second up equals the first", async () => {
      await run(rollbackText());
      const before = await catalog();
      expect(before).toHaveLength(REPLACED.length);
      await expect(committed()).resolves.toBe(false);

      for (const { name, source } of REPLACED) {
        await db.query(statement(read(migration(source)), name));
      }

      await expect(catalog()).resolves.toEqual(before);

      await run(forwardText());
      const first = await catalog();
      await expect(committed()).resolves.toBe(true);

      const marks = (rows: typeof first) =>
        rows.map(({ definition: _definition, ...kept }) => kept);

      expect(marks(first)).toEqual(marks(before));

      await run(rollbackText());
      await expect(catalog()).resolves.toEqual(before);
      await expect(committed()).resolves.toBe(false);

      await run(forwardText());
      await expect(catalog()).resolves.toEqual(first);
      await expect(committed()).resolves.toBe(true);
    });
  },
);
