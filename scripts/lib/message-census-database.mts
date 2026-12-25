import { z } from "zod";

import { byText, TABLE_NAME, TABLES } from "./message-census-tree.mts";
import type { Find, FindKind, SourceTree } from "./message-census-tree.mts";
import {
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "./migration-sql.mjs";
import {
  extractBalancedParens,
  normalizeArgList,
  splitTopLevelCommas,
} from "./sql-signature.mjs";

const AUTH_CONFIG = "supabase/config.toml";

const AUTH_SECTION =
  /^(?:remotes\.[^.]+\.)?auth\.(?:hook\.send_email|email\.smtp)$/;

type Routine = { name: string; signature: string | null };

type MigrationScan = { finds: Find[]; dropped: ReadonlySet<string> };

const ANY_SIGNATURE = "?";

const argumentsSchema = z.object({ inner: z.string() }).nullable();
const statementsSchema = z.array(z.object({ text: z.string() }));

const SQL_NAME = String.raw`(?:"?\w+"?\s*\.\s*)?"?\w+"?`;

const SQL_TABLE_NAME = new RegExp(TABLE_NAME.source, "i");

const SQL_REQUEST =
  /\bINSERT\s+INTO\s+(?:"?\w+"?\s*\.\s*)?"?workflow_dispatch_requests\b/i;

const SQL_WRITE = new RegExp(
  String.raw`\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO|TRUNCATE(?:\s+TABLE)?|COPY)\s+(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?"?(?:${TABLES.join("|")})\b`,
  "i",
);

const SQL_ROUTINE = new RegExp(
  String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(${SQL_NAME})`,
  "i",
);

const SQL_DROP =
  /^\s*DROP\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+(?:IF\s+EXISTS\s+)?/i;

const SQL_DROPPED = new RegExp(String.raw`^\s*(${SQL_NAME})`);

const SQL_DROPS = /\bDROP\s+(?:FUNCTION|PROCEDURE|ROUTINE)\b/i;

const SQL_NAMED_ROUTINE = /'\s*("?\w+"?\s*\.\s*"?\w+"?)\s*(?=\([^'()]*\)')/g;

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

function routineAt(text: string, match: RegExpExecArray): Routine {
  const rest = text.slice(match.index + match[0].length).trimStart();
  const list = argumentsSchema.parse(extractBalancedParens(rest, 0));

  return {
    name: routineName(match[1] ?? ""),
    signature:
      list &&
      z
        .string()
        .parse(normalizeArgList(list.inner))
        .replaceAll(/(^|,)public\./g, "$1"),
  };
}

function droppedIn(statement: string): Routine[] {
  const head = SQL_DROP.exec(statement);

  return z
    .array(z.string())
    .parse(head ? splitTopLevelCommas(statement.slice(head[0].length)) : [])
    .flatMap((part) => {
      const match = SQL_DROPPED.exec(part);

      return match ? [routineAt(part, match)] : [];
    });
}

function writersIn(statement: string, bodies: readonly string[]): Routine[] {
  const routine = SQL_ROUTINE.exec(statement);

  if (routine) {
    return [statement, ...bodies].some((body) => SQL_WRITE.test(body))
      ? [routineAt(statement, routine)]
      : [];
  }

  if (!/^\s*DO\b/i.test(statement)) {
    return [];
  }

  return bodies
    .filter((body) => SQL_WRITE.test(body))
    .flatMap((body) => {
      const edits = /\bpg_get_functiondef\b/i.test(body);

      const routines = [
        ...(edits ? body.matchAll(SQL_NAMED_ROUTINE) : []),
        ...body.matchAll(SQL_INNER_ROUTINE),
      ].map((match) => routineAt(body, match));

      return edits && routines.length === 0
        ? [{ name: "(module)", signature: null }]
        : routines;
    });
}

function createRoutineRecord() {
  const known = new Map<string, Find>();
  const live = new Map<string, Set<string>>();

  return {
    note: ({ name, signature }: Routine, file: string, kind: FindKind) => {
      const held = known.get(name);

      if (!held) {
        known.set(name, { file, symbol: name, kinds: [kind] });
      } else if (!held.kinds.includes(kind)) {
        held.kinds.push(kind);
      }

      const signatures = live.get(name) ?? new Set();
      live.set(name, signatures.add(signature ?? ANY_SIGNATURE));
    },
    drop: ({ name, signature }: Routine) => {
      const signatures = live.get(name);

      if (signature === null) {
        signatures?.clear();
      } else {
        signatures?.delete(signature);
        signatures?.delete(ANY_SIGNATURE);
      }
    },
    result: (): MigrationScan => {
      const gone = (name: string) => live.get(name)?.size === 0;

      return {
        finds: [...known.values()].filter(({ symbol }) => !gone(symbol)),
        dropped: new Set([...known.keys()].filter(gone)),
      };
    },
  };
}

export function scanMigrations(
  tree: SourceTree,
  requesters: ReadonlySet<string>,
): MigrationScan {
  const record = createRoutineRecord();

  const requesterNames = [...requesters].map((name) =>
    name.slice(name.indexOf(".") + 1),
  );

  const migrations = tree.files
    .filter((file) => /^supabase\/migrations\/\d[^/]*\.sql$/.test(file))
    .toSorted(byText);

  for (const file of migrations) {
    const sql = tree.read(file);

    if (
      !SQL_TABLE_NAME.test(sql) &&
      !SQL_DROPS.test(sql) &&
      !requesterNames.some((name) => sql.toLowerCase().includes(name))
    ) {
      continue;
    }

    const dollarBodies: { text: string }[] = [];

    const statements = statementsSchema.parse(
      splitStatementsWithLines(
        stripCommentsAndLiteralsFromSql(sql, dollarBodies),
      ),
    );

    for (const { text } of statements) {
      const bodies = [...text.matchAll(/\$(\d+)\$/g)].map((match) =>
        withoutSqlComments(dollarBodies[Number(match[1])]?.text ?? ""),
      );

      for (const routine of droppedIn(text)) {
        record.drop(routine);
      }

      const created = SQL_ROUTINE.exec(text);

      if (created) {
        const routine = routineAt(text, created);

        if (
          requesters.has(routine.name) &&
          bodies.some((body) => SQL_REQUEST.test(body))
        ) {
          record.note(routine, file, "mail-request");
        }
      }

      for (const routine of writersIn(text, bodies)) {
        record.note(routine, file, "table-writer");
      }
    }
  }

  return record.result();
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
