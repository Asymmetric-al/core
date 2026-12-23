import { readFileSync, readdirSync } from "node:fs";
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
const BUILD_FOLDERS = new Set(["node_modules", ".next", ".turbo", "dist"]);

function filesNamingTheLinkTable(folder: string): string[] {
  return readdirSync(path.join(REPO_ROOT, folder), {
    withFileTypes: true,
  }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`;

    if (entry.isDirectory()) {
      return BUILD_FOLDERS.has(entry.name) ? [] : filesNamingTheLinkTable(file);
    }

    return /\.[cm]?[jt]sx?$/.test(entry.name) &&
      readFileSync(path.join(REPO_ROOT, file), "utf-8").includes(
        "donation_crm_links",
      )
      ? [file]
      : [];
  });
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
    expect(["apps", "packages"].flatMap(filesNamingTheLinkTable)).toEqual([
      GENERATED_TYPES,
    ]);
  });

  it("removes the retired legacy finance approval helper and never queues Twenty CRM posts in staged-gifts", () => {
    expect(stagedGiftsSource).not.toContain("approveStagedGiftForFinance");
    expect(stagedGiftsSource).not.toContain("donation_crm_links");
    expect(stagedGiftsSource).not.toContain('crm_provider: "twenty"');
    expect(stagedGiftsSource).not.toContain("queueStagedGiftPostingToTwenty");
  });
});
