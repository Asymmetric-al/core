import { LIVE_FAMILY_ROUTES } from "./reversal-families";
import type { FamilyRoutes, FamilyUse, RecordKind } from "./reversal-families";

export type GateScope = "global" | "ministry" | "switch";

export interface Gate {
  readonly id: string;
  readonly source: string;
  readonly scope: GateScope;
  readonly target: string;
}

export interface TargetRule {
  readonly target: string;
  readonly dataTools: boolean;
  readonly needsImportReversal: boolean;
  readonly families: readonly FamilyUse[];
  readonly gates: readonly Gate[];
  readonly recurringGates: readonly Gate[];
}

export interface LaterKind {
  readonly kind: string;
  readonly families: readonly FamilyUse[];
  readonly gates: readonly {
    readonly id: string;
    readonly source: string;
    readonly scope: "global" | "ministry";
  }[];
}

export interface ActivationRegistry {
  readonly targets: ReadonlyMap<string, TargetRule>;
  readonly monitors: ReadonlySet<string>;
  readonly families: FamilyRoutes;
}

export const RELEASE_TARGET = "data_tools_release";
export const IMPORT_REVERSAL = "import_reversal";

const NAME = /^[a-z][a-z0-9_]{1,79}$/;

const gatesFor =
  (target: string) =>
  (scope: "global" | "ministry", source: string, ids: readonly string[]) =>
    ids.map((id): Gate => ({ id, source, scope, target }));

const earlier = (target: string, source: string): Gate => ({
  id: `${target}_on`,
  source,
  scope: "switch",
  target,
});

const RELEASE_GATES = gatesFor(RELEASE_TARGET)(
  "global",
  "Decision 43, any Data Tools release; L08",
  [
    "o102",
    "o103",
    "o104",
    "o98",
    "o99",
    "o70",
    "o71",
    "o101",
    "actor_authority_carrier",
    "release_owner_interfaces",
  ],
);

const RECURRING = ["o12", "o31", "o36", "o37", "o38", "o39", "o40"];

const REVERSAL_ROW = "Task 12.1 (C23); L06";

const peopleImport = gatesFor("people_import");
const giftFile = gatesFor("gift_file");
const switchKind = gatesFor("switch");
const scheduling = gatesFor("switch_scheduling");
const domains = gatesFor("ministry_domain");
const lists = gatesFor("list_moves");
const helpAccess = gatesFor("asym_help_access");
const helpers = gatesFor("outside_helpers");

const dataToolsKind = (
  target: string,
  needsImportReversal: boolean,
  families: readonly FamilyUse[],
  gates: readonly Gate[],
  recurringGates: readonly Gate[] = [],
): TargetRule => ({
  target,
  dataTools: true,
  needsImportReversal,
  families,
  gates: [...RELEASE_GATES, ...gates],
  recurringGates,
});

const unlock = (
  target: string,
  families: readonly FamilyUse[],
  gates: readonly Gate[],
  recurringGates: readonly Gate[] = [],
): TargetRule => ({
  target,
  dataTools: false,
  needsImportReversal: false,
  families,
  gates,
  recurringGates,
});

const filed = (...kinds: readonly RecordKind[]): readonly FamilyUse[] =>
  kinds.map((records) => ({ family: "notes_and_files", records }));

const MONEY = [
  "o13",
  "o16",
  "o21",
  "o22",
  "o23",
  "o25",
  "o53",
  "o54",
  "o56",
  "o57",
  "o58",
  "o59",
  "o60",
  "o24_prototype_receipts_retired",
];

function moneyUnlock(
  target: string,
  own: (gates: ReturnType<typeof gatesFor>) => readonly Gate[],
): TargetRule {
  const gates = gatesFor(target);

  return unlock(
    target,
    [{ family: "giving_history" }],
    [
      earlier("switch_scheduling", "L13"),
      ...gates("ministry", "Decision 43, Switch money; task 0.10; L13", MONEY),
      ...gates("ministry", "Task 12.1 (C23); L13", [
        "r07_giving_history_suite",
      ]),
      ...own(gates),
      ...gates("global", REVERSAL_ROW, ["import_reversal_row"]),
    ],
  );
}

function familyUnlock(
  target: string,
  families: readonly FamilyUse[],
  own: readonly string[],
): TargetRule {
  const gates = gatesFor(target);

  return unlock(target, families, [
    earlier("switch_scheduling", "L15"),
    ...gates("ministry", "Decision 43, record families; task 0.13; L15", [
      "d40",
      "d41",
      "d42",
      "d43",
      "d44",
      "d45",
      "d46",
      "d47",
      "d48",
      "d49",
      "o66",
      "o67",
      "o68",
      "counsel_health_data",
      "counsel_references",
      "counsel_retention",
      ...own,
    ]),
    ...gates("global", REVERSAL_ROW, ["import_reversal_row"]),
  ]);
}

const TARGETS: readonly TargetRule[] = [
  dataToolsKind(
    "people_import",
    true,
    [{ family: "people" }],
    [
      ...peopleImport("ministry", "Decision 43, People import; L09", [
        "o41",
        "o47",
        "o51",
        "o78",
        "o87",
        "o88",
        "prior_value_capture",
        "o89",
        "o93",
      ]),
      ...peopleImport("ministry", "Task 11.2; L09", [
        "o73",
        "o92",
        "o95",
        "real_owner_interfaces",
      ]),
      ...peopleImport("ministry", "Task 0.9; L09", ["o7_binding_carrier"]),
      ...peopleImport("global", "Testing decisions, proof 15; L04", [
        "performance_targets",
        "zero_effect_proof",
      ]),
      ...peopleImport("global", "Task 11.5; L05", ["switch_off_rehearsal"]),
      ...peopleImport("global", REVERSAL_ROW, ["import_reversal_row"]),
    ],
  ),
  dataToolsKind(
    "gift_file",
    true,
    [{ family: "gift_batches" }],
    [
      ...giftFile("ministry", "Decision 43, Gift file; L10", [
        "o50",
        "o90",
        "o94",
      ]),
      ...giftFile("ministry", "Task 11.2; L10", [
        "contribution_permissions",
        "export_controls",
        "real_owner_interfaces",
      ]),
      ...giftFile("global", "Testing decisions; L04", ["zero_effect_proof"]),
      ...giftFile("global", "Task 11.5; L05", ["switch_off_rehearsal"]),
      ...giftFile("global", REVERSAL_ROW, ["import_reversal_row"]),
    ],
  ),
  dataToolsKind(
    "switch",
    false,
    [],
    [
      ...switchKind("ministry", "Decision 43, any Switch; L11", [
        "o29",
        "o30",
        "o19_with_o64",
        "o31_fixes",
        "d13_hosted_census",
        "o20_live_read_back",
        "o96",
      ]),
      ...switchKind("ministry", "Task 11.2; L11", [
        "o70_held_switch_files",
        "o72_held_switch_files",
      ]),
    ],
    switchKind("ministry", "Decision 43; task 11.3; L11", RECURRING),
  ),
  unlock(
    "switch_scheduling",
    [],
    [
      earlier("switch", "L12"),
      ...scheduling("ministry", "Decision 43, before scheduling; L12", [
        "o41",
        "o47",
        "o16",
        "o22",
        "o28",
        "o49",
        "o53",
      ]),
      ...scheduling("ministry", "Task 0.9; L12", ["o7_binding_carrier"]),
      ...scheduling("ministry", "Task 11.2; L12", [
        "o25",
        "o79",
        "w08_external_read_only_suite",
        "switch_day_owner_suites",
        "r07_suite",
      ]),
      ...scheduling("ministry", "O101; L12", ["s13_switch_pause_journey"]),
      ...scheduling("ministry", "Task 11.5; L12", ["switch_rehearsal"]),
      ...scheduling("global", REVERSAL_ROW, [
        "import_reversal_row_parties_and_households",
        "import_reversal_row_contact_points",
        "import_reversal_row_giving_history",
        "import_reversal_row_recurring_evidence",
      ]),
    ],
    scheduling("ministry", "Task 11.3; L12", RECURRING),
  ),
  moneyUnlock("switch_history_money", (gates) =>
    gates("ministry", "O60; L13", ["reader_readiness_on_practice_copy"]),
  ),
  moneyUnlock("backfill_money", (gates) =>
    gates("ministry", "Decision 43; task 0.11; L13", [
      "o33",
      "o34",
      "zero_donor_messages",
    ]),
  ),
  unlock(
    "list_moves",
    [],
    [
      earlier("switch", "L14"),
      ...lists("ministry", "Decision 43, email lists; L14", ["o42", "o43"]),
      ...lists("ministry", "Task 0.12; L14", ["counsel_q9"]),
    ],
  ),
  unlock(
    "ministry_domain",
    [],
    [
      earlier("switch", "L14"),
      ...domains("ministry", "Decision 43, ministry domains; L14", ["o85"]),
      ...domains("ministry", "Stories 19, 199, 201, 202 and 204; L14", [
        "route_owner_serving_evidence",
      ]),
    ],
  ),
  familyUnlock("notes_and_interactions", filed("notes", "interactions"), [
    "o61",
  ]),
  familyUnlock("missionary_notes", filed("notes"), ["o63"]),
  familyUnlock("files_and_photos", filed("files"), ["o64"]),
  familyUnlock("applications", filed("applications"), [
    "o65",
    "o64_sealed_personnel_lane",
  ]),
  familyUnlock("care", filed("care"), ["o62", "o64_sealed_care_lane"]),
  unlock(
    "asym_help_access",
    [],
    [
      ...helpAccess("ministry", "Decision 43; task 0.9; L11", ["o26"]),
      ...helpAccess("ministry", "Q5 clause 5; task 10.1; L11", [
        "help_access_notice_binding",
      ]),
    ],
  ),
  unlock(
    "outside_helpers",
    [],
    helpers("ministry", "Decision 43; task 0.9; L11", ["o27", "o105"]),
  ),
];

export function createRegistry({
  laterKinds = [],
  monitors = [],
  families = LIVE_FAMILY_ROUTES,
}: {
  laterKinds?: readonly LaterKind[];
  monitors?: readonly string[];
  families?: FamilyRoutes;
} = {}): ActivationRegistry {
  const targets = new Map(TARGETS.map((rule) => [rule.target, rule]));

  for (const { kind, families: own, gates } of laterKinds) {
    if (
      !NAME.test(kind) ||
      targets.has(kind) ||
      kind === RELEASE_TARGET ||
      kind === IMPORT_REVERSAL ||
      gates.length === 0
    ) {
      throw new TypeError("A later kind needs its own name and its own gates.");
    }

    targets.set(
      kind,
      unlock(
        kind,
        own,
        gates.map((gate) => ({ ...gate, target: kind })),
      ),
    );
  }

  return { targets, monitors: new Set(monitors), families };
}

export const ACTIVATION_REGISTRY = createRegistry();

export function findGate(
  registry: ActivationRegistry,
  target: string,
  id: string,
): Gate | undefined {
  return [...registry.targets.values()]
    .flatMap((rule) => [...rule.gates, ...rule.recurringGates])
    .find(
      (gate) =>
        gate.target === target && gate.id === id && gate.scope !== "switch",
    );
}
