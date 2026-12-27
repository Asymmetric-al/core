export const DATA_TOOLS_KEYS = [
  "imports.view",
  "imports.prepare",
  "imports.run",
  "imports.replace_values",
  "imports.clear_values",
  "imports.reverse",
  "imports.switch",
] as const;

export type DataToolsKey = (typeof DATA_TOOLS_KEYS)[number];

export const SENSITIVE_KEYS = [
  "imports.replace_values",
  "imports.clear_values",
  "imports.reverse",
  "imports.switch",
] as const satisfies readonly DataToolsKey[];

export type SensitiveKey = (typeof SENSITIVE_KEYS)[number];

interface LevelPlacement<Key extends DataToolsKey> {
  readonly description: string;
  readonly adds: readonly Key[];
}

type OrdinaryKey = Exclude<DataToolsKey, SensitiveKey>;

interface LevelPlacements {
  readonly view: LevelPlacement<OrdinaryKey>;
  readonly manage: LevelPlacement<OrdinaryKey>;
  readonly admin: LevelPlacement<DataToolsKey>;
}

export type DataToolsLevel = keyof LevelPlacements;

export const DATA_TOOLS_LEVELS = {
  view: {
    description:
      "Follow imports: see the menu, the Imports list, and each import's status, counts and who started it. This level shows no values and has no actions.",
    adds: ["imports.view"],
  },
  manage: {
    description:
      "Everything in View. Prepare imports: upload files, choose columns and values, make decisions, fix cells and download the file's rows. Confirm imports.",
    adds: ["imports.prepare", "imports.run"],
  },
  admin: {
    description:
      "Everything in Manage. Replace values, clear values, reverse imports and make every Switch decision.",
    adds: [
      "imports.replace_values",
      "imports.clear_values",
      "imports.reverse",
      "imports.switch",
    ],
  },
} as const satisfies LevelPlacements;

const { view, manage, admin } = DATA_TOOLS_LEVELS;

const CUMULATIVE: Readonly<Record<DataToolsLevel, readonly DataToolsKey[]>> = {
  view: view.adds,
  manage: [...view.adds, ...manage.adds],
  admin: [...view.adds, ...manage.adds, ...admin.adds],
};

export const keysOfLevel = (level: DataToolsLevel): readonly DataToolsKey[] =>
  CUMULATIVE[level];
