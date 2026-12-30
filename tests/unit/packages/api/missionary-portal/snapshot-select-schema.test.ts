import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../../supabase/migrations",
);

/** Splits on commas that are not inside parentheses. */
function topLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of list) {
    if (char === "(") {
      depth += 1;
    }

    if (char === ")") {
      depth -= 1;
    }

    if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

/** Columns each public table has once every forward migration has run. */
function migratedColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();

  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql") && !file.startsWith("rollback_"))
    .sort();

  for (const file of files) {
    const sql = readFileSync(path.join(MIGRATIONS, file), "utf-8")
      .replaceAll(/--[^\n]*/g, "")
      .replaceAll(/\$(\w*)\$[\s\S]*?\$\1\$/g, "");

    for (const statement of sql.split(";")) {
      const create =
        /CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?(\w+)\s*\(([\s\S]*)\)/i.exec(
          statement,
        );

      if (create) {
        const columns = new Set<string>();

        for (const element of topLevel(create[2] ?? "")) {
          const name = /^"?(\w+)"?/.exec(element)?.[1];

          if (
            name &&
            !/^(constraint|primary|unique|foreign|check|exclude|like)$/i.test(
              name,
            )
          ) {
            columns.add(name);
          }
        }

        tables.set(defined(create[1]), columns);
        continue;
      }

      const computed =
        /CREATE (?:OR REPLACE )?FUNCTION (?:public\.)?(\w+)\s*\(\s*\w+\s+(?:public\.)?(\w+)\s*\)/i.exec(
          statement,
        );

      if (computed) {
        tables.get(defined(computed[2]))?.add(defined(computed[1]));
        continue;
      }

      const alter =
        /ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?:public\.)?(\w+)\b([\s\S]*)/i.exec(
          statement,
        );

      if (!alter) {
        continue;
      }

      const columns = tables.get(defined(alter[1]));

      if (!columns) {
        continue;
      }

      const body = alter[2] ?? "";

      for (const [, name] of body.matchAll(
        /ADD COLUMN (?:IF NOT EXISTS )?"?(\w+)"?/gi,
      )) {
        columns.add(defined(name));
      }

      for (const [, name] of body.matchAll(
        /DROP COLUMN (?:IF EXISTS )?"?(\w+)"?/gi,
      )) {
        columns.delete(defined(name));
      }

      for (const [, from, to] of body.matchAll(
        /RENAME COLUMN "?(\w+)"? TO "?(\w+)"?/gi,
      )) {
        columns.delete(defined(from));
        columns.add(defined(to));
      }
    }
  }

  return tables;
}

/** The table's own columns in a PostgREST select, without embedded joins. */
function selectedColumns(select: string): string[] {
  return topLevel(select)
    .filter((part) => !part.includes("(") && part !== "*")
    .map((part) => defined(part.split(":").pop()).trim());
}

/** Records every table's select and returns just enough rows to finish. */
function recordingClient(selects: Map<string, string[]>) {
  const tables = new Map([
    ["missionary_own_workspace_record", "missionaries"],
    ["missionary_workspace_record", "missionaries"],
    ["missionary_supporter_recent_gifts", "posted_gift_effective_lines"],
    ["posted_gift_effective_lines_for_tenant", "posted_gift_effective_lines"],
    ["missionary_own_legacy_gifts", "donations"],
  ]);

  return createFakeSupabaseClient(async (input) => {
    const url = postgrestRequestUrl(input);
    const name = defined(url.pathname.split("/").at(-1));

    if (name === "missionary_task_page") {
      return Response.json({ tasks: [], next: null });
    }

    if (name === "missionary_supporter_monthly") {
      return Response.json(NO_MONTHLY_SUPPORT);
    }

    const table = url.pathname.includes("/rpc/") ? tables.get(name) : name;

    if (table === undefined) {
      throw new Error(`Unexpected RPC ${name}`);
    }

    const columns = url.searchParams.get("select");

    if (columns !== null) {
      selects.set(table, [...(selects.get(table) ?? []), columns]);
    }

    if (table === "profiles") {
      return Response.json({ id: "profile-1", tenant_id: "tenant-1" });
    }

    if (table === "missionaries") {
      return Response.json({ id: "missionary-1", profile_id: "profile-1" });
    }

    return Response.json([]);
  });
}

describe("missionary portal snapshot reads", () => {
  it("select only columns the migrations create (D-18, AL-2678 WP5 part 2-r2s: a one-argument function on a table's row type is a PostgREST computed column of that table)", async () => {
    const selects = new Map<string, string[]>();
    await getMissionaryPortalSnapshot({
      sessionClient: recordingClient(selects),
      assignmentId: "assignment-1",
      tenantId: "tenant-1",
      profileId: "profile-1",
      loginEmail: null,
    });
    const schema = migratedColumns();

    const missing = [...selects].flatMap(([table, list]) =>
      list
        .flatMap(selectedColumns)
        .flatMap((column) =>
          schema.get(table)?.has(column) ? [] : [`${table}.${column}`],
        ),
    );

    expect(selects.has("missionaries")).toBe(true);
    expect(selects.has("donations")).toBe(true);
    expect(missing).toEqual([]);

    const postsColumns = (selects.get("posts") ?? []).flatMap(selectedColumns);
    expect(postsColumns).toContain("review_state");
    expect(postsColumns).toContain("worker_withheld");
  });

  it("creates tasks with only columns the migrations create", () => {
    const migration = readdirSync(MIGRATIONS).find((name) =>
      name.endsWith("_wp4b_wave2a_portals.sql"),
    );

    const source = readFileSync(
      path.join(MIGRATIONS, defined(migration)),
      "utf-8",
    );

    const payload =
      /INSERT INTO public\.missionary_tasks(?: AS \w+)?\s*\(([^)]+)\)/i.exec(
        source,
      )?.[1];

    expect(payload).toBeDefined();

    const keys = defined(payload)
      .split(",")
      .map((key) => key.trim());

    const columns = migratedColumns().get("missionary_tasks");

    expect(keys).toContain("title");
    expect(keys.filter((key) => !columns?.has(key))).toEqual([]);
  });
});
