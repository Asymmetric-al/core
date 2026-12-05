import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const MIGRATIONS = "supabase/migrations";

const HOST_EXPRESSION = `CASE WHEN pg_catalog.octet_length(p_host) <= 300 THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\\.?(:[0-9]+)?$', '')) END`;

function lastBody(fn: string): string {
  const definition = new RegExp(
    `FUNCTION public\\.${fn}\\(p_host text[^)]*\\)[\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`,
    "g",
  );
  const bodies = readdirSync(MIGRATIONS)
    .filter((name) => /^\d{14}_.+\.sql$/.test(name))
    .sort()
    .flatMap((name) =>
      Array.from(
        readFileSync(path.join(MIGRATIONS, name), "utf8").matchAll(definition),
        (match) => match[1]!,
      ),
    );
  expect(bodies.length, fn).toBeGreaterThan(0);
  return bodies.at(-1)!;
}

function hostExpression(body: string): string {
  const expression =
    /\.host = (CASE\s+WHEN pg_catalog\.octet_length\(p_host\)[\s\S]*?\bEND)\b/.exec(
      body,
    )?.[1];
  expect(expression).toBeTruthy();
  return expression!.replace(/\s+/g, " ");
}

describe("one host expression for the three anonymous name reads", () => {
  it.each([
    "resolve_verified_host",
    "resolve_home_host",
    "admit_public_request",
  ])("%s normalises the host with the same text as the others", (fn) => {
    expect(hostExpression(lastBody(fn))).toBe(HOST_EXPRESSION);
  });

  it("would fail if one copy drifted (guard)", () => {
    const drifted = lastBody("admit_public_request").replace(
      "<= 300",
      "<= 301",
    );
    expect(hostExpression(drifted)).not.toBe(HOST_EXPRESSION);
  });
});
