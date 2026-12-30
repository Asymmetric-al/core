import type pg from "pg";

import { stripComments } from "../../../../scripts/verify/tenant-rls-catalog.mjs";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";

const FUNCTIONS = `
  SELECT p.oid::regprocedure::text AS place,
         lower(n.nspname) AS schema, lower(p.proname) AS name,
         COALESCE(setting.value IN ('""', ''), false) AS is_closed,
         concat_ws(E'\\n', COALESCE(pg_get_function_sqlbody(p.oid), p.prosrc),
           pg_get_expr(p.proargdefaults, 0)) AS body
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    LEFT JOIN LATERAL (
      SELECT split_part(s, '=', 2) AS value FROM unnest(p.proconfig) AS s WHERE s LIKE 'search_path=%'
    ) AS setting ON true
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')`;

const RELATIONS = `
  SELECT lower(n.nspname) AS schema, lower(c.relname) AS name,
         COALESCE(CASE WHEN c.relkind IN ('v', 'm') THEN pg_get_viewdef(c.oid) END, '') AS view,
         ARRAY(SELECT format('%s.%s', lower(cn.nspname), lower(child.relname))
                 FROM pg_constraint AS k
                 JOIN pg_class AS child ON child.oid = k.conrelid
                 JOIN pg_namespace AS cn ON cn.oid = child.relnamespace
                WHERE k.confrelid = c.oid AND k.contype = 'f'
                  AND (k.confdeltype IN ('c', 'n', 'd') OR k.confupdtype IN ('c', 'n', 'd'))) AS children
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')`;

const RUN_BY_WRITES = `
  SELECT format('%s.%s', lower(n.nspname), lower(c.relname)) AS relation, ran.place, ran.text
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
   CROSS JOIN LATERAL (
     SELECT 'trigger ' || t.tgname, pg_get_triggerdef(t.oid)
       FROM pg_trigger AS t
      WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND t.tgenabled <> 'D'
     UNION ALL
     SELECT 'policy ' || p.polname,
            concat_ws(' ', pg_get_expr(p.polqual, c.oid), pg_get_expr(p.polwithcheck, c.oid))
       FROM pg_policy AS p
      WHERE p.polrelid = c.oid
        AND p.polroles && ARRAY[0, 'tenant_guard'::regrole::oid]
     UNION ALL
     SELECT 'default of ' || a.attname, pg_get_expr(d.adbin, c.oid)
       FROM pg_attrdef AS d
       JOIN pg_attribute AS a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
      WHERE d.adrelid = c.oid
     UNION ALL
     SELECT 'check ' || k.conname, pg_get_constraintdef(k.oid)
       FROM pg_constraint AS k
      WHERE k.conrelid = c.oid AND k.contype = 'c'
     UNION ALL
     SELECT 'index ' || i.indexrelid::regclass, pg_get_indexdef(i.indexrelid)
       FROM pg_index AS i
      WHERE i.indrelid = c.oid AND (i.indexprs IS NOT NULL OR i.indpred IS NOT NULL)
     UNION ALL
     SELECT 'rule ' || r.rulename, pg_get_ruledef(r.oid)
       FROM pg_rewrite AS r
      WHERE r.ev_class = c.oid AND r.ev_type <> '1'
   ) AS ran(place, text)`;

const RUN_BY_READS = `
  SELECT format('%s.%s', lower(n.nspname), lower(c.relname)) AS relation,
         'read policy ' || p.polname AS place, pg_get_expr(p.polqual, c.oid) AS text
    FROM pg_policy AS p
    JOIN pg_class AS c ON c.oid = p.polrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
   WHERE p.polcmd IN ('*', 'r', 'w')
     AND p.polqual IS NOT NULL
     AND p.polroles && ARRAY[0, 'tenant_guard'::regrole::oid]`;

export const EXCHANGE_ENTRIES = [
  "tenant_guard.exchange_agent_code(uuid,bytea,text,text,text,text,bytea,bytea)",
  "tenant_guard.exchange_agent_refresh(uuid,bytea,text,text,bytea,bytea)",
  "tenant_guard.end_agent_connection_by_token(uuid,bytea,text)",
];

export const END_LIVE =
  "private.end_live_agent_connection(authz.agent_connections,text,uuid)";

export const OWN_ASSIGNMENTS =
  "read policy tenant_guard_own_assignments on authz.memberships";

const REVIEWED_WORDS = new Map([
  [
    END_LIVE,
    {
      word: "hold_agent_work",
      reason: "takes the queue only while it ends a connection that is live",
    },
  ],
  [
    OWN_ASSIGNMENTS,
    {
      word: "caller_id",
      reason:
        "adds the signed-in person's memberships in other organizations: the opening refuses a request with a person in it, and an entry without the opening names the organization, or one membership of it, in each read of this table",
    },
  ],
]);

export const CLOSE_CONNECTION =
  "private.close_agent_connection(uuid,uuid,text,uuid)";

const LIVE_AGENT = "tenant_guard.lock_live_agent(";

const FOLLOWED = {
  "a second right": {
    words: /\b(?:lock|prove)_live_assignment\b/g,
    reviewed: { [LIVE_AGENT]: "the one check of the right an agent asked for" },
  },
  "whether the owner is an administrator": {
    words: /\bis_tenant_admin\b/g,
    reviewed: {
      [LIVE_AGENT]: "fills the owner's command context",
      "authz.assignment_capabilities(":
        "answers which rights the owner has, an administrator's among them",
    },
  },
} as const;

const FORBIDDEN = {
  "a caller": /\b(?:\w+_)?caller_\w+/g,
  "the login": /\bauth\.(?:uid|jwt|role)\b/g,
  "the claims": /\brequest_claims\b|\brequest\.(?:jwt|headers)\b/g,
  "the assignment header": /\brequest_assignment\w*/g,
  "a staff session":
    /\b\w*staff_(?:session|proof|request|read)\w*|\brequire_fresh_\w+/g,
  "a person's opening": /\bbegin_human_command\b/g,
  "a queue alone": /\bhold_agent_work\w*|\block_tenant\b/g,
  "text made at run time": /\bexecute\b(?!\s+(?:function|procedure)\b)/g,
} as const;

const NAMES = /(?:\b([a-z_][\w$]*)\s*\.\s*)?\b([a-z_][\w$]*)/g;

const WRITTEN =
  /\b(?:insert\s+into|update|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+(?:only\s+)?([a-z_][\w$]*(?:\s*\.\s*[a-z_][\w$]*)?)/g;

const OPENING = "tenant_guard.begin_agent_command(";

const COUNTING = "tenant_guard.take_agent_request(";

const plain = (text: unknown) =>
  readText(text).replaceAll('"', "").toLowerCase();

const group = <T>(entries: readonly (readonly [string, T])[]) => {
  const groups = new Map<string, T[]>();

  for (const [key, value] of entries) {
    groups.set(key, [...(groups.get(key) ?? []), value]);
  }

  return groups;
};

const readList = (value: unknown) =>
  Array.isArray(value) ? value.map((entry) => readText(entry)) : [];

async function writeEverySchema(db: pg.Client) {
  await db.query("SELECT set_config('search_path', '', true)");

  const { rows } = await db.query(
    "SELECT current_setting('search_path') AS path",
  );

  if (readRow(rows[0]).path !== "") {
    throw new Error("read the catalog inside a transaction");
  }
}

const stripped = new Map<string, string>();

function withoutComments(body: string) {
  const text = stripped.get(body) ?? stripComments(body);
  stripped.set(body, text);

  return text;
}

export async function readFunctions(db: pg.Client) {
  await writeEverySchema(db);

  return readRows((await db.query(FUNCTIONS)).rows).map((row) => ({
    place: readText(row.place),
    schema: readText(row.schema),
    name: readText(row.name),
    isClosed: row.is_closed === true,
    body: withoutComments(readText(row.body)),
  }));
}

async function readCatalog(db: pg.Client) {
  const readRan = async (query: string) =>
    group(
      readRows((await db.query(query)).rows).map(
        (row) =>
          [
            readText(row.relation),
            { place: readText(row.place), text: plain(row.text) },
          ] as const,
      ),
    );

  const [functions, relations] = [
    (await readFunctions(db)).map(({ body, ...row }) => ({
      ...row,
      text: plain(body),
    })),
    readRows((await db.query(RELATIONS)).rows).map((row) => ({
      key: `${readText(row.schema)}.${readText(row.name)}`,
      name: readText(row.name),
      view: plain(row.view),
      children: readList(row.children),
    })),
  ];

  return {
    functions: new Map(functions.map((entry) => [entry.place, entry])),
    named: group(
      functions.flatMap((entry) => [
        [`${entry.schema}.${entry.name}`, entry.place] as const,
        [entry.name, entry.place] as const,
      ]),
    ),
    relations: new Map(relations.map((entry) => [entry.key, entry])),
    relationsNamed: group(relations.map(({ key, name }) => [name, key])),
    ranByWrites: await readRan(RUN_BY_WRITES),
    ranByReads: await readRan(RUN_BY_READS),
  };
}

type Catalog = Awaited<ReturnType<typeof readCatalog>>;

type Text = { place: string; text: string; isClosed: boolean; path: string[] };

function namesIn(text: string, isClosed: boolean) {
  const names = new Set<string>();

  for (const [, schema, name = ""] of text.matchAll(NAMES)) {
    if (schema !== undefined) {
      names.add(`${schema}.${name}`);
    } else if (!isClosed) {
      names.add(name);
    }
  }

  return names;
}

function relationsOf(
  { relations, relationsNamed }: Catalog,
  name: string,
  isClosed: boolean,
) {
  const key = name.replaceAll(/\s/g, "");

  if (key.includes(".")) {
    return relations.has(key) ? [key] : [];
  }

  return isClosed ? [] : (relationsNamed.get(key) ?? []);
}

const isForbidden = (name: string) =>
  Object.values(FORBIDDEN).some((words) => name.match(words) !== null);

const wordsFor = (place: string) => [
  ...Object.entries(FORBIDDEN),
  ...Object.entries(FOLLOWED).flatMap(([meaning, { words, reviewed }]) =>
    Object.keys(reviewed).some((name) => place.startsWith(name))
      ? []
      : [[meaning, words] as const],
  ),
];

function forbiddenIn({ place, text, path }: Text) {
  return wordsFor(place).flatMap(([meaning, words]) =>
    [...new Set(text.match(words))].flatMap((word) =>
      REVIEWED_WORDS.get(place)?.word === word
        ? []
        : [{ meaning, word, place, path: path.join(" > ") }],
    ),
  );
}

export type Asked = ReturnType<typeof forbiddenIn>[number];

function walk(catalog: Catalog, roots: readonly string[]) {
  const reached = new Map<string, string>();
  const written = new Set<string>();
  const asked: Asked[] = [];

  const open: Text[] = roots.map((place) => {
    const root = catalog.functions.get(place);

    if (!root) {
      throw new Error(`there is no function ${place}`);
    }

    return { ...root, path: [] };
  });

  const follow = (from: Text, next: Omit<Text, "path">) => {
    open.push({ ...next, path: [...from.path, from.place] });
  };

  const write = (from: Text, key: string) => {
    if (written.has(key)) {
      return;
    }

    written.add(key);

    for (const { place, text } of catalog.ranByWrites.get(key) ?? []) {
      follow(from, { place: `${place} on ${key}`, text, isClosed: true });
    }

    for (const child of catalog.relations.get(key)?.children ?? []) {
      write(from, child);
    }
  };

  for (let item = open.pop(); item !== undefined; item = open.pop()) {
    if (reached.has(item.place)) {
      continue;
    }

    reached.set(item.place, item.text);

    if (!item.place.startsWith(OPENING)) {
      asked.push(...forbiddenIn(item));
    }

    for (const [, name = ""] of item.text.matchAll(WRITTEN)) {
      for (const key of relationsOf(catalog, name, item.isClosed)) {
        write(item, key);
      }
    }

    for (const name of namesIn(item.text, item.isClosed)) {
      for (const key of relationsOf(catalog, name, item.isClosed)) {
        const view = catalog.relations.get(key)?.view ?? "";

        if (view !== "") {
          follow(item, { place: `view ${key}`, text: view, isClosed: true });
        }

        for (const { place, text } of catalog.ranByReads.get(key) ?? []) {
          follow(item, { place: `${place} on ${key}`, text, isClosed: true });
        }
      }

      if (!isForbidden(name)) {
        for (const place of catalog.named.get(name) ?? []) {
          const called = catalog.functions.get(place);

          if (called) {
            follow(item, called);
          }
        }
      }
    }
  }

  return {
    asked,
    reached: [...reached.keys()].toSorted(),
    texts: reached,
    written: [...written].toSorted(),
  };
}

export async function reachOf(db: pg.Client, roots: readonly string[]) {
  return walk(await readCatalog(db), roots);
}

export async function agentEntries(db: pg.Client) {
  return (await readFunctions(db))
    .filter(
      ({ place, body }) =>
        place.startsWith(OPENING) ||
        place.startsWith(COUNTING) ||
        EXCHANGE_ENTRIES.includes(place) ||
        /\bbegin_agent_command\b/i.test(body),
    )
    .map(({ place }) => place)
    .toSorted();
}
