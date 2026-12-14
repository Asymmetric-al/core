import {
  IDENTIFIER_SOURCE,
  QUALIFIED_NAME_SOURCE,
  normalizeQualifiedName,
  splitTopLevelCommas,
} from "./sql-signature.mjs";

const SAVEPOINT = new RegExp(
  `^(SAVEPOINT|RELEASE(?:\\s+SAVEPOINT)?|ROLLBACK(?:\\s+(?:WORK|TRANSACTION))?\\s+TO(?:\\s+SAVEPOINT)?)\\s+(${IDENTIFIER_SOURCE})$`,
  "i",
);

const FINISH =
  /^(COMMIT|END|ROLLBACK|ABORT)(?:\s+(?:WORK|TRANSACTION))?(?:\s+AND\s+(NO\s+)?CHAIN)?$/i;

const DROP_TABLE =
  /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+?)(?:\s+(?:CASCADE|RESTRICT))?$/i;

const DROP_INDEX =
  /^DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?([\s\S]+?)(?:\s+(?:CASCADE|RESTRICT))?$/i;

const MOVE_INDEX = new RegExp(
  `^ALTER\\s+INDEX\\s+(?:IF\\s+EXISTS\\s+)?(${QUALIFIED_NAME_SOURCE})\\s+(?:RENAME\\s+TO|SET\\s+SCHEMA)\\b`,
  "i",
);

const QUALIFIED = new RegExp(`^${IDENTIFIER_SOURCE}\\s*\\.`);

const CREATE_TABLE = new RegExp(
  `^CREATE\\s+(?:(?:GLOBAL|LOCAL)\\s+)?(?:(TEMPORARY|TEMP)\\s+|UNLOGGED\\s+)?TABLE\\s+(IF\\s+NOT\\s+EXISTS\\s+)?(${QUALIFIED_NAME_SOURCE})`,
  "i",
);

const DROP_CHECK = new RegExp(
  `^(?:DROP\\s+CONSTRAINT\\s+(?:IF\\s+EXISTS\\s+)?|RENAME\\s+CONSTRAINT\\s+)(${IDENTIFIER_SOURCE})`,
  "i",
);

const REMOVE_COLUMN = new RegExp(
  `^(?:DROP\\s+(?:COLUMN\\s+)?(?:IF\\s+EXISTS\\s+)?|RENAME\\s+(?:COLUMN\\s+)?)(${IDENTIFIER_SOURCE})`,
  "i",
);

export function tableName(raw) {
  const name = normalizeQualifiedName(raw);

  return QUALIFIED.test(raw.trim()) ? name : `public.${name}`;
}

export function transactionTracker(state) {
  let start = null;
  const savepoints = [];

  return {
    get active() {
      return start !== null;
    },
    get committedChecks() {
      return (start ?? state).notNullChecks;
    },
    consume(text) {
      if (/^(?:BEGIN|START\s+TRANSACTION)\b/i.test(text)) {
        start ??= structuredClone(state);

        return true;
      }

      const point = SAVEPOINT.exec(text);

      if (point) {
        const op = point[1].toUpperCase();
        const name = normalizeQualifiedName(point[2]);

        if (op === "SAVEPOINT") {
          savepoints.push({ name, snapshot: structuredClone(state) });
        } else {
          const at = savepoints.findLastIndex((item) => item.name === name);

          if (at !== -1) {
            if (op.startsWith("ROLLBACK")) {
              Object.assign(state, structuredClone(savepoints[at].snapshot));
              savepoints.length = at + 1;
            } else {
              savepoints.length = at;
            }
          }
        }

        return true;
      }

      const finish = FINISH.exec(text);

      if (!finish) {
        return false;
      }

      if (start && /^(ROLLBACK|ABORT)$/i.test(finish[1])) {
        Object.assign(state, start);
      }

      savepoints.length = 0;
      start = /\bAND\s+CHAIN$/i.test(text) ? structuredClone(state) : null;

      return true;
    },
  };
}

export function knownRelation(raw, state, scope) {
  return (
    QUALIFIED.test(raw.trim()) ||
    (scope === "script" &&
      !state.changedPath &&
      !state.shadowed.has(tableName(raw)))
  );
}

function forgetTable(state, table, created) {
  state.notNullChecks.delete(table);
  created.delete(table);

  for (const [index, owner] of state.indexTables) {
    if (owner === table) {
      state.indexTables.delete(index);
    }
  }
}

export function trackRelation(text, state, scope, created) {
  if (/^SET\s+(?:(?:LOCAL|SESSION)\s+)?(?:search_path|SCHEMA)\b/i.test(text)) {
    state.changedPath = true;

    return true;
  }

  const index = DROP_INDEX.exec(text) ?? MOVE_INDEX.exec(text);

  if (index) {
    for (const raw of splitTopLevelCommas(index[1])) {
      state.indexTables.delete(tableName(raw));
    }

    return true;
  }

  const drop = DROP_TABLE.exec(text);

  if (drop) {
    for (const raw of splitTopLevelCommas(drop[1])) {
      forgetTable(state, tableName(raw), created);
    }

    return true;
  }

  const create = CREATE_TABLE.exec(text);

  if (!create) {
    return false;
  }

  const [, temporary, guarded, raw] = create;
  const table = tableName(raw);

  if (temporary || table.startsWith("pg_temp.")) {
    state.shadowed.add(table.replace(/^pg_temp\./, "public."));
  } else if (
    !guarded &&
    scope !== "conditional" &&
    knownRelation(raw, state, scope)
  ) {
    state.notNullChecks.delete(table);
    created.add(table);
  }

  return true;
}

export function survivingChecks(state, table, actions, created) {
  if (
    actions.some((action) => /^(?:RENAME\s+TO|SET\s+SCHEMA)\b/i.test(action))
  ) {
    forgetTable(state, table, created);
  }

  const checks = state.notNullChecks.get(table) ?? new Map();

  for (const action of actions) {
    const drop = DROP_CHECK.exec(action);

    if (drop) {
      checks.delete(normalizeQualifiedName(drop[1]));
      continue;
    }

    const removed = REMOVE_COLUMN.exec(action);

    if (!removed) {
      continue;
    }

    const column = normalizeQualifiedName(removed[1]);

    for (const [name, check] of checks) {
      if (check.column === column) {
        checks.delete(name);
      }
    }
  }

  return new Set(
    checks
      .values()
      .filter((check) => check.valid)
      .map((check) => check.column),
  );
}
