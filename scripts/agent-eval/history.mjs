import { DatabaseSync } from "node:sqlite";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const missingPaths = {
  "numbered-next-path": /node_modules[/\\]next[/\\]dist[/\\]docs[/\\]01-app/iu,
  "missing-skill": /\bSKILL\.md\b/iu,
  "missing-instructions": /\bAGENTS\.md\b/iu,
};

const outputPatterns = {
  "selector-help": /tests-naming-changes: unknown argument --help/iu,
  "empty-test-selection": /no (?:matching )?tests? (?:files? )?found/iu,
  "powershell-parser":
    /Missing argument in parameter list|Missing file specification after redirection operator/iu,
  "readable-spacing":
    /anti-slop\(require-readable-spacing\): Expected blank line/iu,
  "multiple-tails": /tail: option used in invalid context/iu,
  "busy-port": /listen EADDRINUSE/iu,
  "git-location": /fatal: not a git repository/iu,
  "missing-module": /Error: Cannot find module/iu,
};

function* matches(type, status, payload) {
  if (type === "error") {
    if (payload.failure?.class === "usage_limit") {
      yield "usage-limit";
    }

    return;
  }

  const output =
    typeof payload.output === "string"
      ? payload.output
      : JSON.stringify(payload.output ?? "");

  if (
    output.includes("Get-Content") &&
    /\[[a-z]+\]/iu.test(output) &&
    /does not exist|cannot find|no matching|filtered by/iu.test(output)
  ) {
    yield "powershell-brackets";
  }

  if (type === "dynamic_tool" && status === "failed") {
    if (
      payload.toolName?.endsWith("ci_logs") &&
      payload.input?.tailLines > 2000
    ) {
      yield "ci-log-window";
    }

    if (
      payload.toolName?.endsWith("t3_background_wait") &&
      /running background work/iu.test(output)
    ) {
      yield "stale-wait";
    }
  }

  if (
    /No such file or directory|does not exist|cannot find path|ENOENT/iu.test(
      output,
    )
  ) {
    for (const [name, pattern] of Object.entries(missingPaths)) {
      if (pattern.test(output)) {
        yield name;
      }
    }
  }

  for (const [name, pattern] of Object.entries(outputPatterns)) {
    if (pattern.test(output)) {
      yield name;
    }
  }
}

export function* historyItems(db) {
  const { last } = db
    .prepare(
      "SELECT max(rowid) AS last FROM orchestration_v2_projection_turn_items",
    )
    .get();

  const page = db.prepare(`
    SELECT rowid AS cursor, thread_id, date(updated_at) AS day, type, status, payload_json
    FROM orchestration_v2_projection_turn_items
    WHERE rowid > ? AND rowid <= ?
      AND type IN ('command_execution','dynamic_tool','error')
      AND status IN ('completed','failed')
    ORDER BY rowid LIMIT 128
  `);

  let cursor = 0;

  while (cursor < last) {
    const rows = page.all(cursor, last);

    if (!rows.length) {
      return;
    }

    cursor = rows.at(-1).cursor;
    yield* rows;
  }
}

function inventory(db) {
  const roots = new Map();
  const projects = new Set();
  let archived = 0;

  const threads = db.prepare(`
    SELECT thread_id, project_id, archived_at,
      json_extract(payload_json, '$.lineage.rootThreadId') AS root
    FROM orchestration_v2_projection_threads
  `);

  for (const thread of threads.iterate()) {
    roots.set(thread.thread_id, thread.root ?? thread.thread_id);
    projects.add(thread.project_id);

    if (thread.archived_at) {
      archived += 1;
    }
  }

  const scope = {
    projects: projects.size,
    threads: roots.size,
    archived,
    lineages: new Set(roots.values()).size,
    records: 0,
    firstDay: null,
    lastDay: null,
  };

  const counts = new Map();

  for (const item of historyItems(db)) {
    scope.records += 1;

    if (item.day && (!scope.firstDay || item.day < scope.firstDay)) {
      scope.firstDay = item.day;
    }

    if (item.day && (!scope.lastDay || item.day > scope.lastDay)) {
      scope.lastDay = item.day;
    }

    for (const name of matches(
      item.type,
      item.status,
      JSON.parse(item.payload_json),
    )) {
      const entry = counts.get(name) ?? { records: 0, roots: new Set() };

      entry.records += 1;
      entry.roots.add(roots.get(item.thread_id) ?? item.thread_id);
      counts.set(name, entry);
    }
  }

  const candidates = Object.fromEntries(
    Array.from(counts, ([name, entry]) => [
      name,
      { records: entry.records, lineages: entry.roots.size },
    ]),
  );

  return { scope, candidates };
}

function main(args) {
  const usage = "Usage: node scripts/agent-eval/history.mjs <T3 SQLite file>\n";

  if (args.length === 1 && args[0] === "--help") {
    process.stdout.write(usage);

    return 0;
  }

  if (args.length !== 1 || !args[0]) {
    process.stderr.write(usage);

    return 2;
  }

  let db;

  try {
    db = new DatabaseSync(args[0], { readOnly: true, timeout: 5000 });
    db.exec("PRAGMA query_only = ON; PRAGMA trusted_schema = OFF");
    process.stdout.write(JSON.stringify(inventory(db), null, 2));
    process.stdout.write("\n");

    return 0;
  } catch {
    process.stderr.write(
      "Unable to read the T3 history. Check the file and its projection schema.\n",
    );

    return 2;
  } finally {
    db?.close();
  }
}

if (invokedDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
