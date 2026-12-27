import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = process.cwd();

async function read(relativePath: string) {
  return await readFile(path.join(repoRoot, relativePath), "utf-8");
}

function extractHandleNewUser(sql: string) {
  const match =
    /CREATE OR REPLACE FUNCTION public\.handle_new_user\(\)[\s\S]*?\$function\$;/.exec(
      sql,
    );

  return match?.[0] ?? "";
}

describe("auth role hardening migration artifacts", () => {
  it("contains role allowlist constraint + donor assignment", async () => {
    const sql = await read(
      "supabase/migrations/20260227060000_auth_role_hardening.sql",
    );

    expect(sql).toContain("ADD CONSTRAINT profiles_role_check");
    expect(sql).toContain("ALTER COLUMN role SET NOT NULL");
    expect(sql).toContain("ALTER COLUMN role SET DEFAULT 'donor'");
    expect(sql).toContain("'donor'");
    expect(sql).not.toContain("raw_user_meta_data->>'role'");
  });

  it("keeps the handle_new_user in force, the newest migration's, from setting a role from sign-up metadata or anywhere else", async () => {
    const dir = path.join("supabase", "migrations");

    const files = (await readdir(path.join(repoRoot, dir)))
      .filter((name) => /^\d{14}_.+\.sql$/.test(name))
      .toSorted();

    let newest = "";

    for (const name of files) {
      const sql = await read(path.join(dir, name));

      if (
        /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.handle_new_user\s*\(/m.test(
          sql,
        )
      ) {
        newest = sql;
      }
    }

    const handleNewUser =
      /^CREATE OR REPLACE FUNCTION public\.handle_new_user\(\)[\s\S]*?\n\$function\$;/m.exec(
        newest,
      )?.[0] ?? "";

    expect(handleNewUser).toContain("INSERT INTO public.profiles");
    expect(handleNewUser).not.toContain("raw_user_meta_data->>'role'");
    expect(handleNewUser).not.toMatch(/\b(?:role|tenant_id)\b/);
  });

  it("keeps init migration trigger donor-enforced", async () => {
    const initSql = await read(
      path.join("supabase", "migrations", "20250101000000_init_schema.sql"),
    );

    const handleNewUser = extractHandleNewUser(initSql);

    expect(handleNewUser).toContain("'donor'");
    expect(handleNewUser).not.toContain("raw_user_meta_data->>'role'");
  });
});
