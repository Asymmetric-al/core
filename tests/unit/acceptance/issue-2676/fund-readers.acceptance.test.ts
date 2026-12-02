import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("giving target boundaries", () => {
  it.each(["apps/admin/src/cms/tenancy/core-session.ts"])(
    "%s filters system funds in its project lookup via web_studio_fund_subject (AL-2680 WP7 PR 3)",
    (path) => {
      const source = readFileSync(path, "utf8");
      expect(source).toMatch(/\.rpc\("web_studio_fund_subject"/);
      expect(source).not.toMatch(/\.from\("funds"\)/);
      const migration = readFileSync(
        "supabase/migrations/20261202011100_wp7_3_publish_commands.sql",
        "utf8",
      );
      expect(migration).toMatch(
        /CREATE FUNCTION public\.web_studio_fund_subject[\s\S]*?AND f\.system_purpose IS NULL/,
      );
    },
  );

  it("exposes no direct organization-settings API or package export", () => {
    expect(existsSync("apps/admin/app/api/admin/org-settings/route.ts")).toBe(
      false,
    );
    expect(
      JSON.parse(readFileSync("packages/api/package.json", "utf8")).exports,
    ).not.toHaveProperty("./admin/org-settings");
  });
});
