import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const stagedGiftsSource = readFileSync(
  new URL(
    "../../../../packages/api/src/giving/staged-gifts.ts",
    import.meta.url,
  ),
  "utf-8",
);

const crmLinksMigrationSource = readFileSync(
  new URL(
    "../../../../supabase/migrations/20260611155000_crm_links_parent_child_scope.sql",
    import.meta.url,
  ),
  "utf-8",
);

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const GENERATED_TYPES = "packages/database/types/supabase.generated.ts";

function productFilesNamingTheLinkTable(): string[] {
  const found = spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "-lF",
      "donation_crm_links",
      "--",
      "apps",
      "packages",
    ],
    { cwd: REPO_ROOT, encoding: "utf-8" },
  );

  return found.stdout.split("\n").filter(Boolean);
}

describe("CRM donation link parent-scope contract", () => {
  it("backs parent staged gift singleton reads with a partial unique index", () => {
    expect(crmLinksMigrationSource).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_donation_crm_links_parent_staged_gift",
    );
    expect(crmLinksMigrationSource).toContain(
      "ON public.donation_crm_links (tenant_id, staged_gift_id, crm_provider)",
    );
    expect(crmLinksMigrationSource).toContain(
      "WHERE staged_gift_id IS NOT NULL",
    );
    expect(crmLinksMigrationSource).toContain("AND scope = 'parent'");
  });

  it("is named by no product code, only by the generated types", () => {
    expect(productFilesNamingTheLinkTable()).toEqual([GENERATED_TYPES]);
  });

  it("removes the retired legacy finance approval helper and never queues Twenty CRM posts in staged-gifts", () => {
    expect(stagedGiftsSource).not.toContain("approveStagedGiftForFinance");
    expect(stagedGiftsSource).not.toContain("donation_crm_links");
    expect(stagedGiftsSource).not.toContain('crm_provider: "twenty"');
    expect(stagedGiftsSource).not.toContain("queueStagedGiftPostingToTwenty");
  });
});
