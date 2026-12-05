import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  TENANT_RLS_CATALOG_SQL,
  runTenantRlsCatalogGate,
} from "../../../scripts/verify/tenant-rls-catalog.mjs";

const temporary = mkdtempSync(path.join(tmpdir(), "catalog-gate-jit-"));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));

function psqlCalls(): string[][] {
  const calls = path.join(temporary, "calls.jsonl");
  const psql = path.join(temporary, "psql.cjs");
  writeFileSync(
    psql,
    `#!/usr/bin/env node
require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log("{}");
`,
  );
  chmodSync(psql, 0o755);
  expect(() =>
    runTenantRlsCatalogGate({
      databaseUrl: "postgresql://postgres:postgres@127.0.0.1:5432/gate",
      psqlBin: psql,
    }),
  ).toThrow(/snapshot has no/);
  return readFileSync(calls, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as string[]);
}

describe("AL-2675: the catalog gate's scan time", () => {
  it("plans the unchanged catalog query with JIT off for its own transaction only, the marker still first", () => {
    const calls = psqlCalls();
    expect(calls).toHaveLength(1);
    const args = calls[0]!;
    expect(args.filter((arg) => arg === "-c")).toHaveLength(1);
    const sent = args[args.indexOf("-c") + 1]!;
    const [marker, ...query] = TENANT_RLS_CATALOG_SQL.split("\n");
    expect(marker).toBe("-- tenant-rls-catalog-gate:v1");
    expect(sent).toBe([marker, "set local jit = off;", ...query].join("\n"));
  });

  it("looks for a plain function name in the body before it builds that call's pattern, in both recursions", () => {
    const plain = "'^[a-z_][a-z0-9_]*$'";
    const body = "(rp.prosrc || coalesce(pg_get_function_sqlbody(rp.oid), ''))";
    const shortCut = new RegExp(
      [
        `case when q.proname ~ ${plain} and qn.nspname ~ ${plain}`,
        `and ${body} !~* q.proname`,
        "then false",
        `else ${body}`,
        `~* ('(^|[^a-z0-9_$."])"?' || qn.nspname || '"?`,
      ]
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s+"),
      "g",
    );
    expect(TENANT_RLS_CATALOG_SQL.match(shortCut) ?? []).toHaveLength(2);
  });
});
