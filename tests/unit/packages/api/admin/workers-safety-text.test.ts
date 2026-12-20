import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { normalizesToNothing } from "../../../../../packages/api/src/admin/workers/safety-text";

const MIGRATIONS = "supabase/migrations";

const DEFINES =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+private\.normalize_safety_text\b/i;

function latestDefinition(dir = MIGRATIONS): string {
  const files = readdirSync(dir)
    .filter((f) => /^\d{14}_.+\.sql$/.test(f))
    .sort();

  const owner = files.findLast((f) =>
    DEFINES.test(readFileSync(path.join(dir, f), "utf-8")),
  );

  if (!owner) {
    throw new Error("no migration defines normalize_safety_text");
  }

  const text = readFileSync(path.join(dir, owner), "utf-8");
  const start = text.search(DEFINES);
  const end = text.indexOf("$fn$;", start);

  if (end === -1) {
    throw new Error(
      `${owner} defines normalize_safety_text with no closing $fn$;`,
    );
  }

  return text.slice(start, end);
}

function klass(definition: string, marker: string, repeated: boolean) {
  const quote = marker.replaceAll("$", "\\$");

  const match = new RegExp(
    `${quote}\\[(.*?)\\]${repeated ? "\\+" : ""}${quote}`,
    "s",
  ).exec(definition);

  const body = match?.[1];

  if (body === undefined) {
    throw new Error(`no ${marker} class in the definition`);
  }

  const out = new Set<number>();
  const token = /\\u([0-9A-F]{4})|\\U([0-9A-F]{8})/gy;

  const readCodePoint = () => {
    const m = token.exec(body);

    const hex = m?.[1] ?? m?.[2];

    if (hex === undefined) {
      throw new Error(`unreadable class at ${token.lastIndex}`);
    }

    return Number.parseInt(hex, 16);
  };

  while (token.lastIndex < body.length) {
    const first = readCodePoint();

    if (body[token.lastIndex] === "-") {
      token.lastIndex += 1;
      const last = readCodePoint();

      for (let c = first; c <= last; c++) {
        out.add(c);
      }
    } else {
      out.add(first);
    }
  }

  return out;
}

describe("AL-2678 r2b1 review fix: an alias the database's safety normalization reduces to nothing is no alias, judged by the database's own classes", () => {
  const definition = latestDefinition();
  const removed = klass(definition, "$re$", false);
  const spaces = klass(definition, "$ws$", true);

  it("reads both classes from the migration that last defines private.normalize_safety_text", () => {
    expect(removed.size).toBeGreaterThan(4000);
    expect(spaces.has(0x00_a0)).toBe(true);
  });

  it("agrees with the database on every code point alone: nothing is left exactly when it is removed or whitespace", () => {
    const wrong: string[] = [];

    for (let c = 0x00_01; c <= 0x10_ff_ff; c++) {
      if (c >= 0xd8_00 && c <= 0xdf_ff) {
        continue;
      }

      const blank = removed.has(c) || spaces.has(c);

      if (normalizesToNothing(String.fromCodePoint(c)) !== blank) {
        wrong.push(c.toString(16));
      }
    }

    expect(wrong).toEqual([]);
  });

  it("is blank for runs of removed characters and whitespace, and not for any visible letter among them", () => {
    expect(normalizesToNothing("")).toBe(true);
    expect(normalizesToNothing(" \t\u200B\u00A0\uFEFF\u2060\u{E0041} ")).toBe(
      true,
    );
    expect(normalizesToNothing("\u200BA\u200B")).toBe(false);
    expect(normalizesToNothing("e\u0301")).toBe(false);
  });
});

describe("AL-2678 r2b1 last round: the finder of the migration that last defines private.normalize_safety_text cannot pass on nothing", () => {
  const dirs: string[] = [];

  const folder = (files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(tmpdir(), "wp5p2r2b1-"));
    dirs.push(dir);

    for (const [name, text] of Object.entries(files)) {
      writeFileSync(path.join(dir, name), text);
    }

    return dir;
  };

  afterAll(() => {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a later definition written in lower case, not the earlier one in capitals", () => {
    const dir = folder({
      "20260101000000_first.sql":
        "CREATE OR REPLACE FUNCTION private.normalize_safety_text(p_value TEXT)\nAS $fn$\n  SELECT 'first';\n$fn$;\n",
      "20260102000000_second.sql":
        "create or replace function private.normalize_safety_text(p_value text)\nas $fn$\n  select 'second';\n$fn$;\n",
    });

    expect(latestDefinition(dir)).toContain("'second'");
  });

  it("throws when no migration defines the function", () => {
    const dir = folder({ "20260101000000_other.sql": "SELECT 1;\n" });
    expect(() => latestDefinition(dir)).toThrow(
      "no migration defines normalize_safety_text",
    );
  });

  it("throws when the definition has no closing $fn$;", () => {
    const dir = folder({
      "20260101000000_open.sql":
        "CREATE FUNCTION private.normalize_safety_text(p_value TEXT)\nAS $fn$\n  SELECT 1;\n",
    });

    expect(() => latestDefinition(dir)).toThrow(
      "20260101000000_open.sql defines normalize_safety_text with no closing $fn$;",
    );
  });
});
