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
  { fields }: ColumnUse,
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

export function ownPortWrites(
  use: ColumnUse,
  row: RowToWrite,
  changes?: readonly FieldChange[],
): RowWrites {
  const used = toWrite(usedValues(use, row.effects), changes);

  const household = used.some(
    ({ field: { kind } }) =>
      kind === "household_id" || kind === "household_person",
  )
    ? householdOf(use, row)
    : undefined;

  return {
    restrictions: used.flatMap(({ field, value }) =>
      field.kind === "restriction" && isYes(value.value) ? [field.key] : [],
    ),
    optIns: used.flatMap(({ field, value }) =>
      field.kind === "opt_in_date" ? [value] : [],
    ),
    household: household === "alone" ? undefined : household,
  };
}

export function personAdditions(
  use: ColumnUse,
  effects: readonly PersonValue[],
  changes: readonly FieldChange[],
  today: string,
): readonly PersonAddition[] {
  const all = usedValues(use, effects);

  const flagged = (kind: "makes_current" | "makes_primary") =>
    new Set(
      all.flatMap(({ field, value }) =>
        field.kind === kind && isYes(value.value) ? [detailOf(field)] : [],
      ),
    );

  const primary = flagged("makes_primary");
  const current = flagged("makes_current");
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
          primary: primary.delete(detailOf(field)),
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

      default: {
        break;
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
