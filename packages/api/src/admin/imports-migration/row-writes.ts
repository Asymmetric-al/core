import { detailOf, isYes } from "./column-use";
import type { ColumnUse, UsedField } from "./column-use";
import type {
  EffectKind,
  EffectPart,
  FieldChange,
  HouseholdNamed,
  PeopleFieldKind,
  PersonAddition,
  PersonValue,
  SharedAddress,
} from "./import-owners";

const OWN_PORT: ReadonlySet<PeopleFieldKind> = new Set([
  "household_id",
  "household_person",
  "restriction",
  "opt_in_date",
]);

const NO_CHANGE_ALONE: ReadonlySet<PeopleFieldKind> = new Set([
  "makes_current",
  "makes_primary",
  "restriction",
  "source_id",
]);

export interface RowToWrite {
  readonly effects: readonly PersonValue[];
  readonly householdRows: number;
}

export interface RowWrites {
  readonly restrictions: readonly string[];
  readonly optIns: readonly PersonValue[];
  readonly household: HouseholdNamed | undefined;
}

type Used = readonly {
  readonly field: UsedField;
  readonly value: PersonValue;
}[];

function usedValues(
  { fields }: Pick<ColumnUse, "fields">,
  effects: readonly PersonValue[],
): Used {
  const known = new Map(fields.map((field) => [field.key, field]));

  return effects.flatMap((value) => {
    const field = known.get(value.field);

    return field === undefined || value.value.trim() === ""
      ? []
      : [{ field, value }];
  });
}

const firstOf = (used: Used, kind: PeopleFieldKind) =>
  used.find(({ field }) => field.kind === kind)?.value.value.trim();

export const partIdentity = {
  restriction: (identity: string, restriction: string) =>
    `${identity}/restriction/${restriction}`,
  optIn: (identity: string, field: string) => `${identity}/opt-in/${field}`,
  household: (identity: string) => `${identity}/household`,
  clear: (identity: string, field: string) => `${identity}/clear/${field}`,
  restore: (identity: string) => `${identity}/restore`,
} as const;

export const personIdentity = (importId: string, row: number) =>
  `import/${importId}/row/${row}`;

export function sharedAddressOf(
  importId: string,
  address:
    | {
        keeps: boolean;
        holder: {
          row: number;
          record_id: string | null;
          source_id: string | null;
        };
      }
    | null
    | undefined,
): SharedAddress | undefined {
  if (!address) {
    return undefined;
  }

  const {
    holder: { row, record_id: recordId, source_id: sourceId },
    keeps,
  } = address;

  return {
    keeps,
    holder: {
      row,
      identity: personIdentity(importId, row),
      ...(sourceId && { sourceId }),
      ...(recordId && { recordId }),
    },
  };
}

export const planIdentity = (
  importId: string,
  planRevision: number,
  row: number,
) => `import/${importId}/plan/${planRevision}/row/${row}`;

const IDENTITY =
  /^import\/[^/]+(?<plan>\/plan\/[^/]+)?\/row\/[^/]+(?:\/(?<name>restriction|opt-in|clear)\/(?<field>.+)|\/(?<whole>household|restore))?$/u;

export interface WrittenPart {
  readonly part: EffectPart;
  readonly gives?: { readonly kind: EffectKind; readonly field?: string };
}

const ONE_EFFECT: ReadonlyMap<
  string | undefined,
  { readonly part: EffectPart; readonly kind: EffectKind }
> = new Map([
  ["restriction", { part: "restriction", kind: "restriction_added" }],
  ["opt-in", { part: "opt_in", kind: "evidence_kept" }],
  ["clear", { part: "fill_in", kind: "field_cleared" }],
]);

export function partOf(identity: string): WrittenPart | undefined {
  const groups = IDENTITY.exec(identity)?.groups;

  if (groups === undefined) {
    return undefined;
  }

  const { plan, name, field, whole } = groups;

  if (plan === undefined) {
    return name === undefined && whole === undefined
      ? { part: "person" }
      : undefined;
  }

  if (whole === "restore") {
    return { part: "person", gives: { kind: "person_unarchived" } };
  }

  const one = ONE_EFFECT.get(name);

  if (one !== undefined && field !== undefined) {
    return { part: one.part, gives: { kind: one.kind, field } };
  }

  return { part: whole === undefined ? "fill_in" : "household" };
}

export function fieldClearedBy(identity: string): string | undefined {
  const gives = partOf(identity)?.gives;

  return gives?.kind === "field_cleared" ? gives.field : undefined;
}

export const fieldsToClear = (
  changes: readonly FieldChange[] | undefined,
): readonly string[] =>
  changes?.flatMap((change) =>
    !change.kept && change.clears ? [change.field] : [],
  ) ?? [];

export function householdOf(
  use: Pick<ColumnUse, "fields">,
  { effects, householdRows }: RowToWrite,
): HouseholdNamed | "alone" | undefined {
  const used = usedValues(use, effects);
  const sourceId = firstOf(used, "household_id");
  const secondPerson = firstOf(used, "household_person");

  if (sourceId === undefined) {
    return secondPerson === undefined ? undefined : { secondPerson };
  }

  if (secondPerson !== undefined) {
    return { sourceId, secondPerson };
  }

  return householdRows > 1 ? { sourceId } : "alone";
}

export const personValues = (
  use: ColumnUse,
  effects: readonly PersonValue[],
): readonly PersonValue[] => {
  const apart = new Set(
    use.fields.flatMap(({ key, kind }) => (OWN_PORT.has(kind) ? [key] : [])),
  );

  return effects.filter(({ field }) => !apart.has(field));
};

const toWrite = (used: Used, changes: readonly FieldChange[] | undefined) => {
  if (changes === undefined) {
    return used;
  }

  const wanted = new Set(
    changes.flatMap(({ field, kept }) => (kept ? [] : [field])),
  );

  return used.filter(({ field }) => wanted.has(field.key));
};

const restrictionsIn = (used: Used) =>
  used.filter(
    ({ field, value }) => field.kind === "restriction" && isYes(value.value),
  );

export const restrictionsOf = (
  use: Pick<ColumnUse, "fields">,
  effects: readonly PersonValue[],
): readonly string[] =>
  restrictionsIn(usedValues(use, effects)).map(({ field }) => field.key);

export function changesToMake(
  use: ColumnUse,
  row: RowToWrite,
  changes: readonly FieldChange[],
  existingRestrictions: readonly string[] = [],
): readonly FieldChange[] {
  const isAlone = householdOf(use, row) === "alone";

  const apart = new Set(
    use.fields.flatMap(({ key, kind }) =>
      NO_CHANGE_ALONE.has(kind) || (isAlone && kind === "household_id")
        ? [key]
        : [],
    ),
  );

  return [
    ...restrictionsIn(usedValues(use, row.effects)).map(
      ({ value: { field, value } }): FieldChange =>
        existingRestrictions.includes(field)
          ? { field, kept: true, alreadyRestricted: true }
          : { field, kept: false, result: value },
    ),
    ...changes.filter(({ field }) => !apart.has(field)),
  ];
}

function restrictionsToAdd(
  all: Used,
  changes: readonly FieldChange[] | undefined,
) {
  const existing = new Set(
    changes?.flatMap((change) =>
      change.kept && change.alreadyRestricted ? [change.field] : [],
    ),
  );

  return restrictionsIn(all)
    .map(({ field }) => field.key)
    .filter((key) => !existing.has(key));
}

export function ownPortWrites(
  use: ColumnUse,
  row: RowToWrite,
  changes?: readonly FieldChange[],
): RowWrites {
  const all = usedValues(use, row.effects);
  const used = toWrite(all, changes);

  const household = used.some(
    ({ field: { kind } }) =>
      kind === "household_id" || kind === "household_person",
  )
    ? householdOf(use, row)
    : undefined;

  return {
    restrictions: restrictionsToAdd(all, changes),
    optIns: used.flatMap(({ field, value }) =>
      field.kind === "opt_in_date" ? [value] : [],
    ),
    household: household === "alone" ? undefined : household,
  };
}

export function hasSomethingToWrite(
  use: Pick<ColumnUse, "fields">,
  row: RowToWrite,
  changes?: readonly FieldChange[],
): boolean {
  const all = usedValues(use, row.effects);

  return (
    fieldsToClear(changes).length > 0 ||
    restrictionsToAdd(all, changes).length > 0 ||
    toWrite(all, changes).some(
      ({ field: { kind } }) =>
        !NO_CHANGE_ALONE.has(kind) &&
        (kind !== "household_id" || householdOf(use, row) !== "alone"),
    )
  );
}

const keysOf = (
  { fields }: Pick<ColumnUse, "fields">,
  ...kinds: readonly PeopleFieldKind[]
) => fields.flatMap(({ key, kind }) => (kinds.includes(kind) ? [key] : []));

export const tagFieldsOf = (
  use: Pick<ColumnUse, "fields">,
): ReadonlySet<string> => new Set(keysOf(use, "tag"));

export const listsOf = (
  use: Pick<ColumnUse, "fields">,
  effects: readonly PersonValue[],
): readonly PersonValue[] =>
  usedValues(use, effects).flatMap(({ field, value }) =>
    field.kind === "list" ? [value] : [],
  );

export const sourceFieldsOf = (
  use: ColumnUse,
  effects: readonly PersonValue[],
): readonly string[] =>
  usedValues(use, effects).flatMap(({ field: { key, kind } }) =>
    kind === "source_id" ? [key] : [],
  );

export const householdFieldsOf = (
  use: ColumnUse,
  effects: readonly PersonValue[],
): readonly string[] =>
  usedValues(use, effects).flatMap(({ field: { key, kind } }) =>
    kind === "household_id" || kind === "household_person" ? [key] : [],
  );

export const matchedIdentities = (
  use: ColumnUse,
  identity: string,
  restores = false,
): readonly string[] => [
  identity,
  ...keysOf(use, "restriction").map((key) =>
    partIdentity.restriction(identity, key),
  ),
  ...keysOf(use, "opt_in_date").map((key) => partIdentity.optIn(identity, key)),
  partIdentity.household(identity),
  ...(use.clear ?? []).map((field) => partIdentity.clear(identity, field)),
  ...(restores ? [partIdentity.restore(identity)] : []),
];

const flaggedIn = (used: Used, kind: "makes_current" | "makes_primary") =>
  new Set(
    used.flatMap(({ field, value }) =>
      field.kind === kind && isYes(value.value) ? [detailOf(field)] : [],
    ),
  );

const mainValues = (used: Used): ReadonlySet<PersonValue | undefined> =>
  new Set(
    [...flaggedIn(used, "makes_primary")].map(
      (detail) =>
        used.find(
          ({ field }) =>
            (field.kind === "email" || field.kind === "phone") &&
            detailOf(field) === detail,
        )?.value,
    ),
  );

export function newMainValues(
  use: Pick<ColumnUse, "fields">,
  effects: readonly PersonValue[],
  changes: readonly FieldChange[],
): readonly PersonValue[] {
  const all = usedValues(use, effects);
  const main = mainValues(all);

  return toWrite(all, changes).flatMap(({ value }) =>
    main.has(value) ? [value] : [],
  );
}

interface PersonChanges {
  readonly additions: readonly PersonAddition[];
  readonly replacements: readonly PersonValue[];
}

export const needsFillIn = (
  { additions, replacements }: PersonChanges,
  { restrictions }: RowWrites,
  hasBinding: boolean,
) =>
  replacements.length > 0 ||
  additions.length > 0 ||
  (hasBinding && restrictions.length === 0);

export function personChanges(
  use: ColumnUse,
  effects: readonly PersonValue[],
  changes: readonly FieldChange[],
  today: string,
): PersonChanges {
  const all = usedValues(use, effects);

  const primary = mainValues(all);
  const current = flaggedIn(all, "makes_current");
  const additions: PersonAddition[] = [];
  const replacements: PersonValue[] = [];

  const replacing = new Set(
    changes.flatMap((change) =>
      !change.kept && change.replaces ? [change.field] : [],
    ),
  );

  const addresses = new Set<string>();

  for (const { field, value } of toWrite(all, changes)) {
    const { key, kind } = field;

    switch (kind) {
      case "email":
      case "phone": {
        additions.push({
          add: "contact",
          field: key,
          value,
          primary: primary.has(value),
        });

        break;
      }

      case "address":
      case "postal_code": {
        addresses.add(detailOf(field));

        break;
      }

      case "tag":
      case "list": {
        additions.push({ add: kind, field: key, value });

        break;
      }

      case "option":
      case "text":
      case "date":
      case "yes_no": {
        if (replacing.has(key)) {
          replacements.push(value);
        } else {
          additions.push({ add: "empty_field", field: key, value });
        }

        break;
      }

      case "household_id":
      case "household_person":
      case "makes_current":
      case "makes_primary":
      case "opt_in_date":
      case "restriction":
      case "source_id": {
        break;
      }

      default: {
        throw new Error("unexpected_failure");
      }
    }
  }

  for (const address of addresses) {
    additions.push({
      add: "address",
      field: address,
      parts: all.flatMap(({ field, value }) =>
        (field.kind === "address" || field.kind === "postal_code") &&
        detailOf(field) === address
          ? [value]
          : [],
      ),
      previousEndsOn: current.has(address) ? today : undefined,
    });
  }

  return { additions, replacements };
}

export function additionFields(
  use: ColumnUse,
  effects: readonly PersonValue[],
  additions: readonly PersonAddition[],
): readonly string[] {
  const flags = usedValues(use, effects).filter(({ value }) =>
    isYes(value.value),
  );

  const flagsOf = (kind: "makes_current" | "makes_primary", detail: string) =>
    flags.flatMap(({ field }) =>
      field.kind === kind && detailOf(field) === detail ? [field.key] : [],
    );

  const groupOf = (key: string) => {
    const field = use.fields.find((each) => each.key === key);

    return field === undefined ? key : detailOf(field);
  };

  return additions.flatMap((addition) => {
    if (addition.add === "address") {
      return [
        ...addition.parts.map(({ field }) => field),
        ...(addition.previousEndsOn === undefined
          ? []
          : flagsOf("makes_current", addition.field)),
      ];
    }

    return addition.add === "contact" && addition.primary
      ? [addition.field, ...flagsOf("makes_primary", groupOf(addition.field))]
      : [addition.field];
  });
}
