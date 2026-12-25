import { z } from "zod";

import { byText, TABLE_NAME, TABLES } from "./message-census-tree.mts";
import type { Find, FindKind, SourceTree } from "./message-census-tree.mts";
import {
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "./migration-sql.mjs";

const AUTH_CONFIG = "supabase/config.toml";

const AUTH_SECTION =
  /^(?:remotes\.[^.]+\.)?auth\.(?:hook\.send_email|email\.smtp)$/;

const statementsSchema = z.array(z.object({ text: z.string() }));

const SQL_NAME = String.raw`(?:"?\w+"?\s*\.\s*)?"?\w+"?`;

const SQL_WRITE = new RegExp(
  String.raw`\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|COPY)\s+(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?(?:${TABLES.join("|")})\b`,
  "i",
);

const SQL_ROUTINE = new RegExp(
  String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(${SQL_NAME})`,
  "i",
);

const SQL_DROP = new RegExp(
  String.raw`^\s*DROP\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+(?:IF\s+EXISTS\s+)?(${SQL_NAME})`,
  "i",
);

const SQL_DROPS = /^\s*DROP\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b/im;

const SQL_NAMED_ROUTINE = /'\s*("?\w+"?\s*\.\s*"?\w+"?)\s*\([^'()]*\)'/g;

const SQL_INNER_ROUTINE = new RegExp(
  String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(${SQL_NAME})`,
  "gi",
);

function routineName(raw: string) {
  const name = raw.replaceAll(/["\s]/g, "").toLowerCase();

  return name.includes(".") ? name : `public.${name}`;
}

function withoutSqlComments(text: string) {
  return text.replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
}

function writersIn(statement: string, bodies: readonly string[]) {
  const routine = SQL_ROUTINE.exec(statement);

  if (routine?.[1]) {
    return [statement, ...bodies].some((body) => SQL_WRITE.test(body))
      ? [routineName(routine[1])]
      : [];
  }

  if (!/^\s*DO\b/i.test(statement)) {
    return [];
  }

  return bodies
    .filter((body) => SQL_WRITE.test(body))
    .flatMap((body) => {
      const edits = /\bpg_get_functiondef\b/i.test(body);

      const names = [
        ...(edits ? body.matchAll(SQL_NAMED_ROUTINE) : []),
        ...body.matchAll(SQL_INNER_ROUTINE),
      ].map((match) => routineName(match[1] ?? ""));

      return edits && names.length === 0 ? ["(module)"] : names;
    });
}

type MigrationScan = { finds: Find[]; dropped: ReadonlySet<string> };

export function scanMigrations(
  tree: SourceTree,
  requesters: ReadonlySet<string>,
): MigrationScan {
  const known = new Map<string, Find>();
  const dropped = new Set<string>();

  const note = (symbol: string, file: string, kind: FindKind) => {
    dropped.delete(symbol);
    const held = known.get(symbol);

    if (!held) {
      known.set(symbol, { file, symbol, kinds: [kind] });
    } else if (!held.kinds.includes(kind)) {
      held.kinds.push(kind);
    }
  };

  const migrations = tree.files
    .filter((file) => /^supabase\/migrations\/\d[^/]*\.sql$/.test(file))
    .toSorted(byText);

  for (const file of migrations) {
    const sql = tree.read(file);

    if (
      !TABLE_NAME.test(sql) &&
      !SQL_DROPS.test(sql) &&
      ![...requesters].some((name) => sql.includes(name))
    ) {
      continue;
    }

    const dollarBodies: { text: string }[] = [];
    const created = new Set<string>();
    const gone: string[] = [];

    const statements = statementsSchema.parse(
      splitStatementsWithLines(
        stripCommentsAndLiteralsFromSql(sql, dollarBodies),
      ),
    );

    for (const { text } of statements) {
      const bodies = [...text.matchAll(/\$(\d+)\$/g)].map((match) =>
        withoutSqlComments(dollarBodies[Number(match[1])]?.text ?? ""),
      );

      const routine = SQL_ROUTINE.exec(text)?.[1];
      const drop = SQL_DROP.exec(text)?.[1];

      if (routine) {
        const name = routineName(routine);
        created.add(name);

        if (requesters.has(name)) {
          note(name, file, "mail-request");
        }
      }

      if (drop) {
        gone.push(routineName(drop));
      }

      for (const name of writersIn(text, bodies)) {
        note(name, file, "table-writer");
      }
    }

    for (const name of gone) {
      if (known.has(name) && !created.has(name)) {
        dropped.add(name);
      }
    }
  }

  return {
    finds: [...known.values()].filter(({ symbol }) => !dropped.has(symbol)),
    dropped,
  };
}

export function scanAuthConfig(tree: SourceTree): Find[] {
  if (!tree.files.includes(AUTH_CONFIG)) {
    return [];
  }

  return tree
    .read(AUTH_CONFIG)
    .split(/^[ \t]*(?=\[)/m)
    .flatMap((section) => {
      const symbol = /^\[\s*([^\]\s]+)\s*\]/.exec(section)?.[1];

      return symbol &&
        AUTH_SECTION.test(symbol) &&
        !/^\s*enabled\s*=\s*false\b/m.test(section)
        ? [{ file: AUTH_CONFIG, symbol, kinds: ["auth-setting" as const] }]
        : [];
    });
}
