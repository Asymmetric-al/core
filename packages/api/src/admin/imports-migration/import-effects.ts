import { z } from "zod";

import { EFFECT_KINDS, FIELD_RESULTS } from "./import-owners";
import type {
  Before,
  EffectKind,
  FieldResult,
  FoundWrite,
  PersonAddition,
  PersonEffect,
  PersonValue,
  RowEffect,
} from "./import-owners";
import { partOf } from "./row-writes";

export type Written = Extract<FoundWrite, { outcome: "written" }>;

export type Receipt = Pick<
  Written,
  "did" | "effects" | "fieldKeys" | "personId"
>;

export interface Asked {
  readonly restrictions?: readonly string[] | undefined;
  readonly lists?: readonly PersonValue[] | undefined;
  readonly additions?: readonly PersonAddition[] | undefined;
  readonly mayAddPerson?: boolean | undefined;
}

const writeId = z.guid();

const beforeSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("absent"), write: writeId.optional() }),
  z.object({ state: z.literal("null"), write: writeId }),
  z.object({ state: z.literal("empty"), write: writeId }),
  z.object({
    state: z.literal("value"),
    type: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/u),
    value: z.string(),
    write: writeId,
  }),
]);

export const effectsSchema = z.array(
  z.object({
    kind: z.enum(EFFECT_KINDS),
    personId: z.guid(),
    write: writeId,
    field: z.string().trim().min(1).optional(),
    itemId: z.guid().optional(),
    parentId: z.guid().optional(),
    before: beforeSchema.optional(),
  }),
);

interface KindRule {
  readonly field?: true;
  readonly item?: true;
  readonly parent?: true;
  readonly before?: readonly Before["state"][];
  readonly type?: string;
}

const KIND_RULES: Readonly<Record<EffectKind, KindRule>> = {
  person_created: {},
  person_unarchived: {},
  restriction_added: { field: true, item: true },
  evidence_kept: { field: true, item: true },
  household_created: { item: true },
  household_linked: { item: true, parent: true },
  field_filled: { field: true, before: ["absent", "null", "empty"] },
  field_replaced: { field: true, before: ["value"] },
  field_cleared: { field: true, before: ["value"] },
  tags_changed: {
    field: true,
    before: ["absent", "empty", "value"],
    type: "tag_set",
  },
  mailbox_shared: { field: true },
  contact_added: { field: true, item: true },
  contact_made_main: {
    field: true,
    item: true,
    before: ["absent", "value"],
    type: "detail",
  },
  address_added: { field: true, item: true },
  address_ended: {
    field: true,
    item: true,
    parent: true,
    before: ["null", "value"],
    type: "date",
  },
  list_joined: { field: true, item: true, parent: true },
};

const followsKind = ({
  kind,
  field,
  itemId,
  parentId,
  before,
}: PersonEffect) => {
  const rule = KIND_RULES[kind];

  return (
    (field !== undefined) === (rule.field ?? false) &&
    (itemId !== undefined) === (rule.item ?? false) &&
    (parentId !== undefined) === (rule.parent ?? false) &&
    (before === undefined
      ? rule.before === undefined
      : rule.before?.includes(before.state) === true &&
        (before.state !== "value" ||
          before.type === (rule.type ?? before.type)))
  );
};

export const isResult = (did: Written["did"][number]): did is FieldResult =>
  FIELD_RESULTS.some((result) => result === did);

const WROTE: ReadonlySet<Written["did"][number]> = new Set([
  "shares_address",
  "added",
  "replaced",
  "cleared",
  "added_not_current",
  "added_not_main",
]);

const ONE_FOR_EACH: Readonly<
  Partial<Record<EffectKind, readonly FieldResult[]>>
> = {
  field_filled: ["added"],
  field_replaced: ["replaced"],
  mailbox_shared: ["shares_address"],
  contact_added: ["added_not_main", "added"],
  address_added: ["added_not_current", "added"],
  list_joined: ["added"],
};

const GIVES: Readonly<Record<PersonAddition["add"], readonly EffectKind[]>> = {
  empty_field: ["field_filled"],
  contact: [
    "field_filled",
    "mailbox_shared",
    "contact_added",
    "contact_made_main",
  ],
  address: ["address_added", "address_ended"],
  tag: ["tags_changed"],
  list: ["list_joined"],
};

const ofKind = (effects: readonly PersonEffect[], kind: EffectKind) =>
  effects.filter((effect) => effect.kind === kind);

const hasOwnItems = (effects: readonly PersonEffect[]) => {
  const items = effects.flatMap(({ kind, itemId }) =>
    itemId === undefined ? [] : [`${kind}/${itemId}`],
  );

  return new Set(items).size === items.length;
};

const isAbout = (personId: string, effects: readonly PersonEffect[]) =>
  effects.every((effect) => effect.personId === personId);

function listsFit(
  joined: readonly PersonEffect[],
  lists: readonly PersonValue[],
): boolean {
  const fields = new Set<string | undefined>(lists.map(({ field }) => field));
  const names = new Set(lists.map(({ value }) => value.trim().toLowerCase()));

  return (
    joined.length >= names.size &&
    joined.length <= lists.length &&
    joined.every(({ field }) => fields.has(field))
  );
}

function personFits(
  { personId, effects }: Receipt,
  { restrictions, lists }: Asked,
): boolean {
  const saved = ofKind(effects, "restriction_added").map(({ field }) => field);
  const joined = ofKind(effects, "list_joined");
  const kept = new Set(saved);
  const wanted = new Set(restrictions ?? saved);

  return (
    isAbout(personId, effects) &&
    ofKind(effects, "person_created").length === 1 &&
    effects.length === 1 + kept.size + joined.length &&
    kept.size === wanted.size &&
    [...wanted].every((field) => kept.has(field)) &&
    (lists === undefined || listsFit(joined, lists))
  );
}

function householdFits(
  { personId, effects }: Receipt,
  mayAddPerson: boolean,
): boolean {
  const links = ofKind(effects, "household_linked");
  const homes = ofKind(effects, "household_created");
  const added = ofKind(effects, "person_created");
  const members = new Set(links.map((link) => link.personId));

  return (
    links.length > 0 &&
    members.size === links.length &&
    new Set(links.map(({ parentId }) => parentId)).size === 1 &&
    homes.length <= 1 &&
    homes.every(
      (home) =>
        home.personId === personId &&
        home.itemId === links[0]?.parentId &&
        members.has(personId),
    ) &&
    added.length <= Number(mayAddPerson) &&
    added.every(
      (person) => person.personId !== personId && members.has(person.personId),
    ) &&
    effects.length === links.length + homes.length + added.length
  );
}

function isAsAsked(
  effects: readonly PersonEffect[],
  results: readonly {
    readonly field: string | undefined;
    readonly did: string;
  }[],
  additions: readonly PersonAddition[],
): boolean {
  return additions.every((addition) => {
    const { add, field } = addition;
    const own = effects.filter((effect) => effect.field === field);
    const made = ofKind(own, "contact_made_main").length;
    const answers = results.filter((result) => result.field === field);

    const main = additions
      .filter((each) => each.field === field)
      .filter(
        (each, index) =>
          each.add === "contact" &&
          each.primary &&
          answers[index]?.did === "added",
      ).length;

    return (
      own.every(({ kind }) => GIVES[add].includes(kind)) &&
      made === (ofKind(own, "field_filled").length > 0 ? 0 : main) &&
      (ofKind(own, "address_ended").length === 0 ||
        (add === "address" && addition.previousEndsOn !== undefined))
    );
  });
}

function fillInFits(
  { personId, did, fieldKeys, effects }: Receipt,
  tagFields: ReadonlySet<string>,
  additions: readonly PersonAddition[] | undefined,
): boolean {
  const results = did.map((result, index) => ({
    field: fieldKeys?.[index],
    did: result,
  }));

  const open = results.filter((result) => WROTE.has(result.did));

  const settles = ({ kind, field }: PersonEffect) => {
    const [place] = (ONE_FOR_EACH[kind] ?? []).flatMap((result) => {
      const index = open.findIndex(
        (each) => each.did === result && (each.field ?? field) === field,
      );

      return index === -1 ? [] : [index];
    });

    return place !== undefined && open.splice(place, 1).length === 1;
  };

  const belongs = ({ kind, field, itemId, parentId }: PersonEffect) => {
    if (kind === "contact_made_main") {
      return ofKind(effects, "contact_added").some(
        (detail) => detail.field === field && detail.itemId === itemId,
      );
    }

    return (
      kind === "tags_changed" ||
      (kind === "address_ended" &&
        ofKind(effects, "address_added").some(
          (address) => address.field === field && address.itemId === parentId,
        ))
    );
  };

  const fits = effects.every((effect) =>
    effect.kind in ONE_FOR_EACH ? settles(effect) : belongs(effect),
  );

  const tags = ofKind(effects, "tags_changed");

  const isTag = (result: (typeof results)[number]) =>
    result.did === "added" &&
    (result.field === undefined
      ? open.length === 1
      : tagFields.has(result.field));

  return (
    fits &&
    isAbout(personId, effects) &&
    tags.length === Number(open.length > 0) &&
    open.every(isTag) &&
    tags.every(({ field }) =>
      open.some((result) => (result.field ?? field) === field),
    ) &&
    (additions === undefined || isAsAsked(effects, results, additions))
  );
}

export function effectsFit(
  identity: string,
  receipt: Receipt,
  tagFields: ReadonlySet<string>,
  asked: Asked = {},
): boolean {
  const written = partOf(identity);
  const { did, effects, personId } = receipt;

  if (
    written === undefined ||
    !effects.every(followsKind) ||
    !hasOwnItems(effects)
  ) {
    return false;
  }

  if (written.part === "fill_in" && written.gives === undefined) {
    return fillInFits(receipt, tagFields, asked.additions);
  }

  if (!did.some((result) => WROTE.has(result))) {
    return effects.length === 0;
  }

  if (written.gives !== undefined) {
    const { kind, field } = written.gives;

    return (
      effects.length === 1 &&
      isAbout(personId, effects) &&
      effects.every((effect) => effect.kind === kind && effect.field === field)
    );
  }

  return written.part === "person"
    ? personFits(receipt, asked)
    : householdFits(receipt, asked.mayAddPerson ?? true);
}

export const inRow = (
  identity: string,
  effects: readonly PersonEffect[],
): readonly RowEffect[] => {
  const part = partOf(identity)?.part;

  if (part === undefined) {
    throw new Error("unexpected_failure");
  }

  return effects.map((effect) => ({ ...effect, part }));
};

export const storedEffect = ({
  part,
  kind,
  personId,
  write,
  field,
  itemId,
  parentId,
  before,
}: RowEffect) => ({
  part,
  kind,
  record_id: personId,
  write_id: write,
  ...(field !== undefined && { field_key: field }),
  ...(itemId !== undefined && { item_id: itemId }),
  ...(parentId !== undefined && { parent_id: parentId }),
  ...(before !== undefined && {
    before: {
      state: before.state,
      ...(before.state === "value" && {
        type: before.type,
        value: before.value,
      }),
      ...(before.write !== undefined && { write_id: before.write }),
    },
  }),
});
