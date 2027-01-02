import type { Json } from "@asym/database/types";
import { z } from "zod";

import type { StoredCount, StoredEffect } from "./harness";

const id = z.guid();
const text = z.string();
const key = text.refine((value) => value.trim() !== "");

const orNull = <Type extends z.ZodType>(type: Type) =>
  type.nullish().transform((value) => value ?? null);

const beforeSchema = z.strictObject({
  state: z.enum(["absent", "null", "empty", "value"]),
  type: orNull(text),
  value: orNull(text),
  write_id: orNull(id),
});

const sentSchema = z.array(
  z.strictObject({
    part: text,
    kind: text,
    record_id: id,
    write_id: orNull(id),
    field_key: orNull(key),
    item_id: orNull(id),
    parent_id: orNull(id),
    before: orNull(beforeSchema),
  }),
);

type Sent = z.output<typeof sentSchema>[number];

type State = z.output<typeof beforeSchema>["state"];

interface Kind {
  readonly parts: readonly string[];
  readonly names: readonly ("field_key" | "item_id" | "parent_id")[];
  readonly before?: readonly State[];
  readonly type?: string;
}

const KINDS: ReadonlyMap<string, Kind> = new Map<string, Kind>([
  ["person_created", { parts: ["person", "household"], names: [] }],
  ["person_unarchived", { parts: ["person"], names: [] }],
  [
    "restriction_added",
    { parts: ["person", "restriction"], names: ["field_key", "item_id"] },
  ],
  ["evidence_kept", { parts: ["opt_in"], names: ["field_key", "item_id"] }],
  ["household_created", { parts: ["household"], names: ["item_id"] }],
  [
    "household_linked",
    { parts: ["household"], names: ["item_id", "parent_id"] },
  ],
  [
    "field_filled",
    {
      parts: ["fill_in"],
      names: ["field_key"],
      before: ["absent", "null", "empty"],
    },
  ],
  [
    "field_replaced",
    { parts: ["fill_in"], names: ["field_key"], before: ["value"] },
  ],
  [
    "field_cleared",
    { parts: ["fill_in"], names: ["field_key"], before: ["value"] },
  ],
  [
    "tags_changed",
    {
      parts: ["fill_in"],
      names: ["field_key"],
      before: ["absent", "empty", "value"],
      type: "tag_set",
    },
  ],
  ["mailbox_shared", { parts: ["fill_in"], names: ["field_key"] }],
  ["contact_added", { parts: ["fill_in"], names: ["field_key", "item_id"] }],
  [
    "contact_made_main",
    {
      parts: ["fill_in"],
      names: ["field_key", "item_id"],
      before: ["absent", "value"],
      type: "detail",
    },
  ],
  ["address_added", { parts: ["fill_in"], names: ["field_key", "item_id"] }],
  [
    "address_ended",
    {
      parts: ["fill_in"],
      names: ["field_key", "item_id", "parent_id"],
      before: ["null", "value"],
      type: "date",
    },
  ],
  [
    "list_joined",
    {
      parts: ["person", "fill_in"],
      names: ["field_key", "item_id", "parent_id"],
    },
  ],
]);

const STAYS = new Set(["restriction_added", "evidence_kept"]);
const PARTLY = new Set(["restriction_partly_saved", "row_unfinished"]);

const changesSchema = z.array(
  z.looseObject({
    field: text,
    kept: z.boolean(),
    replaces: z.boolean().default(false),
    clears: z.boolean().default(false),
  }),
);

export interface Captured extends StoredCount {
  readonly effects: readonly StoredEffect[];
}

export interface RowToCapture {
  readonly row_number: number;
  readonly outcome: string;
  readonly reason_code: string | null;
  readonly saved_with_kept?: boolean | undefined;
  readonly record_id: string | null;
  readonly changes: Json;
  readonly changed: boolean;
  readonly restores?: boolean;
  readonly effects?: Json | undefined;
}

const isWellFormed = (effect: Sent) => {
  const rule = KINDS.get(effect.kind);
  const { before } = effect;

  if (!rule?.parts.includes(effect.part) || effect.write_id === null) {
    return false;
  }

  const hasNames = (["field_key", "item_id", "parent_id"] as const).every(
    (name) => (effect[name] !== null) === rule.names.includes(name),
  );

  if (!hasNames || before === null) {
    return hasNames && rule.before === undefined;
  }

  const isValue = before.state === "value";

  return (
    rule.before?.includes(before.state) === true &&
    (before.type !== null) === isValue &&
    (before.value !== null) === isValue &&
    (!isValue || before.type === (rule.type ?? before.type)) &&
    (before.write_id !== null || before.state === "absent")
  );
};

const wasPlanned = (
  { kind, field_key: field }: Sent,
  changes: z.output<typeof changesSchema>,
) => {
  const written = changes.filter(
    (change) => change.field === field && !change.kept,
  );

  switch (kind) {
    case "field_filled": {
      return written.some(({ replaces, clears }) => !replaces && !clears);
    }

    case "field_replaced": {
      return written.some(({ replaces }) => replaces);
    }

    case "field_cleared": {
      return written.some(({ clears }) => clears);
    }

    case "mailbox_shared": {
      return written.length > 0;
    }

    default: {
      return true;
    }
  }
};

const mayHaveEffects = ({
  outcome,
  reason_code: reason,
  saved_with_kept: saved,
}: RowToCapture) =>
  outcome === "added" ||
  outcome === "filled_in" ||
  (outcome === "kept" && saved === true) ||
  (outcome === "not_filled_in" && PARTLY.has(reason ?? ""));

const fitsRow = (row: RowToCapture, effects: readonly Sent[]) => {
  const people = effects.filter(
    ({ kind, part }) => kind === "person_created" && part === "person",
  );

  const restored = effects.filter(({ kind }) => kind === "person_unarchived");

  if (
    people.length !== Number(row.outcome === "added") ||
    restored.length > Number(row.restores === true)
  ) {
    return false;
  }

  if (row.outcome === "added") {
    return effects.every(({ part }) => part !== "fill_in");
  }

  return (
    (effects.length === 0 || mayHaveEffects(row)) &&
    effects.length > 0 === (row.changed || row.outcome === "filled_in")
  );
};

export function capturedIn(
  row: RowToCapture,
  writtenIn: "held_review" | "import",
  writtenBy: string,
): Captured | null {
  const { row_number, record_id: person } = row;

  if (row.effects === undefined) {
    return { row_number, captured_effects: null, effects: [] };
  }

  const sent = sentSchema.safeParse(row.effects).data;
  const changes = changesSchema.parse(row.changes);

  if (
    !sent?.every(
      (effect) =>
        isWellFormed(effect) &&
        (effect.record_id === person ||
          (effect.part === "household" &&
            ["household_linked", "person_created"].includes(effect.kind))) &&
        wasPlanned(effect, changes),
    ) ||
    !fitsRow(row, sent)
  ) {
    return null;
  }

  return {
    row_number,
    captured_effects: sent.length,
    effects: sent.map((effect, index): StoredEffect => ({
      ...effect,
      row_number,
      ordinal: index + 1,
      stays: STAYS.has(effect.kind),
      written_in: writtenIn,
      written_by: writtenBy,
    })),
  };
}
