import type {
  ImportProfile,
  ImportWorkbookLimits,
} from "@asym/lib/import/profiles";

import { settingsIn } from "./fixtures";

const OPERATOR_ROLE = /^phase_\d+_(?:product_)?owner$/;

const COMMON = [
  "backupWindow",
  "bounds.maxCellBytes",
  "bounds.maxColumns",
  "bounds.maxRowBytes",
  "bounds.maxRows",
  "bounds.maxSlots",
  "chunkRows",
  "cleanUp",
  "holdReviewDays",
  "id",
  "leaseSeconds",
  "limitOperator",
  "maxFileBytes.csv",
  "maxFileBytes.tsv",
  "maxFileBytes.txt",
  "maxFileBytes.xlsx",
  "purpose",
  "secondHeavyJob",
  "version",
];

const WORKBOOK_LIMITS = [
  "maxExpandedBytes",
  "maxExpansionRatio",
  "maxFilledSlots",
  "maxFormatLength",
  "maxFormulaAreas",
  "maxHeldBytes",
  "maxMembers",
  "maxMergedAreas",
  "maxNameLength",
  "maxRowBytes",
  "maxTextBytes",
  "maxXmlAttributes",
  "maxXmlDepth",
  "maxXmlPrefixes",
] as const satisfies readonly (keyof ImportWorkbookLimits)[];

const SELF_IMPORT_ONLY = new Set(["backupWindow", "cleanUp", "holdReviewDays"]);

const OPTIONAL = new Set(["bounds.maxRowBytes"]);

const VALUE_REASONS = [
  "txtFileBytes",
  "maxRows",
  "maxSlots",
  "maxCellBytes",
  "maxColumns",
  "chunkRows",
  "leaseSeconds",
  "limitOperator",
] as const;

const isBlank = (value: string) => value.trim() === "";

const settingsOf = ({ change: _change, ...settings }: ImportProfile) =>
  settingsIn(settings);

function changedSettings(earlier: ImportProfile, later: ImportProfile) {
  const before = settingsOf(earlier);
  const after = settingsOf(later);

  return [...new Set([...before.keys(), ...after.keys()])].flatMap((setting) =>
    setting === "version" || before.get(setting) === after.get(setting)
      ? []
      : [
          {
            setting,
            from: before.get(setting) ?? null,
            to: after.get(setting) ?? null,
          },
        ],
  );
}

const sorted = (changes: readonly { readonly setting: string }[]) =>
  JSON.stringify(changes.toSorted((a, b) => (a.setting < b.setting ? -1 : 1)));

function versionProblems(profile: ImportProfile): string[] {
  const settings = settingsOf(profile);
  const { change } = profile;
  const refuses = profile.secondHeavyJob === "refused";

  const needed = [
    ...COMMON.filter((path) => refuses || !SELF_IMPORT_ONLY.has(path)),
    ...(profile.workbook === undefined
      ? []
      : WORKBOOK_LIMITS.map((name) => `workbook.${name}`)),
  ];

  return [
    ...[...settings.keys()].flatMap((path) =>
      needed.includes(path) ? [] : [`has the setting ${path}`],
    ),
    ...needed.flatMap((path) =>
      settings.has(path) || OPTIONAL.has(path) ? [] : [`has no ${path}`],
    ),
    ...(OPERATOR_ROLE.test(profile.limitOperator)
      ? []
      : ["names a limit operator that is not a role"]),
    ...(isBlank(change.reason) ? ["has no reason"] : []),
    ...(change.evidence.length === 0 || change.evidence.some(isBlank)
      ? ["has no evidence"]
      : []),
    ...(settings.has("bounds.maxRowBytes") &&
    isBlank(change.valueReasons.maxRowBytes ?? "")
      ? ["has no reason for maxRowBytes"]
      : []),
    ...(profile.workbook === undefined
      ? []
      : WORKBOOK_LIMITS.flatMap((name) =>
          isBlank(change.valueReasons.workbook?.[name] ?? "")
            ? [`has no reason for workbook.${name}`]
            : [],
        )),
    ...VALUE_REASONS.flatMap((name) =>
      isBlank(change.valueReasons[name]) ? [`has no reason for ${name}`] : [],
    ),
  ];
}

export function profileProblems(versions: readonly ImportProfile[]): string[] {
  return versions.flatMap((profile, index) => {
    const earlier = versions
      .slice(0, index)
      .filter(({ id }) => id === profile.id);

    const before = earlier.at(-1);
    const recorded = profile.change.changedValues ?? [];
    const actual = before === undefined ? [] : changedSettings(before, profile);

    return [
      ...versionProblems(profile),
      ...(profile.version === String(earlier.length + 1)
        ? []
        : ["is out of order"]),
      ...(before !== undefined && actual.length === 0
        ? ["changes nothing"]
        : []),
      ...(sorted(recorded) === sorted(actual)
        ? []
        : ["records other changed values than it has"]),
    ].map((problem) => `${profile.id} ${profile.version} ${problem}`);
  });
}
