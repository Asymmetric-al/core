import { randomUUID } from "node:crypto";

import type {
  EffectKind,
  FieldResult,
  PersonEffect,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

type Details = Omit<PersonEffect, "kind" | "personId" | "write">;

const receipt = (
  kind: EffectKind,
  personId: string,
  details: Details = {},
): PersonEffect => ({ kind, personId, write: randomUUID(), ...details });

const earlier = (value: string) => ({
  state: "value" as const,
  type: "text",
  value,
  write: randomUUID(),
});

export const personCreated = (
  personId: string,
  write: string = randomUUID(),
) => ({
  ...receipt("person_created", personId),
  write,
});

export const fieldFilled = (personId: string, field: string) =>
  receipt("field_filled", personId, { field, before: { state: "absent" } });

export const fieldReplaced = (
  personId: string,
  field: string,
  value = "Southside",
) =>
  receipt("field_replaced", personId, {
    field,
    before: earlier(value),
  });

export const fieldCleared = (
  personId: string,
  field: string,
  value = "Southside",
) =>
  receipt("field_cleared", personId, {
    field,
    before: earlier(value),
  });

export const filledOrReplaced = (
  personId: string,
  did: readonly FieldResult[],
  fieldAt: (index: number) => string,
): readonly PersonEffect[] =>
  did.flatMap((result, index) => {
    const field = fieldAt(index);

    if (result === "replaced") {
      return [fieldReplaced(personId, field)];
    }

    return result === "added" ? [fieldFilled(personId, field)] : [];
  });
