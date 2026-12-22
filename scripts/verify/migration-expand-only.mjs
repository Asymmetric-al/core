import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { transactionTracker } from "../lib/migration-lock-state.mjs";
import {
  LOCK_KINDS,
  LOCK_REVIEWED_HEADER,
  LOCK_RULE_LOCATION,
  createLockState,
  findLockHazards,
  lockReviewedHeader,
  lockReviewedHeaderProblems,
} from "../lib/migration-locks.mjs";
import {
  ALTER_TABLE_RE,
  hasIssueAndReason,
  hasIssueKey,
  leadingCommentLines,
  splitStatementsWithLines,
  stripCommentsAndLiteralsFromSql,
} from "../lib/migration-sql.mjs";
import {
  IDENTIFIER_SOURCE,
  extractBalancedParens,
  normalizeArgList,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "../lib/sql-signature.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const __dirname = import.meta.dirname;
const defaultRepoRoot = path.resolve(__dirname, "..", "..");

const FORWARD_MIGRATION_PATH_RE = /^supabase\/migrations\/\d{14}_.+\.sql$/;
const CONTRACT_ANNOTATION_RE = /^--\s*CONTRACT-MIGRATION:\s*(.+)$/;
const EXPAND_EXCEPTION_RE = /^--\s*EXPAND-EXCEPTION:\s*(.+)$/;
const PROTECTED_ROLES = new Set(["authenticated", "service_role"]);

const OBJECT_ROLES = new Set([
  ...PROTECTED_ROLES,
  "anon",
  "tenant_guard",
  "cms_runtime",
  "postgres",
]);

function extractCreateFunctionSignature(
  trimmed,
  pattern,
  preserveCatalogSchema = false,
) {
  const match = pattern.exec(trimmed);

  if (!match) {
    return null;
  }

  const name = normalizeQualifiedName(match[1]);
  const openParenIndex = match.index + match[0].length - 1;
  const parens = extractBalancedParens(trimmed, openParenIndex);

  if (!parens) {
    return null;
  }

  return `${name}(${normalizeArgList(parens.inner, preserveCatalogSchema)})`;
}

function extractFunctionTargets(listText) {
  const targets = [];

  const fnRe =
    /^((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*(\()?/i;

  for (const part of splitTopLevelCommas(listText)) {
    const trimmed = part.trim();

    if (!trimmed) {
      continue;
    }

    const match = fnRe.exec(trimmed);

    if (!match) {
      continue;
    }

    const name = normalizeQualifiedName(match[1]);

    if (match[2] === "(") {
      const openParenIndex = match.index + match[0].length - 1;
      const parens = extractBalancedParens(trimmed, openParenIndex);

      if (parens) {
        targets.push({
          name,
          signature: `${name}(${normalizeArgList(parens.inner)})`,
          hasArgs: true,
        });
        continue;
      }
    }

    targets.push({
      name,
      signature: name,
      hasArgs: false,
    });
  }

  return targets;
}

function extractProtectedRoles(roleListText) {
  const roles = [];

  for (const rawRole of roleListText.split(",")) {
    const role = rawRole
      .replaceAll(/\b(?:CASCADE|RESTRICT|WITH\s+GRANT\s+OPTION)\b/gi, "")
      .replaceAll('"', "")
      .trim()
      .toLowerCase();

    if (PROTECTED_ROLES.has(role)) {
      roles.push(role);
    }
  }

  return roles;
}

function expandOnlyAnnotation(sql) {
  return (
    leadingCommentLines(sql).find((line) => {
      const contract = CONTRACT_ANNOTATION_RE.exec(line);

      if (
        contract &&
        /\bafter-release=[A-Za-z0-9._-]+\b/.test(contract[1]) &&
        hasIssueKey(contract[1])
      ) {
        return true;
      }

      const exception = EXPAND_EXCEPTION_RE.exec(line);

      return exception !== null && hasIssueAndReason(exception[1]);
    }) ?? null
  );
}

export function hasExpandOnlyAnnotation(sql) {
  return expandOnlyAnnotation(sql) !== null;
}

export function extractDefinedFunctionNames(sql) {
  const cleaned = stripCommentsAndLiteralsFromSql(sql);
  const statements = splitStatementsWithLines(cleaned);
  const defined = new Set();

  const createRe =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;

  for (const { text } of statements) {
    const signature = extractCreateFunctionSignature(
      text.trim(),
      createRe,
      true,
    );

    if (signature) {
      defined.add(signature);
    }
  }

  return defined;
}

const DROP_NAMED_RE = new RegExp(
  `^DROP\\s+(?:IF\\s+EXISTS\\s+)?${IDENTIFIER_SOURCE}`,
  "i",
);

const RENAME_RE = new RegExp(
  `^RENAME\\s+(?:COLUMN\\b|TO\\b|CONSTRAINT\\b|(?:${IDENTIFIER_SOURCE}\\s+TO\\b))`,
  "i",
);

const ALTER_COLUMN_TYPE_RE = new RegExp(
  `^ALTER\\s+(?:COLUMN\\s+)?${IDENTIFIER_SOURCE}\\s+(?:SET\\s+DATA\\s+)?TYPE\\b`,
  "i",
);

function analyzeAlterTableActions(trimmed) {
  const headerMatch = ALTER_TABLE_RE.exec(trimmed);

  if (!headerMatch) {
    return { unparsed: true };
  }

  const actionsText = headerMatch[2];
  let hasDropColumn = false;
  let hasRename = false;
  let hasAlterColumnType = false;

  for (const rawAction of splitTopLevelCommas(actionsText)) {
    const action = rawAction.trim();

    if (!action) {
      continue;
    }

    if (
      /^DROP\s+COLUMN\b/i.test(action) ||
      (DROP_NAMED_RE.test(action) &&
        !/^DROP\s+(?:CONSTRAINT|INDEX|TRIGGER|RULE|POLICY|DEFAULT|NOT\s+NULL|EXPRESSION|IDENTITY)\b/i.test(
          action,
        ))
    ) {
      hasDropColumn = true;
    }

    if (RENAME_RE.test(action)) {
      hasRename = true;
    }

    if (ALTER_COLUMN_TYPE_RE.test(action)) {
      hasAlterColumnType = true;
    }
  }

  return { unparsed: false, hasDropColumn, hasRename, hasAlterColumnType };
}

function mayNameSameType(left, right) {
  return (
    left === right ||
    left === `public.${right}` ||
    right === `public.${left}` ||
    left === `pg_catalog.${right}` ||
    right === `pg_catalog.${left}`
  );
}

const OBJECT_TOKENS = new RegExp(`${IDENTIFIER_SOURCE}|\\S`, "g");

const OBJECT_KINDS = new Set([
  "trigger",
  "policy",
  "index",
  "view",
  "materialized_view",
  "type",
  "sequence",
  "schema",
  "table",
]);

function objectTokens(text) {
  return (text.match(OBJECT_TOKENS) ?? []).map((token) =>
    token.startsWith('"')
      ? token
      : token.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase()),
  );
}

function readObjectName(tokens, state, schema = false) {
  const first = normalizeQualifiedName(tokens.shift() ?? "");

  if (schema) {
    return first;
  }

  if (tokens[0] === ".") {
    tokens.shift();

    return `${first}.${normalizeQualifiedName(tokens.shift() ?? "")}`;
  }

  return state.changedPath ? null : `public.${first}`;
}

function take(tokens, ...words) {
  if (!words.every((word, i) => tokens[i] === word)) {
    return false;
  }

  tokens.splice(0, words.length);

  return true;
}

const PATH_CHANGE =
  /^(?:SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:search_path|SCHEMA)|RESET\s+(?:search_path|ALL)|CREATE\s+(?:GLOBAL\s+|LOCAL\s+)?TEMP(?:ORARY)?)\b/i;

function doCommands(text, bodies) {
  const body = /^DO\b[^$]*\$(\d+)\$/i.exec(text);

  if (!body) {
    return null;
  }

  const block = bodies[Number(body[1])];
  const cleaned = stripCommentsAndLiteralsFromSql(block.text, []);

  const possible =
    !/^\s*BEGIN\b/i.test(cleaned) ||
    /\b(?:THEN|CASE|LOOP|RETURN|EXIT|CONTINUE|EXCEPTION|EXECUTE(?!\s+(?:FUNCTION|PROCEDURE)\b))\b/i.test(
      cleaned,
    );

  const commands = [];

  for (const part of splitStatementsWithLines(cleaned)) {
    const outsideNames = part.text.replaceAll(/"(?:[^"]|"")*"/g, (name) =>
      "_".repeat(name.length),
    );

    const prefix =
      /(?:^|\b(?:BEGIN|THEN|ELSE|LOOP)\b)\s*(?=(?:DROP|REVOKE|GRANT|CREATE|ALTER|SET|RESET|COMMIT|ROLLBACK)\b)/i.exec(
        outsideNames,
      );

    if (!prefix) {
      continue;
    }

    const start = prefix.index + prefix[0].length;
    const offset = part.text.slice(0, start).trimStart().split("\n").length - 1;
    commands.push({
      text: part.text.slice(start).trimEnd(),
      line: block.line + part.line - 1 + offset,
      possible,
    });
  }

  return commands;
}

function* priorCommands(sql) {
  const bodies = [];
  const cleaned = stripCommentsAndLiteralsFromSql(sql, bodies);

  for (const part of splitStatementsWithLines(cleaned)) {
    const text = part.text.trim();
    yield* doCommands(text, bodies) ?? [{ text }];
  }
}

function indexBuild(text, state) {
  if (!/^CREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(text)) {
    return null;
  }

  const tokens = objectTokens(text);
  take(tokens, "create");
  const unique = take(tokens, "unique");
  take(tokens, "index");
  const concurrent = take(tokens, "concurrently");
  const guarded = take(tokens, "if", "not", "exists");
  const name = normalizeQualifiedName(tokens.shift() ?? "");

  if (!take(tokens, "on")) {
    return null;
  }

  const only = take(tokens, "only");

  const schema =
    tokens[1] === "." ? normalizeQualifiedName(tokens[0]) : "public";

  const table = readObjectName(tokens, state);

  return {
    name,
    target: table && `${schema}.${name}`,
    table,
    unique,
    only,
    guarded,
    concurrent,
    definition: tokens,
  };
}

function matchesPriorIndex(build, earlierSql) {
  for (const sql of earlierSql ?? []) {
    if (!sql.toLowerCase().includes(build.name.toLowerCase())) {
      continue;
    }

    const state = { changedPath: false };

    for (const { text } of priorCommands(sql)) {
      if (PATH_CHANGE.test(text)) {
        state.changedPath = true;
      }

      const prior = indexBuild(text, state);

      if (prior?.name !== build.name) {
        continue;
      }

      if (!prior.table) {
        return false;
      }

      if (
        prior.target === build.target &&
        (prior.table !== build.table ||
          prior.unique !== build.unique ||
          prior.only !== build.only ||
          prior.definition.some((token) => token === "'" || token === "$") ||
          JSON.stringify(prior.definition) !== JSON.stringify(build.definition))
      ) {
        return false;
      }
    }
  }

  return true;
}

function isNewConcurrentIndexPair(statements, earlierSql) {
  if (!earlierSql || statements.length !== 2) {
    return false;
  }

  const dropFirst = /^\s*DROP\s+INDEX\b/i.test(statements[0].text);
  const drop = statements[dropFirst ? 0 : 1];

  if (!/^\s*DROP\s+INDEX\b/i.test(drop.text)) {
    return false;
  }

  const tokens = objectTokens(drop.text);

  if (!take(tokens, "drop", "index", "concurrently", "if", "exists")) {
    return false;
  }

  const state = { changedPath: false };
  const target = readObjectName(tokens, state);

  if (tokens.length) {
    return false;
  }

  const build = indexBuild(statements[dropFirst ? 1 : 0].text.trim(), state);

  return (
    build?.concurrent &&
    !build.guarded &&
    target === build.target &&
    !earlierSql.some((sql) =>
      sql.toLowerCase().includes(build.name.toLowerCase()),
    )
  );
}

function readPrivileges(tokens) {
  const privileges = [];

  do {
    const name = tokens.shift();

    if (name === "all") {
      take(tokens, "privileges");
    }

    if (take(tokens, "(")) {
      do {
        privileges.push({
          name,
          column: normalizeQualifiedName(tokens.shift() ?? ""),
        });
      } while (take(tokens, ","));

      if (!take(tokens, ")")) {
        return [];
      }
    } else {
      privileges.push({ name, column: null });
    }
  } while (take(tokens, ","));

  return privileges;
}

function readBulkKind(tokens) {
  if (take(tokens, "all", "tables", "in", "schema")) {
    return "table";
  }

  return take(tokens, "all", "sequences", "in", "schema") ? "sequence" : null;
}

function readAccess(tokens, state, revoke) {
  const optionOnly = revoke && take(tokens, "grant", "option", "for");
  const privileges = readPrivileges(tokens);

  if (!take(tokens, "on")) {
    return;
  }

  const bulk = readBulkKind(tokens);

  const kind =
    bulk ??
    (["schema", "sequence", "table"].includes(tokens[0])
      ? tokens.shift()
      : "table");

  const objects = [];

  do {
    const raw = tokens[0];

    const name = readObjectName(
      tokens,
      state,
      Boolean(bulk) || kind === "schema",
    );

    const target = bulk
      ? `ALL ${kind.toUpperCase()}S IN SCHEMA ${name}`
      : (name ?? raw);

    objects.push({ target, certain: Boolean(name) });
  } while (take(tokens, ","));

  if (!take(tokens, revoke ? "from" : "to")) {
    return;
  }

  const roles = [];

  do {
    take(tokens, "group");
    const role = normalizeQualifiedName(tokens.shift() ?? "");

    if (OBJECT_ROLES.has(role)) {
      roles.push(role);
    }
  } while (take(tokens, ","));

  const withOption = take(tokens, "with", "grant", "option");
  const cascade = revoke && tokens.at(-1) === "cascade";

  return {
    bulk,
    kind,
    privileges,
    objects,
    roles,
    withOption,
    optionOnly,
    cascade,
  };
}

function coversPrivilege(access, needed) {
  return (
    (!needed.optionOnly || access.withOption) &&
    access.privileges.some(
      ({ name, column }) =>
        (name === "all" || name === needed.name) &&
        (!column || column === needed.column),
    )
  );
}

function isFresh(state, kind, target) {
  return (
    state.fresh.has(`${kind} ${target}`) ||
    (kind === "table" &&
      (state.fresh.has(`view ${target}`) ||
        state.fresh.has(`materialized_view ${target}`)))
  );
}

const SCHEMA_PRIVILEGES = ["usage", "create"];

const PLATFORM_SCHEMAS = new Set([
  "public",
  "auth",
  "storage",
  "extensions",
  "graphql",
  "graphql_public",
  "realtime",
  "vault",
  "supabase_migrations",
  "net",
  "supabase_functions",
]);

function schemaOwnerChange(text) {
  if (/^CREATE\s+SCHEMA\b/i.test(text)) {
    const tokens = objectTokens(text);
    take(tokens, "create", "schema");
    take(tokens, "if", "not", "exists");

    if (take(tokens, "authorization")) {
      const owner = normalizeQualifiedName(tokens.shift() ?? "");

      return OBJECT_ROLES.has(owner) ? { target: owner, owner } : null;
    }

    const target = normalizeQualifiedName(tokens.shift() ?? "");

    if (target && take(tokens, "authorization")) {
      const owner = normalizeQualifiedName(tokens.shift() ?? "");

      return OBJECT_ROLES.has(owner) ? { target, owner } : null;
    }

    return null;
  }

  if (/^ALTER\s+SCHEMA\b/i.test(text)) {
    const tokens = objectTokens(text);
    take(tokens, "alter", "schema");
    const target = normalizeQualifiedName(tokens.shift() ?? "");

    if (target && take(tokens, "owner", "to")) {
      const owner = normalizeQualifiedName(tokens.shift() ?? "");

      return OBJECT_ROLES.has(owner) ? { target, owner } : null;
    }

    if (target && take(tokens, "rename", "to")) {
      const renameTo = normalizeQualifiedName(tokens.shift() ?? "");

      return renameTo ? { renameFrom: target, renameTo } : null;
    }
  }

  return null;
}

const SCHEMA_TX_CONTROL =
  /^(?:BEGIN|START\s+TRANSACTION|SAVEPOINT|RELEASE(?:\s+SAVEPOINT)?|ROLLBACK(?:\s+(?:WORK|TRANSACTION))?\s+TO(?:\s+SAVEPOINT)?|(?:COMMIT|END|ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?)\b/i;

function pushSchemaAccessCommand(commands, text, state, possible) {
  if (PATH_CHANGE.test(text)) {
    state.changedPath = true;
  }

  const ownership = schemaOwnerChange(text);

  if (ownership) {
    commands.push({ ...ownership, possible });

    return;
  }

  if (
    /^ALTER\s+DEFAULT\s+PRIVILEGES\b[\s\S]*\bGRANT\b[\s\S]*\bON\s+SCHEMAS\b/i.test(
      text,
    )
  ) {
    commands.push({ defaults: true, text: text.toLowerCase(), possible });

    return;
  }

  const verb = /^(GRANT|REVOKE)\b/i.exec(text)?.[1].toLowerCase();

  if (!verb) {
    return;
  }

  const access = readAccess(
    objectTokens(text).slice(1),
    state,
    verb === "revoke",
  );

  if (access?.kind === "schema" && !access.bulk) {
    commands.push({ ...access, revoke: verb === "revoke", possible });
  }
}

function schemaAccessCommands(sql) {
  const cached = schemaAccessCache.get(sql);

  if (cached) {
    return cached;
  }

  const commands = [];
  const state = { changedPath: false };
  const bodies = [];
  const cleaned = stripCommentsAndLiteralsFromSql(sql, bodies);

  for (const part of splitStatementsWithLines(cleaned)) {
    const text = part.text.trim();
    const nested = doCommands(text, bodies);

    if (!nested) {
      if (SCHEMA_TX_CONTROL.test(text)) {
        commands.push({ control: text });
        continue;
      }

      pushSchemaAccessCommand(commands, text, state, false);
      continue;
    }

    commands.push({ doStart: true });

    for (const step of nested) {
      if (/^(?:COMMIT|ROLLBACK)\b/i.test(step.text)) {
        commands.push({ doControl: step.text, possible: step.possible });
        continue;
      }

      pushSchemaAccessCommand(commands, step.text, state, step.possible);
    }

    commands.push({ doEnd: true });
  }

  schemaAccessCache.set(sql, commands);

  return commands;
}

const schemaAccessCache = new Map();

function mergeSchemaHeldState(target, source) {
  for (const schema of source.heldSchemas) {
    target.heldSchemas.add(schema);
  }

  target.defaultHeld ||= source.defaultHeld;
}

function heldInEarlierSql(target, role, privilege, earlierSql) {
  if (role === "postgres" || PLATFORM_SCHEMAS.has(target)) {
    return true;
  }

  const txState = {
    heldSchemas: new Set(PLATFORM_SCHEMAS),
    defaultHeld: false,
  };

  for (const sql of earlierSql ?? []) {
    const lower = sql.toLowerCase();

    if (
      !/\bschema/.test(lower) ||
      (!lower.includes(role) && !/\brename\b/.test(lower))
    ) {
      continue;
    }

    const tx = transactionTracker(txState);
    let doStartState = null;

    for (const command of schemaAccessCommands(sql)) {
      if (command.control) {
        tx.consume(command.control);
        continue;
      }

      if (command.doStart) {
        doStartState = tx.active ? null : structuredClone(txState);
        continue;
      }

      if (command.doEnd) {
        doStartState = null;
        continue;
      }

      if (command.doControl) {
        if (doStartState !== null) {
          if (/^ROLLBACK\b/i.test(command.doControl)) {
            if (command.possible) {
              mergeSchemaHeldState(txState, doStartState);
            } else {
              Object.assign(txState, structuredClone(doStartState));
            }
          }

          doStartState = structuredClone(txState);
        }

        continue;
      }

      if (command.renameFrom && command.renameTo) {
        if (txState.heldSchemas.has(command.renameFrom)) {
          txState.heldSchemas.add(command.renameTo);

          if (!command.possible) {
            txState.heldSchemas.delete(command.renameFrom);
          }
        }

        continue;
      }

      if (command.owner) {
        if (command.owner === role) {
          txState.heldSchemas.add(command.target);
        }

        continue;
      }

      if (command.defaults) {
        txState.defaultHeld ||= new RegExp(
          `\\bto\\b[\\s\\S]*\\b${role}\\b`,
        ).test(command.text);
        continue;
      }

      if (
        !command.roles.includes(role) ||
        !command.privileges.some(
          ({ name }) => name === privilege || name === "all",
        )
      ) {
        continue;
      }

      for (const object of command.objects) {
        if (!command.revoke) {
          txState.heldSchemas.add(object.target);
        } else if (!command.possible && !command.optionOnly) {
          txState.heldSchemas.delete(object.target);
        }
      }
    }

    if (tx.active) {
      const beforeRollback = structuredClone(txState);
      tx.consume("ROLLBACK");
      mergeSchemaHeldState(txState, beforeRollback);
    }
  }

  return txState.defaultHeld || txState.heldSchemas.has(target);
}

function schemaPrivilegeNames(privileges) {
  return privileges.flatMap(({ name }) =>
    name === "all" ? SCHEMA_PRIVILEGES : [name],
  );
}

function trackTemporarySchemaGrants(
  access,
  state,
  revoke,
  possible,
  inTransaction,
) {
  const { bulk, kind, objects, roles, privileges, optionOnly, cascade } =
    access;

  if (kind !== "schema" || bulk) {
    return;
  }

  for (const { target, certain } of objects) {
    if (!certain) {
      continue;
    }

    for (const role of roles) {
      for (const name of schemaPrivilegeNames(privileges)) {
        const key = JSON.stringify([target, role, name]);

        const held =
          state.schemaRenamed ||
          (state.held.has(key)
            ? state.held.get(key)
            : heldInEarlierSql(target, role, name, state.earlierSql));

        if (!inTransaction) {
          if (!revoke) {
            state.held.set(key, true);
          } else if (!possible && !optionOnly) {
            state.held.set(key, false);
            state.temporary.delete(key);
          }

          continue;
        }

        if (possible) {
          if (!revoke) {
            state.held.set(key, true);
          }

          continue;
        }

        if (!state.txStart.has(key)) {
          state.txStart.set(key, held);
        }

        if (revoke) {
          if (!optionOnly) {
            state.held.set(key, false);
          }
        } else {
          state.held.set(key, true);

          if (state.txStart.get(key) === false) {
            state.temporary.add(key);
          }
        }

        if (revoke && (cascade || optionOnly)) {
          state.temporary.delete(key);
        }
      }
    }
  }
}

function isTemporarySchemaGrant(state, kind, target, role, privilege) {
  return (
    kind === "schema" &&
    !privilege.optionOnly &&
    !privilege.column &&
    state.temporary.has(JSON.stringify([target, role, privilege.name]))
  );
}

function trackPrivileges(tokens, state, line, revoke, possible, inTransaction) {
  const access = readAccess(tokens, state, revoke);

  if (!access) {
    return;
  }

  trackTemporarySchemaGrants(access, state, revoke, possible, inTransaction);

  if (!revoke && possible) {
    return;
  }

  const { bulk, kind, objects, roles, privileges, optionOnly, cascade } =
    access;

  for (const { target, certain } of objects) {
    if (!certain && !revoke) {
      continue;
    }

    if (!bulk && !cascade && isFresh(state, kind, target)) {
      continue;
    }

    if (!revoke && kind === "table" && !bulk) {
      const view = state.rebuiltViews.get(target);

      if (view) {
        view.needed = view.needed.filter(
          (p) => !roles.includes(p.role) || !coversPrivilege(access, p),
        );
      }
    }

    for (const role of roles) {
      const key = JSON.stringify([kind, target, role]);
      const pending = state.revokes.get(key) ?? [];

      if (revoke) {
        for (const { name, column } of privileges) {
          if (
            !cascade &&
            isTemporarySchemaGrant(state, kind, target, role, {
              name,
              column,
              optionOnly,
            })
          ) {
            continue;
          }

          if (
            !cascade &&
            pending.some(
              (p) =>
                p.name === name &&
                p.column === column &&
                p.optionOnly === optionOnly,
            )
          ) {
            continue;
          }

          const privilege = name.toUpperCase() + (column ? ` (${column})` : "");
          pending.push({
            name,
            column,
            optionOnly,
            certain: certain && !cascade,
            finding: {
              kind: `REVOKE_${kind.toUpperCase()}`,
              line,
              detail: `REVOKE ${optionOnly ? "GRANT OPTION FOR " : ""}${privilege} ON ${target} FROM ${role}${cascade ? " CASCADE" : ""}`,
            },
          });
        }

        state.revokes.set(key, pending);
      } else {
        state.revokes.set(
          key,
          pending.filter((p) => !p.certain || !coversPrivilege(access, p)),
        );
      }
    }
  }
}

const ROLE_CHANGE =
  /^(?:SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:ROLE|SESSION\s+AUTHORIZATION)|RESET\s+(?:ROLE|SESSION\s+AUTHORIZATION|ALL))\b/i;

const VIEW_OWNER =
  /^ALTER\s+(?:(?:MATERIALIZED\s+)?VIEW|TABLE)\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(?=[\s\S]*\bOWNER\s+TO\b)/i;

const VIEW_CREATE =
  /^CREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:RECURSIVE|MATERIALIZED)\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?/i;

function priorViewAccess(target, earlierSql) {
  const [schema, , name] = objectTokens(target);
  const needed = [];
  let known = false;
  let uncertain = false;

  for (const sql of earlierSql ?? []) {
    if (!/\b(?:VIEW|GRANT|OWNER)\b/i.test(sql)) {
      continue;
    }

    const state = { changedPath: false };
    let roleChanged = false;

    for (const { text } of priorCommands(sql)) {
      if (PATH_CHANGE.test(text)) {
        state.changedPath = true;
      }

      if (ROLE_CHANGE.test(text)) {
        roleChanged = true;
      }

      const head = VIEW_CREATE.exec(text) ?? VIEW_OWNER.exec(text);

      if (head) {
        const tokens = objectTokens(text.slice(head[0].length));
        const local = normalizeQualifiedName(tokens[0] ?? "");
        const view = readObjectName(tokens, state);

        if (view === target || (!view && local === name)) {
          known = true;

          if (!view || roleChanged || VIEW_OWNER.test(text)) {
            uncertain = true;
          }
        }

        continue;
      }

      if (
        /^ALTER\s+DEFAULT\s+PRIVILEGES\b[\s\S]*\bGRANT\b[\s\S]*\bON\s+TABLES\b/i.test(
          text,
        )
      ) {
        const scope = /\bIN\s+SCHEMA\s+([\s\S]*?)\s+GRANT\b/i.exec(text);

        if (
          !scope ||
          splitTopLevelCommas(scope[1])
            .map(normalizeQualifiedName)
            .includes(schema)
        ) {
          uncertain = true;
        }

        continue;
      }

      if (!/^GRANT\b/i.test(text)) {
        continue;
      }

      const access = readAccess(objectTokens(text).slice(1), state, false);

      if (access?.kind !== "table") {
        continue;
      }

      for (const object of access.objects) {
        if (access.bulk) {
          if (object.target !== `ALL TABLES IN SCHEMA ${schema}`) {
            continue;
          }
        } else if (
          !object.certain &&
          normalizeQualifiedName(object.target) === name
        ) {
          known = true;
          uncertain = true;
        } else if (object.target === target) {
          known = true;
        } else {
          continue;
        }

        for (const role of access.roles) {
          for (const privilege of access.privileges) {
            needed.push({ ...privilege, role, optionOnly: access.withOption });
          }
        }
      }
    }
  }

  if (!known && !needed.length) {
    return null;
  }

  return { needed, uncertain: uncertain || !needed.length };
}

function findObjectChanges(statements, bodies, earlierSql) {
  if (isNewConcurrentIndexPair(statements, earlierSql)) {
    return [];
  }

  const findings = [];

  const state = {
    fresh: new Set(),
    drops: new Map(),
    unresolved: [],
    rebuiltViews: new Map(),
    revokes: new Map(),
    held: new Map(),
    txStart: new Map(),
    temporary: new Set(),
    changedPath: false,
    changedRole: false,
    schemaRenamed: false,
  };

  Object.defineProperty(state, "earlierSql", {
    value: earlierSql,
    enumerable: false,
  });

  let transaction = transactionTracker(state);

  const finish = () => {
    findings.push(...state.drops.values(), ...state.unresolved);

    for (const { finding, needed, uncertain } of state.rebuiltViews.values()) {
      if (!uncertain && !needed.length) {
        continue;
      }

      const access = uncertain
        ? "review prior owner and grants"
        : `restore ${needed
            .map(
              (p) =>
                `${p.name.toUpperCase()}${p.column ? ` (${p.column})` : ""} TO ${p.role}${p.optionOnly ? " WITH GRANT OPTION" : ""}`,
            )
            .join(", ")}`;

      findings.push({ ...finding, detail: `${finding.detail} — ${access}` });
    }

    for (const group of state.revokes.values()) {
      for (const { finding } of group) {
        findings.push(finding);
      }
    }

    state.drops.clear();
    state.unresolved.length = 0;
    state.rebuiltViews.clear();
    state.revokes.clear();
    state.fresh.clear();
    state.txStart.clear();
    state.temporary.clear();
  };

  const command = (text, line, possible = false) => {
    if (ROLE_CHANGE.test(text)) {
      state.changedRole = true;
    }

    const owner = VIEW_OWNER.exec(text);

    if (owner && state.rebuiltViews.size) {
      const target = readObjectName(
        objectTokens(text.slice(owner[0].length)),
        state,
      );

      for (const [name, view] of state.rebuiltViews) {
        if (!target || name === target) {
          view.uncertain = true;
        }
      }
    }

    if (/^ALTER\b[\s\S]*\b(?:RENAME|SET\s+SCHEMA)\b/i.test(text)) {
      state.fresh.clear();

      if (schemaOwnerChange(text)?.renameTo) {
        state.schemaRenamed = true;
        state.temporary.clear();
      }

      return;
    }

    if (PATH_CHANGE.test(text)) {
      state.changedPath = true;

      return;
    }

    const ownership = schemaOwnerChange(text);

    if (ownership?.owner) {
      for (const name of SCHEMA_PRIVILEGES) {
        const key = JSON.stringify([ownership.target, ownership.owner, name]);
        state.held.set(key, true);
        state.temporary.delete(key);

        if (transaction.active && !state.txStart.has(key)) {
          state.txStart.set(key, true);
        }
      }
    }

    if (!/^(?:DROP|CREATE|REVOKE|GRANT)\b/i.test(text)) {
      return;
    }

    if (/^CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\b/i.test(text)) {
      return;
    }

    const tokens = objectTokens(text);
    const verb = tokens.shift();

    if (verb === "revoke" || verb === "grant") {
      trackPrivileges(
        tokens,
        state,
        line,
        verb === "revoke",
        possible,
        transaction.active,
      );

      return;
    }

    const create = verb === "create";

    if (create && possible) {
      return;
    }

    const replace = create && take(tokens, "or", "replace");

    if (
      create &&
      ["constraint", "unique", "unlogged", "recursive"].includes(tokens[0])
    ) {
      tokens.shift();
    }

    const kind = take(tokens, "materialized", "view")
      ? "materialized_view"
      : tokens.shift();

    if (!OBJECT_KINDS.has(kind) || (!create && kind === "table")) {
      return;
    }

    const concurrent = kind === "index" && take(tokens, "concurrently");

    if (create && take(tokens, "if", "not", "exists")) {
      return;
    }

    if (create && kind === "schema" && take(tokens, "authorization")) {
      return;
    }

    if (!create) {
      take(tokens, "if", "exists");
    }

    const cascade =
      !create &&
      tokens.at(-1) === "cascade" &&
      tokens.length > 1 &&
      ![".", ",", "on"].includes(tokens.at(-2));

    const view = kind === "view" || kind === "materialized_view";

    do {
      let target;

      if (kind === "trigger" || kind === "policy") {
        const name = normalizeQualifiedName(tokens.shift() ?? "");
        const on = tokens.indexOf("on");

        if (on === -1) {
          return;
        }

        tokens.splice(0, on + 1);
        const table = readObjectName(tokens, state);
        target = table && `${name} ON ${table}`;
      } else if (create && kind === "index") {
        const build = indexBuild(text, state);

        if (!build?.target) {
          return;
        }

        const drop = state.drops.get(`index ${build.target}`);

        if (drop && !matchesPriorIndex(build, earlierSql)) {
          drop.detail +=
            " — cannot verify the earlier table, uniqueness, keys or predicate";

          return;
        }

        target = build.target;
      } else {
        target = readObjectName(tokens, state, kind === "schema");
      }

      const key = `${kind} ${target}`;

      if (create) {
        if (!target || concurrent) {
          return;
        }

        const finding = state.drops.get(key);

        if (finding && view) {
          const prior = priorViewAccess(target, earlierSql);

          if (prior) {
            if (state.changedRole) {
              prior.uncertain = true;
            }

            state.rebuiltViews.set(target, { finding, ...prior });
          }
        }

        if (!state.drops.delete(key) && !replace) {
          state.fresh.add(key);
        }

        return;
      }

      if (view) {
        state.rebuiltViews.delete(target);
      }

      if (target && state.fresh.delete(key) && !cascade) {
        continue;
      }

      const finding = {
        kind: `DROP_${kind.toUpperCase()}`,
        line,
        detail: target
          ? `DROP ${kind.replace("_", " ").toUpperCase()} ${
              target
            }${cascade ? " CASCADE" : ""}`
          : text,
      };

      if (!target || concurrent || cascade) {
        state.unresolved.push(finding);
      } else if (!state.drops.has(key)) {
        state.drops.set(key, finding);
      }
    } while (take(tokens, ","));
  };

  for (const piece of statements) {
    const text = piece.text.trim();

    if (!transaction.active && /^(?:BEGIN|START\s+TRANSACTION)\b/i.test(text)) {
      finish();
    }

    if (transaction.consume(text)) {
      if (/^(?:COMMIT|END)\b/i.test(text)) {
        finish();

        if (transaction.active) {
          transaction = transactionTracker(state);
          transaction.consume("BEGIN");
        }
      }

      continue;
    }

    if (
      /^(?:(?:CREATE|DROP)\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|REINDEX\b.*\bCONCURRENTLY)\b/i.test(
        text,
      )
    ) {
      finish();
    }

    const commands = doCommands(text, bodies);

    if (!commands) {
      command(text, piece.line);
      continue;
    }

    const rollback = commands.some((part) => /^ROLLBACK\b/i.test(part.text));
    let start = rollback && structuredClone(state);

    for (const part of commands) {
      if (/^(?:COMMIT|ROLLBACK)\b/i.test(part.text)) {
        if (!part.possible && /^ROLLBACK\b/i.test(part.text)) {
          Object.assign(state, start);
        } else {
          finish();
        }

        if (rollback) {
          start = structuredClone(state);
        }
      } else {
        command(part.text, part.line, part.possible);
      }
    }
  }

  finish();

  return findings;
}

export function findDestructiveStatements(
  sql,
  { existingFunctions, earlierSql } = {},
) {
  const cleaned = stripCommentsAndLiteralsFromSql(sql);
  const statements = splitStatementsWithLines(cleaned);
  const bodies = [];

  const objectStatements = statements.some(({ text }) => /^\s*DO\b/i.test(text))
    ? splitStatementsWithLines(stripCommentsAndLiteralsFromSql(sql, bodies))
    : statements;

  const findings = findObjectChanges(objectStatements, bodies, earlierSql);
  const freshlyCreatedFunctions = new Set();
  const pendingRevokes = new Map();

  const flushPendingRevokes = () => {
    for (const revoke of pendingRevokes.values()) {
      findings.push({
        kind: "REVOKE_FUNCTION_EXECUTE",
        line: revoke.line,
        detail: `REVOKE ON FUNCTION ${revoke.signature} FROM ${revoke.role} without matching GRANT EXECUTE`,
      });
    }

    pendingRevokes.clear();
  };

  const existingByName = new Map();

  for (const signature of existingFunctions ?? []) {
    const open = signature.indexOf("(");
    const name = signature.slice(0, open);
    const overloads = existingByName.get(name) ?? [];
    overloads.push(splitTopLevelCommas(signature.slice(open + 1, -1)));
    existingByName.set(name, overloads);
  }

  const createFreshRe =
    /^CREATE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;

  const createOrReplaceRe =
    /^CREATE\s+OR\s+REPLACE\s+FUNCTION\s+((?:"?[A-Za-z_][A-Za-z0-9_]*"?\s*\.\s*)?"?[A-Za-z_][A-Za-z0-9_]*"?)\s*\(/i;

  let inTransaction = false;
  let transaction = { savepointLine: null, protectedGrant: false };

  const closeTransaction = () => {
    if (transaction.savepointLine !== null && transaction.protectedGrant) {
      findings.push({
        kind: "SAVEPOINT_WITH_PROTECTED_GRANT",
        line: transaction.savepointLine,
        detail:
          "a savepoint shares a transaction with a GRANT or REVOKE of EXECUTE to authenticated or service_role; ROLLBACK TO can undo the re-grant and commit the revoke",
      });
    }

    transaction = { savepointLine: null, protectedGrant: false };
  };

  for (const { text, line } of statements) {
    const trimmed = text.trim();

    if (/^(?:BEGIN|START\s+TRANSACTION)\b/i.test(trimmed)) {
      if (!inTransaction) {
        closeTransaction();
      }

      inTransaction = true;
      continue;
    }

    if (
      /^(?:SAVEPOINT\b|RELEASE\b|ROLLBACK\s+(?:(?:WORK|TRANSACTION)\s+)?TO\b)/i.test(
        trimmed,
      )
    ) {
      if (transaction.savepointLine === null) {
        transaction.savepointLine = line;
      }

      continue;
    }

    if (
      /^(?:COMMIT|END)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
        trimmed,
      )
    ) {
      flushPendingRevokes();
      closeTransaction();
      inTransaction = /\bAND\s+CHAIN$/i.test(trimmed);
      continue;
    }

    if (
      /^(?:ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(?:NO\s+)?CHAIN)?$/i.test(
        trimmed,
      )
    ) {
      closeTransaction();
      inTransaction = /\bAND\s+CHAIN$/i.test(trimmed);
      continue;
    }

    const createFreshSignature = extractCreateFunctionSignature(
      trimmed,
      createFreshRe,
    );

    if (createFreshSignature) {
      freshlyCreatedFunctions.add(createFreshSignature);
      continue;
    }

    const createOrReplaceSignature = extractCreateFunctionSignature(
      trimmed,
      createOrReplaceRe,
    );

    if (createOrReplaceSignature) {
      if (existingFunctions) {
        const identity = extractCreateFunctionSignature(
          trimmed,
          createOrReplaceRe,
          true,
        );

        const open = identity.indexOf("(");
        const parameters = splitTopLevelCommas(identity.slice(open + 1, -1));
        const overloads = existingByName.get(identity.slice(0, open)) ?? [];

        if (
          !overloads.some(
            (args) =>
              args.length === parameters.length &&
              args.every((arg, index) =>
                mayNameSameType(arg, parameters[index]),
              ),
          )
        ) {
          freshlyCreatedFunctions.add(createOrReplaceSignature);
        }
      }

      continue;
    }

    if (/\bDROP\s+FUNCTION\b/i.test(trimmed)) {
      findings.push({
        kind: "DROP_FUNCTION",
        line,
        detail: trimmed.replaceAll(/\s+/g, " ").slice(0, 140),
      });
      continue;
    }

    if (/\bDROP\s+TABLE\b/i.test(trimmed)) {
      findings.push({
        kind: "DROP_TABLE",
        line,
        detail: trimmed.replaceAll(/\s+/g, " ").slice(0, 140),
      });
      continue;
    }

    if (/^ALTER\s+TABLE\b/i.test(trimmed)) {
      const { unparsed, hasDropColumn, hasRename, hasAlterColumnType } =
        analyzeAlterTableActions(trimmed);

      if (unparsed) {
        findings.push({
          kind: "ALTER_TABLE_UNPARSED",
          line,
          detail: `ALTER TABLE header the gate cannot parse: ${trimmed.replaceAll(/\s+/g, " ").slice(0, 120)}`,
        });
        continue;
      }

      if (hasDropColumn) {
        findings.push({
          kind: "DROP_COLUMN",
          line,
          detail: trimmed.replaceAll(/\s+/g, " ").slice(0, 140),
        });
      }

      if (hasRename) {
        findings.push({
          kind: "ALTER_TABLE_RENAME",
          line,
          detail: trimmed.replaceAll(/\s+/g, " ").slice(0, 140),
        });
      }

      if (hasAlterColumnType) {
        findings.push({
          kind: "ALTER_COLUMN_TYPE",
          line,
          detail: trimmed.replaceAll(/\s+/g, " ").slice(0, 140),
        });
      }

      continue;
    }

    const revokeMatch =
      /^REVOKE\s+(?:GRANT\s+OPTION\s+FOR\s+)?([\s\S]*?)\s+ON\s+FUNCTION\s+([\s\S]*?)\s+FROM\s+([\s\S]+)$/i.exec(
        trimmed,
      );

    if (revokeMatch) {
      const privileges = revokeMatch[1];

      if (/\b(?:ALL|EXECUTE)\b/i.test(privileges)) {
        const targets = extractFunctionTargets(revokeMatch[2]);
        const roles = extractProtectedRoles(revokeMatch[3]);

        if (roles.length > 0) {
          transaction.protectedGrant = true;
        }

        for (const target of targets) {
          if (target.hasArgs && freshlyCreatedFunctions.has(target.signature)) {
            continue;
          }

          for (const role of roles) {
            const key = `${target.signature}|${role}`;

            if (!pendingRevokes.has(key)) {
              pendingRevokes.set(key, {
                line,
                signature: target.signature,
                role,
              });
            }
          }
        }
      }

      continue;
    }

    const grantMatch =
      /^GRANT\s+([\s\S]*?)\s+ON\s+FUNCTION\s+([\s\S]*?)\s+TO\s+([\s\S]+)$/i.exec(
        trimmed,
      );

    if (grantMatch) {
      const privileges = grantMatch[1];

      if (/\b(?:ALL|EXECUTE)\b/i.test(privileges)) {
        const targets = extractFunctionTargets(grantMatch[2]);
        const roles = extractProtectedRoles(grantMatch[3]);

        if (roles.length > 0) {
          transaction.protectedGrant = true;
        }

        for (const target of targets) {
          for (const role of roles) {
            pendingRevokes.delete(`${target.signature}|${role}`);
          }
        }
      }
    }
  }

  flushPendingRevokes();
  closeTransaction();

  return findings.sort((a, b) => a.line - b.line);
}

function gitRefExists(repoRoot, ref) {
  try {
    execFileSync(
      "git",
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      {
        cwd: repoRoot,
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf-8",
      },
    );

    return true;
  } catch {
    return false;
  }
}

const PUSHED_REVISION_RE = /^(?!0{40}$)[0-9a-f]{40}$/;
const NEW_BRANCH_RE = /^0{40}$/;

function gitMergeBase(repoRoot, left, right) {
  try {
    return execFileSync("git", ["merge-base", left, right], {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function gitRevParse(repoRoot, ref) {
  try {
    return execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function resolvePushedFrom(repoRoot, pushedFrom) {
  if (pushedFrom === "missing-before") {
    return { failure: "the develop push is missing its before revision." };
  }

  if (PUSHED_REVISION_RE.test(pushedFrom)) {
    if (!gitRefExists(repoRoot, pushedFrom)) {
      return {
        failure: `the revision before the push, ${pushedFrom}, is not in this checkout; fetch the full history.`,
      };
    }

    return { ref: pushedFrom, explicit: true };
  }

  if (NEW_BRANCH_RE.test(pushedFrom)) {
    const mergeBase = gitRefExists(repoRoot, "origin/develop")
      ? gitMergeBase(repoRoot, "origin/develop", "HEAD")
      : "";

    if (!mergeBase || mergeBase === gitRevParse(repoRoot, "HEAD")) {
      return {
        failure:
          "this push has no revision before it and no earlier merge-base with origin/develop to check new migrations against.",
      };
    }

    return { ref: mergeBase, explicit: true };
  }

  return {
    failure: `MIGRATION_EXPAND_ONLY_PUSHED_FROM ${JSON.stringify(pushedFrom)} is not a revision.`,
  };
}

function resolveBaseRef(repoRoot, explicitBase, againstProduction, env) {
  if (explicitBase) {
    return { ref: explicitBase, explicit: true };
  }

  if (againstProduction) {
    return { ref: "origin/production", explicit: true };
  }

  const envBase = env.MIGRATION_EXPAND_ONLY_BASE?.trim();

  if (envBase) {
    return { ref: envBase, explicit: true };
  }

  const pushedFrom = env.MIGRATION_EXPAND_ONLY_PUSHED_FROM?.trim();

  if (pushedFrom) {
    return resolvePushedFrom(repoRoot, pushedFrom);
  }

  return { ref: "origin/develop", explicit: false };
}

function collectAddedMigrationFiles(repoRoot, baseRef) {
  const mergeBase = execFileSync("git", ["merge-base", baseRef, "HEAD"], {
    cwd: repoRoot,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

  const addedTracked = execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "--diff-filter=A",
      mergeBase,
      "--",
      "supabase/migrations",
    ],
    {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => FORWARD_MIGRATION_PATH_RE.test(file));

  const addedUntracked = execFileSync(
    "git",
    ["ls-files", "--others", "--exclude-standard", "--", "supabase/migrations"],
    {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => FORWARD_MIGRATION_PATH_RE.test(file));

  return [...new Set([...addedTracked, ...addedUntracked])].sort();
}

export function verifyMigrationExpandOnly({
  base,
  againstProduction = false,
  files,
  requireBase = false,
  repoRoot = defaultRepoRoot,
  env = process.env,
  log = console.log,
  error = console.error,
} = /**
 * @type {{
 *   base?: string,
 *   againstProduction?: boolean,
 *   files?: readonly string[],
 *   requireBase?: boolean,
 *   repoRoot?: string,
 *   env?: NodeJS.ProcessEnv,
 *   log?: (line: string) => void,
 *   error?: (line: string) => void
 * }}
 */ ({})) {
  let targetFiles;

  if (Array.isArray(files)) {
    targetFiles = files;
  } else {
    const resolved = resolveBaseRef(repoRoot, base, againstProduction, env);

    if (resolved.failure) {
      error(`migration-expand-only: ${resolved.failure}`);

      return {
        ok: false,
        skippedBase: false,
        checkedFiles: 0,
        violations: [],
        waived: [],
        lockViolations: [],
        reviewedLocks: [],
      };
    }

    if (!gitRefExists(repoRoot, resolved.ref)) {
      if (requireBase) {
        error(
          `migration-expand-only: base ref ${resolved.ref} is unavailable and --require-base was set.`,
        );

        return {
          ok: false,
          skippedBase: false,
          checkedFiles: 0,
          violations: [],
          waived: [],
          lockViolations: [],
          reviewedLocks: [],
        };
      }

      log(
        `migration-expand-only: base ref ${resolved.ref} is unavailable locally; skipping expand-only diff check.`,
      );

      return {
        ok: true,
        skippedBase: true,
        checkedFiles: 0,
        violations: [],
        waived: [],
        lockViolations: [],
        reviewedLocks: [],
      };
    }

    targetFiles = collectAddedMigrationFiles(repoRoot, resolved.ref);
  }

  const migrationsDir = path.join(repoRoot, "supabase", "migrations");
  const priorFunctions = new Set();
  const earlierSql = [];
  const lockState = createLockState();
  const history = [];

  const targetBasenames = new Set(
    targetFiles.map((file) => path.basename(file)),
  );

  if (existsSync(migrationsDir)) {
    const allMigrations = readdirSync(migrationsDir)
      .filter((name) => /^\d{14}_.+\.sql$/.test(name))
      .sort();

    for (const name of allMigrations) {
      if (targetBasenames.has(name)) {
        continue;
      }

      const priorSql = readFileSync(path.join(migrationsDir, name), "utf-8");

      for (const fnName of extractDefinedFunctionNames(priorSql)) {
        priorFunctions.add(fnName);
      }

      history.push({ name, sql: priorSql });
    }
  }

  const violations = [];
  const waived = [];
  const annotatedFiles = [];
  const lockViolations = [];
  const reviewedLocks = [];
  const reviewedFiles = [];
  const headerProblems = [];
  let nextHistory = 0;

  const ordered = [...targetFiles].sort((a, b) =>
    path.basename(a).localeCompare(path.basename(b)),
  );

  for (const file of ordered) {
    while (
      nextHistory < history.length &&
      history[nextHistory].name < path.basename(file)
    ) {
      const prior = history[nextHistory++].sql;
      findLockHazards(prior, { state: lockState });
      earlierSql.push(prior);
    }

    const fullPath = path.isAbsolute(file) ? file : path.join(repoRoot, file);
    const sql = readFileSync(fullPath, "utf-8");

    const annotation = expandOnlyAnnotation(sql);

    const findings = findDestructiveStatements(sql, {
      existingFunctions: priorFunctions,
      earlierSql,
    });

    if (annotation) {
      annotatedFiles.push({ file, annotation, count: findings.length });
    }

    for (const finding of findings) {
      const entry = {
        file,
        line: finding.line,
        kind: finding.kind,
        detail: finding.detail,
      };

      if (annotation) {
        waived.push(entry);
      } else {
        violations.push(entry);
      }
    }

    earlierSql.push(sql);

    for (const fnName of extractDefinedFunctionNames(sql)) {
      priorFunctions.add(fnName);
    }

    const hazards = findLockHazards(sql, { state: lockState });
    const header = hazards.length > 0 ? lockReviewedHeader(sql) : null;

    if (header) {
      reviewedFiles.push({ file, header, count: hazards.length });

      for (const hazard of hazards) {
        reviewedLocks.push({ file, ...hazard });
      }
    } else if (hazards.length > 0) {
      for (const hazard of hazards) {
        lockViolations.push({ file, ...hazard });
      }

      for (const problem of lockReviewedHeaderProblems(sql)) {
        headerProblems.push({ file, ...problem });
      }
    }
  }

  for (const { file, header, count } of reviewedFiles) {
    log(
      `migration-expand-only: ${file} carries '${header}'. Its reason must be true of each of the ${count} lock finding(s) it excuses:`,
    );

    for (const v of reviewedLocks.filter((locked) => locked.file === file)) {
      log(`  ${file}:${v.line} [${v.kind}] ${v.table}: ${v.detail} (reviewed)`);
    }
  }

  for (const { file, annotation, count } of annotatedFiles) {
    if (count === 0) {
      log(
        `migration-expand-only: ${file} carries '${annotation}' and waives no finding.`,
      );
      continue;
    }

    log(
      `migration-expand-only: ${file} carries '${annotation}'. Its reason must be true of each of the ${count} finding(s) it waives:`,
    );

    for (const v of waived.filter((finding) => finding.file === file)) {
      log(`  ${file}:${v.line} [${v.kind}] ${v.detail} (waived)`);
    }
  }

  if (violations.length > 0) {
    error(
      `migration-expand-only: found ${violations.length} unannotated destructive DDL statement(s) in new migration(s):`,
    );

    for (const v of violations) {
      error(`  ${v.file}:${v.line} [${v.kind}] ${v.detail}`);
    }

    error(
      "New migrations must be expand-only while the previous release is running. Add a header '-- CONTRACT-MIGRATION: after-release=<N> issue=AL-####' or '-- EXPAND-EXCEPTION: <reason> issue=AL-####' if intentionally contracting.",
    );
  }

  if (lockViolations.length > 0) {
    error(
      `migration-expand-only: found ${lockViolations.length} long lock(s) on large tables in new migration(s):`,
    );

    for (const v of lockViolations) {
      error(`  ${v.file}:${v.line} [${v.kind}] ${v.table}: ${v.detail}`);
      error(`    safe form: ${LOCK_KINDS[v.kind].safe}`);
    }

    for (const problem of headerProblems) {
      error(`  ${problem.file}:${problem.line}: ${problem.detail}`);
    }

    error(
      `Each finding has two ways out: write it in the safe form named above, or, when the lock is reviewed and acceptable, start the file with '${LOCK_REVIEWED_HEADER}'. The rule: ${LOCK_RULE_LOCATION}; the tables: LARGE_TABLES in scripts/lib/migration-locks.mjs.`,
    );
  }

  const ok = violations.length === 0 && lockViolations.length === 0;

  if (ok) {
    log(
      `migration-expand-only: checked ${targetFiles.length} new forward migration(s); 0 violations; ${waived.length} waived by an expand header; 0 lock findings; ${reviewedLocks.length} excused by a LOCK-REVIEWED header.`,
    );
  }

  return {
    ok,
    skippedBase: false,
    checkedFiles: targetFiles.length,
    violations,
    waived,
    lockViolations,
    reviewedLocks,
  };
}

function parseCliArgs(argv) {
  let base;
  let againstProduction = false;
  let requireBase = false;
  let files;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--against-production") {
      againstProduction = true;
    } else if (arg === "--require-base") {
      requireBase = true;
    } else if (arg === "--base") {
      base = argv[i + 1];

      if (!base) {
        throw new Error("--base requires a git ref argument.");
      }

      i += 1;
    } else if (arg === "--files") {
      files = argv.slice(i + 1);

      if (files.length === 0) {
        throw new Error("--files requires at least one path.");
      }

      break;
    } else {
      throw new Error(
        `Unknown argument ${arg}. Supported flags: --base <ref>, --against-production, --require-base, --files <paths...>.`,
      );
    }
  }

  return { base, againstProduction, requireBase, files };
}

if (invokedDirectly(import.meta.url)) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    const result = verifyMigrationExpandOnly(options);

    if (!result.ok) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`migration-expand-only: ${error.message}`);
    process.exitCode = 1;
  }
}
