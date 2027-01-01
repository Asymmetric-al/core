import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { writeRoutineReport } from "../../../scripts/lib/installed-routines.mjs";

const scratch = new Set<string>();

function directory() {
  const parent = mkdtempSync(path.join(os.tmpdir(), "core-routines-"));
  scratch.add(parent);

  return path.join(parent, "report");
}

afterEach(() => {
  for (const parent of scratch) {
    rmSync(parent, { recursive: true, force: true });
  }

  scratch.clear();
});

const row = {
  acl: ["postgres=X/postgres"],
  definition:
    "CREATE OR REPLACE FUNCTION private.view_item(id integer)\n RETURNS integer\n LANGUAGE sql\nAS $function$SELECT id$function$\n",
  identity: "private.view_item(integer)",
  name: "view_item",
  owner: "postgres",
  schema: "private",
};

function files(dir: string) {
  return Object.fromEntries(
    readdirSync(dir).map((file) => [
      file,
      readFileSync(path.join(dir, file), "utf-8"),
    ]),
  );
}

describe("installed routine review after migration replay", () => {
  it("matches overloads by schema, name and input types across replays", () => {
    const before = directory();
    const after = directory();

    const other = {
      ...row,
      identity: "private.view_item(text)",
      definition: row.definition.replaceAll("integer", "text"),
    };

    const revised = {
      ...row,
      owner: "tenant_guard",
      acl: ["tenant_guard=X/tenant_guard"],
      definition: row.definition.replace("SELECT id", "SELECT id + 1"),
    };

    writeRoutineReport(before, [row, other]);
    writeRoutineReport(after, [other, revised]);
    const first = files(before);
    const second = files(after);
    expect(Object.keys(first)).toHaveLength(2);
    expect(Object.keys(first)).toEqual(Object.keys(second));

    const changed = Object.keys(first).filter(
      (file) => first[file] !== second[file],
    );

    expect(changed).toHaveLength(1);
    const result = second[changed[0] ?? ""];
    expect(result).toContain(revised.identity);
    expect(result).toContain(revised.acl[0]);
    expect(result).toContain(revised.definition);
  });

  it("contains quoted identifiers within one file and keeps metadata on one line", () => {
    const output = directory();
    writeRoutineReport(output, [
      {
        ...row,
        name: "../table/\nname",
        schema: "../elsewhere",
        owner: "test\nowner",
      },
    ]);
    expect(readdirSync(path.dirname(output))).toEqual(["report"]);
    const [file] = readdirSync(output);
    expect(file).toMatch(/^[a-z0-9_.-]+\.sql$/u);
    expect(Object.values(files(output))[0]?.split("\n")[1]).toBe(
      "CREATE OR REPLACE FUNCTION private.view_item(id integer)",
    );
  });

  it("never overwrites a previous report or silently publishes an empty one", () => {
    const output = directory();
    expect(() => writeRoutineReport(output, [])).toThrow(/empty/i);
    mkdirSync(output);
    expect(() => writeRoutineReport(output, [row])).toThrow(/EEXIST/u);
    expect(readdirSync(output)).toEqual([]);
  });
});
