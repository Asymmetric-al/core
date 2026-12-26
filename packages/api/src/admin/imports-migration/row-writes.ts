import { detailOf, isYes } from "./column-use";
import type { ColumnUse, UsedField } from "./column-use";
import type {
  FieldChange,
  HouseholdNamed,
  PeopleFieldKind,
  PersonAddition,
  PersonValue,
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
  optIn: (identity: string, index: number) => `${identity}/opt-in/${index + 1}`,
  household: (identity: string) => `${identity}/household`,
} as const;

export const personIdentity = (importId: string, row: number) =>
  `import/${importId}/row/${row}`;

export const planIdentity = (
  importId: string,
  planRevision: number,
  row: number,
) => `import/${importId}/plan/${planRevision}/row/${row}`;

export function householdOf(
  use: ColumnUse,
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

export function changesToMake(
  use: ColumnUse,
  row: RowToWrite,
  changes: readonly FieldChange[],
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
      ({ value: { field, value } }) => ({
        field,
        kept: false as const,
        result: value,
      }),
    ),
    ...changes.filter(({ field }) => !apart.has(field)),
  ];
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
    restrictions: restrictionsIn(all).map(({ field }) => field.key),
    optIns: used.flatMap(({ field, value }) =>
      field.kind === "opt_in_date" ? [value] : [],
    ),
    household: household === "alone" ? undefined : household,
  };
}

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

export const needsFillIn = (
  additions: readonly PersonAddition[],
  { restrictions }: RowWrites,
  hasBinding: boolean,
) => additions.length > 0 || (hasBinding && restrictions.length === 0);

export function personAdditions(
  use: ColumnUse,
  effects: readonly PersonValue[],
  changes: readonly FieldChange[],
  today: string,
): readonly PersonAddition[] {
  const all = usedValues(use, effects);

  const primary = mainValues(all);
  const current = flaggedIn(all, "makes_current");
  const additions: PersonAddition[] = [];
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

      case "text":
      case "date":
      case "yes_no": {
        additions.push({ add: "empty_field", field: key, value });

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

  return additions;
}
