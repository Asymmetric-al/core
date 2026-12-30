import { detailOf, isAddressKind, isYes } from "./column-use";
import type {
  FieldChange,
  PeopleField,
  PeopleFieldKind,
  PersonValue,
} from "./import-owners";
import { ADDITION_WORDS, KEPT_WORDS, willNotBeWritten } from "./import-words";
import type { Sights } from "./record-sight";
import { joined } from "./row-cells";
import type { KnownFields } from "./row-cells";
import { newMainValues } from "./row-writes";

interface ChangeRow {
  readonly record_id: string | null;
  readonly cells: readonly {
    readonly field: string | null;
    readonly value: string;
  }[];
  readonly changes: readonly FieldChange[] | null;
  readonly household_rows: number;
}

export interface ShownChange {
  readonly label: string;
  readonly now: string | undefined;
  readonly inYourFile: string | undefined;
  readonly result: string | undefined;
  readonly note: string | undefined;
  readonly clears?: true;
}

const BESIDE: ReadonlySet<PeopleFieldKind> = new Set([
  "address",
  "email",
  "list",
  "phone",
  "postal_code",
  "tag",
] as const);

export const isAlone = (
  { cells, household_rows: rows }: Pick<ChangeRow, "cells" | "household_rows">,
  fields: KnownFields,
  locked?: ReadonlySet<string>,
) => {
  const has = (wanted: PeopleFieldKind) =>
    cells.some(
      ({ field, value }) =>
        field !== null &&
        !locked?.has(field) &&
        fields.get(field)?.kind === wanted &&
        value.trim() !== "",
    );

  return rows === 1 && has("household_id") && !has("household_person");
};

const makesCurrent = (
  { cells }: ChangeRow,
  address: PeopleField,
  fields: KnownFields,
) =>
  cells.some(({ field, value }) => {
    const known = field === null ? undefined : fields.get(field);

    return (
      known?.kind === "makes_current" &&
      detailOf(known) === detailOf(address) &&
      isYes(value)
    );
  });

const mainFields = (
  { cells, changes }: ChangeRow,
  now: readonly PersonValue[],
  fields: KnownFields,
): ReadonlySet<string> => {
  const brought = cells.flatMap(({ field, value }) =>
    field === null ? [] : [{ field, value }],
  );

  const partOf = (key: string) => {
    const known = fields.get(key);

    return known === undefined ? key : detailOf(known);
  };

  return new Set(
    newMainValues({ fields: [...fields.values()] }, brought, changes ?? [])
      .filter(({ field, value }) => {
        const present = now.filter(
          (detail) => partOf(detail.field) === partOf(field),
        );

        return (
          present.length > 0 &&
          present.every((detail) => detail.value.trim() !== value.trim())
        );
      })
      .map(({ field }) => field),
  );
};

const besideNote = (row: ChangeRow, field: PeopleField, fields: KnownFields) =>
  isAddressKind(field.kind) && makesCurrent(row, field, fields)
    ? ADDITION_WORDS.movedHere
    : ADDITION_WORDS.beside;

export function changesOf(
  row: ChangeRow,
  sights: Sights,
  known: KnownFields,
  locked: ReadonlySet<string>,
  blocked: boolean,
  hiddenFields: ReadonlySet<string>,
): readonly ShownChange[] | undefined {
  const { record_id: id, changes, cells } = row;
  const sight = id === null ? undefined : sights.get(id);

  if (changes === null || sight?.sight !== "seen") {
    return undefined;
  }

  const fields = new Map([...known].filter(([key]) => !locked.has(key)));
  const main = mainFields(row, sight.now, fields);

  const visible = changes.filter(
    (change) =>
      !hiddenFields.has(change.field) &&
      (!change.kept || !change.alreadyRestricted),
  );

  return visible.map((change) => {
    const now = joined(sight.now, change.field);
    const field = known.get(change.field);

    const shown = {
      label: field?.label ?? change.field,
      now,
      inYourFile:
        !change.kept && change.clears ? undefined : joined(cells, change.field),
      ...(!change.kept && change.clears && { clears: true as const }),
    };

    if (change.kept) {
      return { ...shown, result: now, note: KEPT_WORDS };
    }

    if (locked.has(change.field)) {
      return { ...shown, result: now, note: willNotBeWritten(shown.label) };
    }

    if (blocked || (field?.kind === "household_id" && isAlone(row, fields))) {
      return { ...shown, result: now, note: undefined };
    }

    if (change.clears === true) {
      return { ...shown, result: undefined, note: undefined };
    }

    if (main.has(change.field)) {
      return {
        ...shown,
        result: change.result,
        note: ADDITION_WORDS.becomesMain,
      };
    }

    if (change.replaces === true) {
      return { ...shown, result: change.result, note: ADDITION_WORDS.replaces };
    }

    return {
      ...shown,
      result: change.result,
      note:
        now !== undefined && field !== undefined && BESIDE.has(field.kind)
          ? besideNote(row, field, fields)
          : undefined,
    };
  });
}
