import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import {
  readRequiredRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FORWARD = migration("_al2671_link_standing");

const read = (file: string) =>
  readFileSync(file, "utf-8").replaceAll("\r\n", "\n");

const forward = read(FORWARD);

const rollback = read(
  FORWARD.replace(/(\d+_al2671_link_standing\.sql)$/, "rollback_$1"),
);

const REPLACED = [
  {
    name: "public.web_studio_release_standing",
    source: "_al2671_link_advice",
    added: 69,
    removed: 1,
  },
  {
    name: "public.site_pages_withdrawn_for_safety",
    source: "_al2671_restriction_pages",
    added: 3,
    removed: 2,
  },
];

const statement = (text: string, name: string) =>
  readText(
    new RegExp(
      `^CREATE (?:OR REPLACE )?FUNCTION ${name.replace(".", "\\.")}\\([\\s\\S]*?\\n(?:\\$\\$|\\$function\\$);$`,
      "m",
    ).exec(text)?.[0],
  ).replace(/^CREATE FUNCTION /, "CREATE OR REPLACE FUNCTION ");

const linesOnlyIn = (text: string, other: string) => {
  const left = other.split("\n");

  return text.split("\n").filter((line) => {
    const at = left.indexOf(line);

    if (at !== -1) {
      left.splice(at, 1);
    }

    return at === -1;
  });
};

describe("AL-2671 FR-180 and FR-182: the files that make two answers read a page's links", () => {
  it.each(REPLACED)(
    "$name changes only the lines about links, and the rollback holds the text in force word for word",
    ({ name, source, added, removed }) => {
      const original = statement(read(migration(source)), name);
      const next = statement(forward, name);

      expect(statement(rollback, name)).toBe(original);
      expect(linesOnlyIn(next, original)).toHaveLength(added);
      expect(linesOnlyIn(original, next)).toHaveLength(removed);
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
                    pg_catalog.obj_description(p.oid, 'pg_proc') as comment
               from pg_catalog.pg_proc as p
              where p.pronamespace::regnamespace::text || '.' || p.proname = any($1::text[])
              order by 1`,
            [REPLACED.map(({ name }) => name)],
          )
        ).rows,
      );

    const committed = async () => {
      const check = /^-- Check begins\n([\s\S]*?)^-- Check ends$/m.exec(
        forward,
      )?.[1];

      return readRequiredRow(
        (
          await db.query<{ committed: boolean | null }>(
            readText(check).replaceAll(/^-- {0,3}/gm, ""),
          )
        ).rows[0],
      ).committed;
    };

    it("the check answers false, true, false, true around up, down and up again, and signatures, owners and grants never change", async () => {
      const marks = (rows: Awaited<ReturnType<typeof catalog>>) =>
        rows.map(({ signature, owner, acl }) => ({ signature, owner, acl }));

      await run(rollback);
      const before = await catalog();
      expect(before).toHaveLength(REPLACED.length);
      await expect(committed()).resolves.toBe(false);

      await run(forward);
      const first = await catalog();
      expect(marks(first)).toEqual(marks(before));
      expect(first).not.toEqual(before);
      await expect(committed()).resolves.toBe(true);

      await run(rollback);
      await expect(catalog()).resolves.toEqual(before);
      await expect(committed()).resolves.toBe(false);

      await run(forward);
      await expect(catalog()).resolves.toEqual(first);
    });
  },
);
