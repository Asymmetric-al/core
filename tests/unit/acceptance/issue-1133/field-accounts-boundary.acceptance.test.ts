import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../..");

const API = "packages/api/src/field-accounts";

const PAGE = "apps/admin/app/(app)/field-accounts";

const MIGRATION =
  "supabase/migrations/20270271160000_al1134_field_accounts_doorway.sql";

const read = (file: string) => readFileSync(path.resolve(ROOT, file), "utf-8");

const sourcesOf = (folder: string) =>
  readdirSync(path.resolve(ROOT, folder))
    .map((file) => read(`${folder}/${file}`))
    .join("\n");

const filesNaming = (pattern: string) =>
  execFileSync(
    "git",
    ["grep", "--untracked", "-lE", pattern, "--", "apps", "packages"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .trim()
    .split("\n")
    .toSorted();

describe("AL-1134: one way in to Field Accounts", () => {
  it("names the database function in the service alone, besides the generated types", () => {
    expect(filesNaming("read_field_accounts_doorway")).toStrictEqual([
      `${API}/service.ts`,
      "packages/database/types/supabase.generated.ts",
    ]);
  });

  it("has one query, no command and no table read", () => {
    const service = read(`${API}/service.ts`);
    expect(
      [...service.matchAll(/\.rpc\(\s*"([a-z_]+)"/gu)].map(([, name]) => name),
    ).toStrictEqual(["read_field_accounts_doorway"]);
    expect(service.match(/\.rpc\(/gu)).toHaveLength(1);
    expect(service.match(/^ {4}async \w+/gmu)).toStrictEqual([
      "    async getDoorway",
    ]);
    expect(sourcesOf(API)).not.toContain(".from(");
    expect(read(`${API}/index.ts`)).not.toContain(".rpc(");
    expect(
      read("apps/admin/app/api/admin/field-accounts/route.ts").trim(),
    ).toBe('export { GET } from "@asym/api/field-accounts";');
  });

  it("reads no gift, fund or stored balance on the way to its answer", () => {
    const migration = read(MIGRATION);

    const reader = migration.slice(
      migration.indexOf(
        "CREATE FUNCTION tenant_guard.read_field_accounts_doorway",
      ),
      migration.indexOf("CREATE OR REPLACE FUNCTION authz."),
    );

    expect(
      new Set(reader.match(/\b(?:public|private|authz|platform)\.[a-z_]+/gu)),
    ).toStrictEqual(
      new Set([
        "public.legal_entities",
        "authz.assignment_legal_entities",
        "public.read_field_accounts_doorway",
      ]),
    );

    for (const text of [reader, sourcesOf(API), sourcesOf(PAGE)]) {
      expect(text).not.toMatch(
        /current_funding|current_amount|donations?\b|posted_gift|currency|amount/iu,
      );
    }
  });

  it("gives the page the answer shapes only, never the service", () => {
    expect(
      new Set(sourcesOf(PAGE).match(/@asym\/api\/[a-z/-]+/gu)),
    ).toStrictEqual(new Set(["@asym/api/field-accounts/answer"]));
  });

  it("leaves no trace in the missionary and donor apps", () => {
    expect(
      filesNaming("field[-_]accounts|FieldAccount").filter((file) =>
        /^(?:apps\/(?:missionary|donor)|packages\/missionary)\//u.test(file),
      ),
    ).toStrictEqual([]);
  });
});
