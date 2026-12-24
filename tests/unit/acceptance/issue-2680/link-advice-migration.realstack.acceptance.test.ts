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

const FORWARD = migration("_al2671_link_advice");

const read = (file: string) =>
  readFileSync(file, "utf-8").replaceAll("\r\n", "\n");

const forwardText = () => read(FORWARD);

const rollbackText = () =>
  read(FORWARD.replace(/(\d+_al2671_link_advice\.sql)$/, "rollback_$1"));

const HELPER = "private.link_opens_giving_list";

type Edit = readonly [from: string, to: string];

const REPLACED: { name: string; source: string; edits: readonly Edit[] }[] = [
  {
    name: "private.normalize_site_page_path",
    source: "_al2671_r38a_public_paths_and_update_zone",
    edits: [
      [
        "'checkout', 'cookies',\n",
        "'checkout',\n       'choose-organization', 'cookies',\n",
      ],
      ["'no-access', 'privacy',", "'no-access', 'operator', 'privacy',"],
    ],
  },
  {
    name: "public.web_studio_release_standing",
    source: "_al2671_release_standing",
    edits: [
      [
        "           ) AS hosts\n",
        `           ) AS hosts,
           EXISTS (
             SELECT 1
               FROM public.site_release_heads AS h
               JOIN public.site_releases AS r
                 ON r.tenant_id = h.tenant_id AND r.id = h.release_id
              WHERE h.tenant_id = p_tenant_id
                AND h.site_id = s.site_id
                AND h.doc_kind = 'page'
                AND h.locale = 'en'
                AND h.path = '/'
                AND h.status = 'live'
                AND private.site_release_servable(
                      r.tenant_id,
                      r.referenced_worker_ids || r.ministry_assignment_id,
                      r.referenced_fund_ids || r.fund_id,
                      r.reach
                    )
           ) AS home_served
`,
      ],
      [
        "           WHEN g.open THEN false\n",
        "           WHEN g.open AND s.home_served THEN false\n           WHEN pg_catalog.strpos(r.body::text, '#') = 0 THEN false\n",
      ],
      [
        `               FROM pg_catalog.unnest('{""}'::text[] || s.hosts) AS n(host)
              WHERE pg_catalog.strpos(
                      r.body::text,
                      pg_catalog.to_jsonb(
                        CASE WHEN n.host = '' THEN '' ELSE 'https://' || n.host END
                          || '/#support-our-ministry'
                      )::text
                    ) > 0
`,
        `               FROM pg_catalog.unnest(ARRAY[
                      'strict $.**.primaryCtaHref',
                      'strict $.**.buttonHref',
                      'strict $.**.url'
                    ]::pg_catalog.jsonpath[]) AS f(field)
              CROSS JOIN LATERAL pg_catalog.jsonb_path_query(r.body, f.field) AS v(link)
              WHERE pg_catalog.jsonb_typeof(v.link) = 'string'
                AND private.link_opens_giving_list(v.link #>> '{}', l.path, s.hosts)
`,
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
  );

const replacing = (text: string) =>
  text.replace(/^CREATE FUNCTION /, "CREATE OR REPLACE FUNCTION ");

function applied(text: string, edits: readonly Edit[]) {
  let body = text;

  for (const [from, to] of edits) {
    expect(body.split(from), from).toHaveLength(2);
    body = body.replace(from, () => to);
  }

  return body;
}

function besidesFunctions(text: string, names: readonly string[]) {
  let rest = text;

  for (const name of names) {
    rest = rest.replace(statement(text, name), "");
  }

  return rest
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("--"));
}

describe("AL-2671 FR-167 and FR-168: the files that reserve two addresses and read links to the giving list", () => {
  it.each(REPLACED)(
    "$name differs from the text it replaces only in the intended lines, and the rollback holds that text word for word",
    ({ name, source, edits }) => {
      const original = replacing(statement(read(migration(source)), name));

      expect(statement(forwardText(), name)).toBe(applied(original, edits));
      expect(statement(rollbackText(), name)).toBe(original);
    },
  );

  it("each file is one transaction under a five-second lock timeout, and does nothing else", () => {
    const replaced = REPLACED.map(({ name }) => name);

    expect(besidesFunctions(forwardText(), [...replaced, HELPER])).toEqual([
      "BEGIN;",
      "SET LOCAL lock_timeout = '5s';",
      `ALTER FUNCTION ${HELPER}(text, text, text[]) OWNER TO postgres;`,
      `REVOKE ALL ON FUNCTION ${HELPER}(text, text, text[])`,
      "  FROM PUBLIC, anon, authenticated, service_role;",
      "COMMIT;",
    ]);
    expect(besidesFunctions(rollbackText(), replaced)).toEqual([
      "BEGIN;",
      "SET LOCAL lock_timeout = '5s';",
      `DROP FUNCTION ${HELPER}(text, text, text[]);`,
      "COMMIT;",
    ]);
  });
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
                    p.provolatile as volatility,
                    p.proparallel as parallel,
                    p.prosecdef as definer
               from pg_catalog.pg_proc as p
              where p.pronamespace::regnamespace::text || '.' || p.proname = any($1::text[])
              order by 1`,
            [[...REPLACED.map(({ name }) => name), HELPER]],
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
        await db.query(replacing(statement(read(migration(source)), name)));
      }

      await expect(catalog()).resolves.toEqual(before);

      await run(forwardText());
      const first = await catalog();
      await expect(committed()).resolves.toBe(true);

      const marks = (rows: typeof first) =>
        rows.map(({ definition: _definition, ...kept }) => kept);

      expect(marks(first)).toEqual(
        [
          {
            signature: `${HELPER}(text,text,text[])`,
            owner: "postgres",
            acl: "{postgres=X/postgres}",
            volatility: "i",
            parallel: "s",
            definer: false,
          },
          ...marks(before),
        ].sort((one, other) =>
          String(one.signature) < String(other.signature) ? -1 : 1,
        ),
      );

      await run(rollbackText());
      await expect(catalog()).resolves.toEqual(before);
      await expect(committed()).resolves.toBe(false);

      await run(forwardText());
      await expect(catalog()).resolves.toEqual(first);
      await expect(committed()).resolves.toBe(true);
    });
  },
);
