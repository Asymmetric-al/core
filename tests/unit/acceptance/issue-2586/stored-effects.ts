import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

export const ANA = randomUUID();
export const BEN = randomUUID();
export const ITEM = randomUUID();
export const PARENT = randomUUID();
export const LAST_WRITE = randomUUID();

export const was = (type: string, value: string): JsonObject => ({
  state: "value",
  type,
  value,
  write_id: LAST_WRITE,
});

export const by = (effect: JsonObject, person: string = ANA): JsonObject => ({
  write_id: randomUUID(),
  ...effect,
  record_id: person,
});

export const created = (person: string = ANA) =>
  by({ kind: "person_created", part: "person" }, person);

export const UNARCHIVED = by({ kind: "person_unarchived", part: "person" });

export const FILLED = by({
  kind: "field_filled",
  part: "fill_in",
  field_key: "employer",
  before: { state: "absent" },
});

export const REPLACED = by({
  kind: "field_replaced",
  part: "fill_in",
  field_key: "job",
  before: was("text", "Coach"),
});

export const CLEARED = by({
  kind: "field_cleared",
  part: "fill_in",
  field_key: "region",
  before: was("option", "north"),
});

export const SHARED = by({
  kind: "mailbox_shared",
  part: "fill_in",
  field_key: "email",
});

export const PHONE = by({
  kind: "contact_added",
  part: "fill_in",
  field_key: "phone",
  item_id: ITEM,
});

export const MADE_MAIN = by({
  kind: "contact_made_main",
  part: "fill_in",
  field_key: "phone",
  item_id: ITEM,
  before: was("detail", PARENT),
});

export const TAGGED = by({
  kind: "tags_changed",
  part: "fill_in",
  field_key: "tag",
  before: was("tag_set", JSON.stringify([ITEM])),
});

export const ENDED = by({
  kind: "address_ended",
  part: "fill_in",
  field_key: "address",
  item_id: PARENT,
  parent_id: ITEM,
  before: { state: "null", write_id: LAST_WRITE },
});

export const JOINED = by({
  kind: "list_joined",
  part: "fill_in",
  field_key: "list",
  item_id: ITEM,
  parent_id: PARENT,
});

export const RESTRICTED = by({
  kind: "restriction_added",
  part: "restriction",
  field_key: "no_mail",
  item_id: ITEM,
});

export const OPTED_IN = by({
  kind: "evidence_kept",
  part: "opt_in",
  field_key: "opted_in",
  item_id: ITEM,
});

export const LINKED = by({
  kind: "household_linked",
  part: "household",
  item_id: ITEM,
  parent_id: PARENT,
});

export const ON_A_MATCH: readonly JsonObject[] = [
  RESTRICTED,
  OPTED_IN,
  by({ kind: "household_created", part: "household", item_id: PARENT }),
  LINKED,
  FILLED,
  REPLACED,
  CLEARED,
  TAGGED,
  PHONE,
  MADE_MAIN,
  by({
    kind: "address_added",
    part: "fill_in",
    field_key: "address",
    item_id: ITEM,
  }),
  ENDED,
  JOINED,
  SHARED,
];

export const matched = (effects: Json, more: JsonObject = {}): JsonObject => ({
  row_number: 2,
  outcome: "filled_in",
  reason_code: null,
  saved_with_kept: false,
  record_id: ANA,
  changes: [
    { field: "employer", kept: false, result: "North" },
    { field: "job", kept: false, replaces: true, result: "Guide" },
    { field: "region", kept: false, clears: true, result: "" },
    { field: "email", kept: false, replaces: true, result: "a@example.org" },
    { field: "phone", kept: true },
  ],
  changed: true,
  effects,
  ...more,
});

export const added = (effects: Json, more: JsonObject = {}): JsonObject =>
  matched(effects, {
    outcome: "added",
    changes: null,
    changed: false,
    ...more,
  });

export const kindOf = ({ kind }: JsonObject) => z.string().parse(kind);

export const restored = (effects: Json, more: JsonObject = {}): JsonObject =>
  matched(effects, { restores: true, ...more });

export const rowWith = (effect: JsonObject) => {
  switch (kindOf(effect)) {
    case "person_created": {
      return added([effect]);
    }

    case "person_unarchived": {
      return restored([effect]);
    }

    default: {
      return matched([effect]);
    }
  }
};

const isBefore = z.looseObject({ before: z.record(z.string(), z.json()) });

export const storedAs = (
  row: number,
  effects: readonly JsonObject[],
  written: JsonObject,
): JsonObject[] =>
  effects.map((effect, index) => ({
    ...Object.fromEntries(
      Object.entries(effect).filter(([key]) => key !== "before"),
    ),
    row_number: row,
    ordinal: index + 1,
    stays: ["restriction_added", "evidence_kept"].includes(kindOf(effect)),
    ...written,
  }));

export const valuesOf = (
  row: number,
  effects: readonly JsonObject[],
): JsonObject[] =>
  effects.flatMap((effect, index) => {
    const { data } = isBefore.safeParse(effect);

    return data === undefined
      ? []
      : [{ row_number: row, ordinal: index + 1, ...data.before }];
  });
