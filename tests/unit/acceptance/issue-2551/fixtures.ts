import { z } from "zod";

import type {
  ImportProfile,
  ImportProfileEntry,
  SelfImportProfile,
} from "@asym/lib/import/profiles";
import type { ImportTargetField } from "@asym/lib/import/text";

import { d17Profile } from "../issue-2083/fixtures";

export const fields: readonly ImportTargetField[] = [
  { key: "label", cardinality: "single", kind: "text" },
  { key: "email", cardinality: "multiple", kind: "email" },
];

const TEN_MEBIBYTES = 10_485_760;

export const selfImportVersion: SelfImportProfile = {
  id: "fixture-self-import",
  version: "1",
  purpose: "fixture-self-import",
  maxFileBytes: {
    csv: TEN_MEBIBYTES,
    tsv: TEN_MEBIBYTES,
    txt: TEN_MEBIBYTES,
    xlsx: TEN_MEBIBYTES,
  },
  bounds: d17Profile.bounds,
  chunkRows: 50,
  leaseSeconds: 60,
  secondHeavyJob: "refused",
  holdReviewDays: 90,
  cleanUp: "hourly",
  backupWindow: "production_retention",
  limitOperator: "phase_28_owner",
  change: {
    reason: "The Phase 28 D17 values.",
    evidence: ["docs/features/imports-migration/docs/adr/0021"],
    valueReasons: {
      txtFileBytes: "D17",
      maxRows: "D17",
      maxSlots: "D17",
      maxCellBytes: "D17",
      maxColumns: "D17",
      chunkRows: "D17",
      leaseSeconds: "D17",
      limitOperator: "D17",
    },
  },
};

export const selfImport: ImportProfileEntry = {
  id: selfImportVersion.id,
  versions: [selfImportVersion],
};

const settingTree = z.record(z.string(), z.json());

export type SettingTree = z.infer<typeof settingTree>;

export function settingsIn(
  profile: Partial<ImportProfile>,
): Map<string, SettingTree[string]> {
  const found = new Map<string, SettingTree[string]>();

  const visit = (tree: SettingTree, prefix: string) => {
    for (const [key, value] of Object.entries(tree)) {
      const nested = settingTree.safeParse(value);

      if (nested.success) {
        visit(nested.data, `${prefix}${key}.`);
      } else {
        found.set(`${prefix}${key}`, value);
      }
    }
  };

  visit(settingTree.parse(profile), "");

  return found;
}

function replaced(
  tree: SettingTree,
  [key = "", ...rest]: readonly string[],
  value: SettingTree[string],
): SettingTree {
  return {
    ...tree,
    [key]:
      rest.length === 0
        ? value
        : replaced(settingTree.parse(tree[key]), rest, value),
  };
}

export function withSetting(
  profile: ImportProfile,
  setting: string,
  value: SettingTree[string],
): ImportProfile {
  return Object.assign(
    structuredClone(profile),
    replaced(settingTree.parse(profile), setting.split("."), value),
  );
}
