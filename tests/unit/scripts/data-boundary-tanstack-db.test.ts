import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { collectAppSupabaseViolationsFromSource } from "../../../scripts/verify/data-boundary-check.mjs";

const publicLocationsHookPath = fileURLToPath(
  new URL(
    "../../../packages/database/hooks/public-locations.ts",
    import.meta.url,
  ),
);

const RAW_ALLOWLISTED_FILE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const STRATEGY_SOURCE = "apps/admin/src/cms/auth/supabase-strategy.ts";
const FORMER_FETCH_HELPER = "apps/admin/lib/authenticated-fetch.ts";
const REGULAR_FILE = "apps/donor/app/example.tsx";

describe("TanStack DB browser data boundary", () => {
  it("keeps public locations behind the TanStack DB collection boundary", () => {
    const source = readFileSync(publicLocationsHookPath, "utf8");

    expect(source).toContain("locationsCollection");
    expect(source).toContain("useLiveQuery");
    expect(source).not.toContain("@asym/database/supabase");
    expect(source).not.toContain("supabase.from");
    expect(source).not.toContain("createBrowserClient");
  });

  it("flags raw @supabase/supabase-js imports in regular app source", () => {
    const violations = collectAppSupabaseViolationsFromSource(
      REGULAR_FILE,
      'import { createClient } from "@supabase/supabase-js";\n',
    );

    expect(violations).toEqual([
      `${REGULAR_FILE}:1:import { createClient } from "@supabase/supabase-js";`,
    ]);
  });

  it("flags browser Supabase helper imports outside the allowlist", () => {
    const violations = collectAppSupabaseViolationsFromSource(
      REGULAR_FILE,
      'import { createClient } from "@asym/database/supabase/client";\n',
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("@asym/database/supabase/client");
  });

  it("exempts no app file from the raw-import ban, the former strategy included (D-18: WP6 part 2b drops the strategy's service-key client and its allowlist row)", () => {
    const rawImport = 'import { createClient } from "@supabase/supabase-js";\n';

    expect(
      collectAppSupabaseViolationsFromSource(RAW_ALLOWLISTED_FILE, rawImport),
    ).toHaveLength(1);
    expect(readFileSync(STRATEGY_SOURCE, "utf8")).not.toContain(
      "@supabase/supabase-js",
    );
    expect(
      collectAppSupabaseViolationsFromSource(FORMER_FETCH_HELPER, rawImport),
    ).toHaveLength(1);
  });

  it("exempts no app file from the browser-helper ban, the former fetch helper included (D-18, AL-2671 N6 PR 1: authenticated-fetch.ts is deleted and no page script reads a session)", () => {
    const browserImport =
      'import { createBrowserClient } from "@asym/database/supabase";\n';

    expect(existsSync(FORMER_FETCH_HELPER)).toBe(false);
    expect(
      collectAppSupabaseViolationsFromSource(
        FORMER_FETCH_HELPER,
        browserImport,
      ),
    ).toHaveLength(1);
    // The raw-import allowlist must NOT exempt browser helper imports.
    expect(
      collectAppSupabaseViolationsFromSource(
        RAW_ALLOWLISTED_FILE,
        browserImport,
      ),
    ).toHaveLength(1);
  });

  it("passes clean app source", () => {
    const violations = collectAppSupabaseViolationsFromSource(
      REGULAR_FILE,
      'import { usePublicLocations } from "@asym/database/hooks";\n',
    );

    expect(violations).toEqual([]);
  });
});
