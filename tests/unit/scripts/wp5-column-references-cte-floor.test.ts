import { describe, assert, expect, it } from "vitest";

import {
  LEGACY_COLUMNS,
  scanText,
} from "../../../scripts/verify/wp5-column-references.mjs";

type Finding = { kind: string; line: number; table: string };

type Relation = { name: string; qualified: string };

type Pair = { column: string; table: Relation; retired: boolean };

type Wrapper = {
  file: string;
  head: string;
  into: string;
  label: string;
  line: number;
  p: string;
  wrap: (statement: string) => string;
};

type Body = {
  label: string;
  rejected?: string;
  rejects?: (pair: Pair) => string | undefined;
  target: "read" | "every retired table";
  text: (table: Relation, p: string) => string;
};

type Reader = {
  label: string;
  text: (table: Relation, column: string, wrapper: Wrapper) => string;
};

type Case = {
  columns: typeof CATALOG | null;
  file: string;
  label: string;
  line: number;
  owners: readonly string[];
  text: string;
};

type Statement = {
  label: string;
  pair: Pair;
  target?: Body["target"];
  text: (wrapper: Wrapper) => string;
};

const relation = (schema: string, name: string): Relation => ({
  name,
  qualified: `${schema}.${name}`,
});

const RETIRED: readonly Pair[] = Object.entries(
  LEGACY_COLUMNS as Record<string, readonly string[]>,
).flatMap(([table, columns]) =>
  columns.map((column) => ({
    column,
    retired: true,
    table: relation("public", table),
  })),
);

const KEPT_WITH_COLUMN = {
  missionary_id: relation("public", "donations"),
  profile_id: relation("public", "notification_queue"),
  role: relation("authz", "memberships"),
  tenant_id: relation("public", "parties"),
};

const KEPT: readonly Pair[] = Object.entries(KEPT_WITH_COLUMN).map(
  ([column, table]) => ({ column, retired: false, table }),
);

const CATALOG = {
  donations: ["id", "tenant_id", "donor_id", "missionary_id"],
  donors: ["id", "tenant_id", "party_id", "profile_id", "missionary_id"],
  follower_requests: ["id", "tenant_id", "donor_id", "missionary_id"],
  follows: ["id", "tenant_id", "donor_id", "missionary_id"],
  memberships: ["id", "user_id", "tenant_id", "role"],
  missionaries: ["id", "tenant_id", "party_id", "profile_id"],
  missionary_tasks: ["id", "tenant_id", "donor_id", "missionary_id"],
  notification_queue: ["id", "tenant_id", "profile_id"],
  parties: ["id", "tenant_id", "display_name"],
  posts: ["id", "tenant_id", "missionary_id"],
  profiles: ["id", "email", "role", "tenant_id"],
};

const bothCarry = (pair: Pair) =>
  CATALOG.parties.includes(pair.column)
    ? "PostgreSQL rejects the read: public.parties and t both carry the column, so the CTE's column is ambiguous (42702)"
    : undefined;

const FUNCTION_LINES = [
  "CREATE OR REPLACE FUNCTION private.f(p uuid)",
  " RETURNS void",
  " LANGUAGE plpgsql",
  " SET search_path TO ''",
  "AS $function$",
  "DECLARE",
  "  v record;",
  "BEGIN",
];

const WRAPPERS: readonly Wrapper[] = [
  {
    file: "function.sql",
    head: "PERFORM",
    into: " INTO v",
    label: "function body",
    line: FUNCTION_LINES.length + 1,
    p: "p",
    wrap: (statement) =>
      [...FUNCTION_LINES, `  ${statement}`, "END", "$function$", ""].join("\n"),
  },
  {
    file: "statement.sql",
    head: "SELECT",
    into: "",
    label: "top-level statement",
    line: 1,
    p: "$1",
    wrap: (statement) => `${statement}\n`,
  },
  {
    file: "packages/api/src/q.ts",
    head: "SELECT",
    into: "",
    label: ".ts template",
    line: 1,
    p: "$1",
    wrap: (statement) =>
      `export const q = sql\`${statement.replace(/;$/, "")}\`;\n`,
  },
];

const BODIES: readonly Body[] = [
  {
    label: "SELECT * FROM t",
    target: "read",
    text: (t) => `SELECT * FROM ${t.qualified}`,
  },
  {
    label: "SELECT x.* FROM t x",
    target: "read",
    text: (t) => `SELECT x.* FROM ${t.qualified} x`,
  },
  {
    label: "a set operation with a comment before an operand",
    target: "read",
    text: (t) =>
      `SELECT * FROM ${t.qualified} UNION ALL /* the rest */ SELECT * FROM ${t.qualified}`,
  },
  { label: "TABLE t", target: "read", text: (t) => `TABLE ${t.qualified}` },
  {
    label: "TABLE of a local CTE",
    target: "read",
    text: (t) => `WITH k AS (SELECT * FROM ${t.qualified}) TABLE k`,
  },
  {
    label: "nested TABLE with no gap after AS or MATERIALIZED",
    target: "read",
    text: (t) =>
      `WITH k AS MATERIALIZED(SELECT * FROM ${t.qualified}), r AS(TABLE k) (TABLE r)`,
  },
  {
    label: "TABLE of a later sibling in WITH RECURSIVE",
    target: "read",
    text: (t) =>
      `WITH RECURSIVE first_rows AS (TABLE k), k AS (SELECT * FROM ${t.qualified}) TABLE first_rows`,
  },
  {
    label: "parenthesised main SELECT after a local WITH",
    target: "read",
    text: (t) =>
      `WITH k AS (SELECT * FROM ${t.qualified}) (SELECT * FROM k ORDER BY id LIMIT 5)`,
  },
  {
    label: "WITH inside a set operand with a parenthesised main query",
    target: "read",
    text: (t) =>
      `(WITH k AS (SELECT * FROM ${t.qualified}) ((SELECT k.* FROM k))) UNION ALL (SELECT * FROM archive.${t.name})`,
  },
  {
    label: "a derived TABLE source",
    target: "read",
    text: (t) => `SELECT src.* FROM (TABLE ${t.qualified}) src`,
  },
  {
    label: "UPDATE FROM a commented source with a qualified RETURNING star",
    target: "read",
    text: (t) =>
      `UPDATE public.parties pa SET display_name = pa.display_name FROM /* the rows */ ${t.qualified} src WHERE pa.id = src.id RETURNING src.*`,
  },
  {
    label: "DELETE FROM t … RETURNING *",
    target: "read",
    text: (t, p) => `DELETE FROM ${t.qualified} WHERE id = ${p} RETURNING *`,
  },
  {
    label: "UPDATE t SET … RETURNING *",
    target: "read",
    text: (t, p) =>
      `UPDATE ${t.qualified} SET id = id WHERE id = ${p} RETURNING *`,
  },
  {
    label: "INSERT INTO t VALUES … RETURNING *",
    target: "read",
    text: (t, p) => `INSERT INTO ${t.qualified} VALUES (${p}) RETURNING *`,
  },
  {
    label: "INSERT INTO t (…) SELECT … FROM a kept table RETURNING *",
    target: "read",
    text: (t, p) =>
      `INSERT INTO ${t.qualified} (id) SELECT pa.id FROM public.parties pa WHERE pa.id = ${p} RETURNING *`,
  },
  {
    label: "INSERT INTO t SELECT * FROM another schema's table RETURNING *",
    target: "read",
    text: (t, p) =>
      `INSERT INTO ${t.qualified} SELECT * FROM archive.${t.name} WHERE id = ${p} RETURNING *`,
  },
  {
    label: "MERGE INTO t USING … RETURNING *",
    target: "every retired table",
    text: (t, p) =>
      `MERGE INTO ${t.qualified} tg USING (SELECT ${p} AS k) src ON tg.id = src.k WHEN MATCHED THEN DELETE RETURNING *`,
  },
  {
    label: "its own leading WITH, then SELECT * FROM that CTE",
    target: "read",
    text: (t) => `WITH k AS (SELECT * FROM ${t.qualified}) SELECT * FROM k`,
  },
  {
    label: "its own leading WITH, then DELETE FROM t … RETURNING *",
    target: "read",
    text: (t, p) =>
      `WITH k AS (SELECT ${p} AS id) DELETE FROM ${t.qualified} WHERE id IN (SELECT id FROM k) RETURNING *`,
  },
  {
    label: "its own leading WITH holding a DELETE … RETURNING *",
    rejected:
      "PostgreSQL rejects a data-modifying statement in a WITH below the top level (0A000)",
    target: "read",
    text: (t, p) =>
      `WITH k AS (DELETE FROM ${t.qualified} WHERE id = ${p} RETURNING *) SELECT * FROM k`,
  },
  {
    label: "DELETE FROM t x … RETURNING x.*",
    target: "read",
    text: (t, p) =>
      `DELETE FROM ${t.qualified} x WHERE x.id = ${p} RETURNING x.*`,
  },
  {
    label: "UPDATE t … FROM … RETURNING *",
    target: "read",
    text: (t, p) =>
      `UPDATE ${t.qualified} u SET id = u.id FROM (SELECT ${p} AS k) src WHERE u.id = src.k RETURNING *`,
  },
  {
    label: "UPDATE a kept table … FROM t … RETURNING *",
    rejects: bothCarry,
    target: "read",
    text: (t, p) =>
      `UPDATE public.parties pa SET display_name = pa.display_name FROM ${t.qualified} src WHERE pa.id = src.id AND pa.id = ${p} RETURNING *`,
  },
  {
    label: "DELETE FROM t … USING … RETURNING *",
    target: "every retired table",
    text: (t, p) =>
      `DELETE FROM ${t.qualified} x USING (SELECT ${p} AS k) src WHERE x.id = src.k RETURNING *`,
  },
  {
    label: "DELETE FROM a kept table … USING t … RETURNING *",
    rejects: bothCarry,
    target: "every retired table",
    text: (t, p) =>
      `DELETE FROM public.parties pa USING ${t.qualified} src WHERE pa.id = src.id AND pa.id = ${p} RETURNING *`,
  },
];

const READERS: readonly Reader[] = [
  {
    label: "m.<col>",
    text: (_t, column, w) => `SELECT m.${column}${w.into} FROM m;`,
  },
  {
    label: "whitespace and a comment around the qualifier dot",
    text: (_t, column, w) => `SELECT m /* row */ . ${column}${w.into} FROM m;`,
  },
  {
    label: "bare <col>, m the only FROM item",
    text: (_t, column, w) => `SELECT ${column}${w.into} FROM m;`,
  },
  {
    label: "alias reuse: FROM t d WHERE EXISTS (SELECT 1 FROM m d …)",
    text: (t, column, w) =>
      `SELECT 1${w.into} FROM ${t.qualified} d WHERE EXISTS (SELECT 1 FROM m d WHERE d.${column} = ${w.p});`,
  },
  {
    label: "sibling subqueries",
    text: (t, column, w) =>
      `SELECT (SELECT count(*) FROM ${t.qualified} d WHERE d.id = ${w.p}), (SELECT d.${column} FROM m d LIMIT 1)${w.into};`,
  },
  {
    label: "LATERAL star: CROSS JOIN LATERAL (SELECT m.*) z",
    text: (_t, column, w) =>
      `SELECT z.${column}${w.into} FROM m CROSS JOIN LATERAL (SELECT m.*) z;`,
  },
  {
    label: "bare <col>, m joined second",
    text: (_t, column, w) =>
      `SELECT ${column}${w.into} FROM (SELECT 1 AS k) j JOIN m ON true;`,
  },
];

const INNER_READS: readonly {
  label: string;
  text: (t: Relation, column: string, w: Wrapper) => string;
}[] = [
  {
    label: "DELETE FROM t WHERE <col> = …",
    text: (t, column, w) =>
      `WITH m AS (DELETE FROM ${t.qualified} WHERE ${column} = ${w.p} RETURNING id) SELECT 1${w.into} FROM m;`,
  },
  {
    label: "UPDATE t SET … WHERE <col> = …",
    text: (t, column, w) =>
      `WITH m AS (UPDATE ${t.qualified} SET id = id WHERE ${column} = ${w.p} RETURNING id) SELECT 1${w.into} FROM m;`,
  },
  {
    label: "INSERT INTO a kept table SELECT … FROM t WHERE <col> = …",
    text: (t, column, w) =>
      `WITH m AS (INSERT INTO public.parties (id) SELECT id FROM ${t.qualified} WHERE ${column} = ${w.p} RETURNING id) SELECT 1${w.into} FROM m;`,
  },
  {
    label: "MERGE INTO a kept table USING t src ON src.<col> = …",
    text: (t, column, w) =>
      `WITH m AS (MERGE INTO public.parties pa USING ${t.qualified} src ON pa.id = src.id AND src.${column} = ${w.p} WHEN MATCHED THEN DELETE RETURNING pa.id) SELECT 1${w.into} FROM m;`,
  },
];

const catalogColumns = new Map(Object.entries(CATALOG));

const renamed = (t: Relation, column: string, w: Wrapper, body: string) => {
  const names = catalogColumns.get(t.name);
  assert.isDefined(names);
  const list = names.map((_name, index) => `c${index + 1}`).join(", ");

  return `WITH m(${list}) AS (${body}) SELECT m.c${names.indexOf(column) + 1}${w.into} FROM m;`;
};

const RENAMED: readonly {
  label: string;
  text: (t: Relation, column: string, w: Wrapper) => string;
}[] = [
  {
    label: "m(c1, …) AS (DELETE FROM t … RETURNING *), read as m.c<n>",
    text: (t, column, w) =>
      renamed(
        t,
        column,
        w,
        `DELETE FROM ${t.qualified} WHERE id = ${w.p} RETURNING *`,
      ),
  },
  {
    label: "m(c1, …) AS (UPDATE t … RETURNING *), read as m.c<n>",
    text: (t, column, w) =>
      renamed(
        t,
        column,
        w,
        `UPDATE ${t.qualified} SET id = id WHERE id = ${w.p} RETURNING *`,
      ),
  },
  {
    label: "m(c1, …) AS (INSERT INTO t … SELECT … RETURNING *), read as m.c<n>",
    text: (t, column, w) =>
      renamed(
        t,
        column,
        w,
        `INSERT INTO ${t.qualified} (id) SELECT pa.id FROM public.parties pa WHERE pa.id = ${w.p} RETURNING *`,
      ),
  },
  {
    label: "m(c1, …) AS (TABLE t), read as m.c<n>",
    text: (t, column, w) => renamed(t, column, w, `TABLE ${t.qualified}`),
  },
];

const QUOTED_TAIL_WORDS = [
  '"order"',
  '"limit"',
  '"offset"',
  '"fetch"',
  '"for"',
  '"union"',
  '"intersect"',
  '"except"',
  'U&"order"',
];

const QUOTED_ALIAS_READERS: readonly {
  label: string;
  table: Relation;
  text: (alias: string, t: Relation, w: Wrapper) => string;
}[] = [
  {
    label: "a bare read of a join bracket",
    table: relation("public", "donors"),
    text: (alias, t, w) =>
      `${w.head} profile_id FROM ((SELECT 1 AS k) ${alias} JOIN ${t.qualified} d ON true);`,
  },
  {
    label: "a derived star over a join bracket",
    table: relation("public", "donors"),
    text: (alias, t, w) =>
      `${w.head} x.profile_id FROM (SELECT * FROM ((SELECT 1 AS k) ${alias} JOIN ${t.qualified} d ON true)) x;`,
  },
];

const KNOWN_LIMITS: readonly { label: string; limit: string }[] = [];

const ALL_OWNERS = new Map(
  Object.entries({
    missionary_id: [
      "donors",
      "follower_requests",
      "follows",
      "missionary_tasks",
      "posts",
    ],
    profile_id: ["donors", "missionaries"],
    role: ["profiles"],
    tenant_id: ["profiles"],
  }),
);

function ownersFor(statement: Statement) {
  if (statement.target === "every retired table") {
    const owners = ALL_OWNERS.get(statement.pair.column);
    assert.isDefined(owners);

    return owners;
  }

  return statement.pair.retired ? [statement.pair.table.name] : [];
}

const expand = (statements: readonly Statement[]): Case[] =>
  statements.flatMap((statement) =>
    WRAPPERS.flatMap((wrapper) =>
      [CATALOG, null].map((columns) => ({
        columns,
        file: wrapper.file,
        label: `${statement.label} / ${wrapper.label} / ${columns ? "catalog" : "no catalog"}`,
        line: wrapper.line,
        owners: ownersFor(statement),
        text: wrapper.wrap(statement.text(wrapper)),
      })),
    ),
  );

const pairLabel = (pair: Pair) =>
  `${pair.retired ? "retired" : "kept"} ${pair.table.qualified}.${pair.column}`;

const BUILT_BODIES = BODIES.filter((body) => !body.rejected);

const bodyPairs = (body: Body) =>
  [...RETIRED, ...(body.target === "read" ? KEPT : [])].filter(
    (pair) => !body.rejects?.(pair),
  );

const LEFT_OUT = BODIES.flatMap((body) =>
  body.rejected
    ? [`${body.label} (${body.rejected})`]
    : [...RETIRED, ...KEPT].flatMap((pair) => {
        const reason = body.rejects?.(pair);

        return reason
          ? [`${body.label} with ${pairLabel(pair)} (${reason})`]
          : [];
      }),
);

const throughBody = (body: Body): Case[] =>
  expand(
    bodyPairs(body).flatMap((pair) =>
      READERS.map((reader) => ({
        label: `${body.label} / ${reader.label} / ${pairLabel(pair)}`,
        pair,
        target: body.target,
        text: (w: Wrapper) =>
          `WITH m AS (${body.text(pair.table, w.p)}) ${reader.text(pair.table, pair.column, w)}`,
      })),
    ),
  );

const inside = (readers: readonly Reader[]): Case[] =>
  expand(
    [...RETIRED, ...KEPT].flatMap((pair) =>
      readers.map((reader) => ({
        label: `${reader.label} / ${pairLabel(pair)}`,
        pair,
        text: (w: Wrapper) => reader.text(pair.table, pair.column, w),
      })),
    ),
  );

const QUOTED_ALIAS_CASES = expand(
  QUOTED_TAIL_WORDS.flatMap((alias) => [
    ...QUOTED_ALIAS_READERS.map((reader) => ({
      label: `${alias} / ${reader.label}`,
      pair: { column: "profile_id", retired: true, table: reader.table },
      text: (w: Wrapper) => reader.text(alias, reader.table, w),
    })),
    {
      label: `${alias} / a bare read of a kept table's tenant_id`,
      pair: {
        column: "tenant_id",
        retired: false,
        table: relation("public", "parties"),
      },
      text: (w: Wrapper) =>
        `${w.head} tenant_id FROM ((SELECT 1 AS k) ${alias} JOIN public.parties d ON true);`,
    },
  ]),
);

describe("WP5 query bindings in each reader, wrapper and catalog mode", () => {
  it("keeps the fallback for unknown sources but separates set operands and resolves comma joins, spaced references and quoted stars", () => {
    for (const columns of [CATALOG, null]) {
      for (const [sql, expected] of [
        [
          "SELECT (SELECT count(*) FROM public.donors d), (SELECT d.profile_id FROM moved d LIMIT 1)",
          ["donors"],
        ],
        [
          "SELECT d . profile_id FROM public.parties pa, public.donors d",
          ["donors"],
        ],
        [
          "WITH k AS (SELECT * FROM public.profiles) SELECT p .tenant_id FROM public.parties pa, k p",
          ["profiles"],
        ],
        [
          "SELECT 1 FROM public.donors d UNION ALL SELECT d.profile_id FROM public.notification_queue d",
          [],
        ],
        [
          'WITH m AS (SELECT "union".* FROM public.donors "union") SELECT m.profile_id FROM m',
          ["donors"],
        ],
        [
          'WITH m AS (SELECT "union".* FROM public.notification_queue "union") SELECT m.profile_id FROM m',
          [],
        ],
      ] as const) {
        expect(
          scanText("q.sql", sql, { columns }).map((f: Finding) => f.table),
          sql,
        ).toEqual(expected);
      }
    }
  });

  it("keeps later set operands visible after a bracketed TABLE and isolates SQL from adjacent application literals", () => {
    for (const columns of [CATALOG, null]) {
      const sql =
        "WITH m AS ((TABLE archive.donors) UNION ALL SELECT * FROM public.donors) SELECT m.profile_id FROM m";

      for (const file of ["q.sql", "q.ts"]) {
        const text =
          file === "q.ts"
            ? `const label = "it's ready"; const q = sql\`${sql}\`;`
            : sql;

        expect(
          scanText(file, text, { columns })
            .map((f: Finding) => f.table)
            .sort(),
          file,
        ).toEqual(["donors", "missionaries"]);
      }
    }
  });

  it("binds a LATERAL star to the enclosing source even when other scopes reuse its name", () => {
    for (const columns of [CATALOG, null]) {
      for (const [sql, expected] of [
        [
          "WITH k AS (SELECT * FROM public.donors) SELECT x.profile_id FROM k CROSS JOIN LATERAL (SELECT k.*) x WHERE EXISTS (SELECT 1 FROM public.parties k)",
          ["donors"],
        ],
        [
          "WITH k AS (SELECT * FROM public.profiles) SELECT x.tenant_id FROM (k JOIN public.parties pa ON true) CROSS JOIN LATERAL (SELECT k.*) x",
          ["profiles"],
        ],
        [
          "WITH k AS (SELECT * FROM public.parties d) SELECT x.profile_id FROM public.donors d CROSS JOIN LATERAL (SELECT d.*) x",
          ["donors"],
        ],
        [
          "WITH k AS (SELECT * FROM public.donors d) SELECT x.profile_id FROM public.notification_queue d CROSS JOIN LATERAL (SELECT d.*) x",
          [],
        ],
      ] as const) {
        expect(
          scanText("q.sql", sql, { columns }).map((f: Finding) => f.table),
          sql,
        ).toEqual(expected);
      }
    }
  });

  it("keeps the WITH visible across operands and binds spaced fields to their own projection", () => {
    for (const columns of [CATALOG, null]) {
      for (const gap of [" .", " . ", "/* gap */ .", " . /* gap */ "]) {
        for (const [source, owner] of [
          ["public.donors", "donors"],
          ["public.notification_queue", null],
        ] as const) {
          const sql = `WITH x AS (SELECT * FROM ${source}) SELECT NULL UNION ALL SELECT x${gap}profile_id FROM x CROSS JOIN public.missionaries other;`;
          expect(
            scanText("query.sql", sql, { columns }).map(
              (finding: Finding) => finding.table,
            ),
            sql,
          ).toEqual(owner ? [owner] : []);
        }
      }
    }
  });

  it("allows either operand to own its own live projection and ignores SQL comments inside application literals", () => {
    for (const columns of [CATALOG, null]) {
      const sql =
        "SELECT 1 FROM public.donors d WHERE EXISTS (SELECT profile_id FROM (SELECT 1 AS profile_id) a UNION SELECT profile_id FROM (SELECT 2 AS profile_id) b)";

      expect(scanText("q.sql", sql, { columns })).toEqual([]);
      expect(
        scanText(
          "q.ts",
          "const sql = `SELECT '/* text */', d.id FROM public.donors d /* d.profile_id */ -- d.profile_id\n`;",
          { columns },
        ),
      ).toEqual([]);
    }
  });

  describe.each([...RETIRED, ...KEPT])(
    "$table.name.$column",
    ({ column, table, retired }) => {
      const expected = retired ? [table.name] : [];

      const scan = (
        statement: string,
        w: Wrapper,
        columns: typeof CATALOG | null,
      ) => {
        const sql = w
          .wrap(statement)
          .replace("SET search_path TO ''", "SET search_path TO public, authz");

        const found = scanText(w.file, sql, { columns }).map(
          (finding: Finding) =>
            `${finding.kind}@${finding.line} ${finding.table}`,
        );

        return {
          found,
          context: `${w.label}: ${statement}`,
          expectedLines: expected.map(
            (owner) =>
              `sql-column@${w.line + statement.split("\n").length - 1} ${owner}`,
          ),
        };
      };

      it(`binds the physical write target independently of a CTE named ${table.name} for ${column}`, () => {
        for (const w of WRAPPERS) {
          for (const columns of [CATALOG, null]) {
            const prefix = `WITH ${table.name} AS (SELECT id FROM ${table.qualified})`;

            for (const source of [
              `FROM ${table.name} src WHERE d.id = src.id`,
              `WHERE d.id IN (SELECT id FROM ${table.name})`,
            ]) {
              const update = `UPDATE ${table.name} d SET id = d.id ${source}`;

              for (const reader of READERS) {
                const { found, context, expectedLines } = scan(
                  `${prefix}, m AS (${update} RETURNING d.*) ${reader.text(table, column, w)}`,
                  w,
                  columns,
                );

                expect(found, context).toEqual(expectedLines);
              }
            }

            for (const target of [
              `UPDATE ${table.name} d SET id = d.id`,
              `DELETE FROM ${table.name} d`,
              `INSERT INTO ${table.name} AS d (id) VALUES (${w.p})`,
            ]) {
              for (const value of [column, `d.${column}`]) {
                const { found, context, expectedLines } = scan(
                  `${prefix} ${target} RETURNING ${value}${w.into};`,
                  w,
                  columns,
                );

                expect(found, context).toEqual(expectedLines);
              }
            }
          }
        }
      });

      it(`treats SQL comments as whitespace without moving the ${table.name}.${column} reader`, () => {
        for (const w of WRAPPERS) {
          for (const columns of [CATALOG, null]) {
            for (const gap of [
              "-- source\n",
              "/* source /* nested */ ; */",
              "/* where */",
            ]) {
              const body = `UPDATE public.parties pa SET display_name = pa.display_name FROM ${gap} ${table.qualified} src WHERE pa.id = src.id RETURNING src.*`;

              for (const reader of READERS) {
                const { found, context, expectedLines } = scan(
                  `WITH m AS (${body}) ${reader.text(table, column, w)}`,
                  w,
                  columns,
                );

                expect(found, context).toEqual(expectedLines);
              }
            }
          }
        }
      });

      it(`resolves correlated ${table.name}.${column} separately in both set operands`, () => {
        for (const w of WRAPPERS) {
          for (const columns of [CATALOG, null]) {
            for (const operator of [
              "UNION ALL",
              "INTERSECT",
              "EXCEPT DISTINCT",
            ]) {
              for (const value of [column, `d.${column}`]) {
                const local = `SELECT ${value} FROM (SELECT NULL AS ${column}) d`;
                const outer = `SELECT ${value}`;

                for (const query of [
                  `${local} ${operator} ${outer}`,
                  `${outer} ${operator} ${local}`,
                ]) {
                  const { found, context, expectedLines } = scan(
                    `SELECT 1${w.into} FROM ${table.qualified} d WHERE EXISTS (${query});`,
                    w,
                    columns,
                  );

                  expect(found, context).toEqual(expectedLines);
                }
              }
            }
          }
        }
      });
    },
  );
});

const BODY_CASES = BUILT_BODIES.map((body) => ({
  body,
  cases: throughBody(body),
}));

const INNER_CASES = inside(INNER_READS);
const RENAMED_CASES = inside(RENAMED);

const CASE_COUNT =
  BODY_CASES.reduce((sum, { cases }) => sum + cases.length, 0) +
  INNER_CASES.length +
  RENAMED_CASES.length +
  QUOTED_ALIAS_CASES.length;

const NEGATIVE_COUNT = [
  ...BODY_CASES.flatMap(({ cases }) => cases),
  ...INNER_CASES,
  ...RENAMED_CASES,
  ...QUOTED_ALIAS_CASES,
].filter((each) => each.owners.length === 0).length;

const verdicts = (cases: readonly Case[]) => {
  const wrong: string[] = [];
  const known = new Map(KNOWN_LIMITS.map((entry) => [entry.label, entry]));

  for (const each of cases) {
    const found = scanText(each.file, each.text, {
      columns: each.columns,
    }).map(
      (finding: Finding) => `${finding.kind}@${finding.line} ${finding.table}`,
    );

    const limit = known.get(each.label);

    const reported = each.owners.every((owner) =>
      found.includes(`sql-column@${each.line} ${owner}`),
    );

    if (limit) {
      if (found.length > 0) {
        wrong.push(
          `${each.label}: reported now, so delete its KNOWN_LIMITS entry (${limit.limit})`,
        );
      }

      continue;
    }

    const right = each.owners.length === 0 ? found.length === 0 : reported;

    if (!right) {
      wrong.push(`${each.label}: ${found.join(", ") || "none"}`);
    }
  }

  return wrong;
};

describe(`WP5 scanner, the CTE floor (${CASE_COUNT} cases, ${NEGATIVE_COUNT} negative): a read through a CTE whose rows are rows of t reports t, and one through a kept target of the same column name reports nothing; left out: ${LEFT_OUT.join("; ")}`, () => {
  it("names a kept table carrying each retired column's name, so every retired column has its negative", () => {
    const names = [...new Set(RETIRED.map((pair) => pair.column))].sort();
    expect(Object.keys(KEPT_WITH_COLUMN).sort()).toEqual(names);
  });

  it.each(
    BODY_CASES.map(({ body, cases }) => ({
      label: body.label,
      description:
        body.target === "read"
          ? "read, so a kept one stays silent"
          : "not certain, so it answers every retired table that carries the column",
      count: cases.length,
      cases,
    })),
  )(
    "body $label: the tables its rows come from are $description ($count cases)",
    ({ cases }) => {
      expect(verdicts(cases)).toEqual([]);
    },
  );

  it(`a bare or qualified read inside a data-modifying body resolves against that body's own tables (${INNER_CASES.length} cases)`, () => {
    expect(verdicts(INNER_CASES)).toEqual([]);
  });

  it(`a column list that renames the columns of a body the projection does not read reports the body's retired columns at the declaration, as it does over a star; the read takes the catalog's column order (${RENAMED_CASES.length} cases)`, () => {
    expect(verdicts(RENAMED_CASES)).toEqual([]);
  });

  it(`a quoted name that spells a tail keyword is an alias, so it does not make a join bracket a query level (Q13; ${QUOTED_ALIAS_CASES.length} cases)`, () => {
    expect(verdicts(QUOTED_ALIAS_CASES)).toEqual([]);
  });
});
