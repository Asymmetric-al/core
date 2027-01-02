import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  effectsFit,
  inRow,
} from "../../../../packages/api/src/admin/imports-migration/import-effects";
import type {
  Asked,
  Receipt,
} from "../../../../packages/api/src/admin/imports-migration/import-effects";
import type {
  Before,
  EffectKind,
  PersonAddition,
  PersonEffect,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  partIdentity,
  personIdentity,
  planIdentity,
} from "../../../../packages/api/src/admin/imports-migration/row-writes";

const IMPORT = randomUUID();
const ANA = randomUUID();
const BEN = randomUUID();
const HOME = randomUUID();
const OTHER_HOME = randomUUID();
const ITEM = randomUUID();
const ENDED = randomUUID();

const ADDED = personIdentity(IMPORT, 2);
const MATCHED = planIdentity(IMPORT, 1, 2);
const HOUSEHOLD = partIdentity.household(MATCHED);

type Details = Partial<Omit<PersonEffect, "kind">>;

const effect = (kind: EffectKind, details: Details = {}): PersonEffect => ({
  kind,
  personId: ANA,
  write: randomUUID(),
  ...details,
});

const earlier = (type: string, value: string): Before => ({
  state: "value",
  type,
  value,
  write: randomUUID(),
});

const created = (personId = ANA) => effect("person_created", { personId });

const restricted = (field: string, details: Details = {}) =>
  effect("restriction_added", { field, itemId: randomUUID(), ...details });

const homeOf = (personId = ANA, itemId = HOME) =>
  effect("household_created", { personId, itemId });

const linked = (personId = ANA, parentId = HOME, itemId = randomUUID()) =>
  effect("household_linked", { personId, parentId, itemId });

const filled = (field: string, details: Details = {}) =>
  effect("field_filled", { field, before: { state: "absent" }, ...details });

const tagged = (field = "tag") =>
  effect("tags_changed", { field, before: earlier("tag_set", "[]") });

const contact = (field = "phone", itemId = ITEM) =>
  effect("contact_added", { field, itemId });

const madeMain = (field = "phone", itemId = ITEM) =>
  effect("contact_made_main", {
    field,
    itemId,
    before: earlier("detail", randomUUID()),
  });

const listed = (field = "list", itemId: string = randomUUID()) =>
  effect("list_joined", { field, itemId, parentId: HOME });

const moved = (field = "home") =>
  effect("address_added", { field, itemId: ITEM });

const endedAt = (field = "home", parentId = ITEM) =>
  effect("address_ended", {
    field,
    itemId: ENDED,
    parentId,
    before: earlier("date", "2027-01-01"),
  });

const TAGS = new Set(["tag", "interest"]);

const fits = (
  identity: string,
  did: Receipt["did"],
  effects: readonly PersonEffect[],
  asked?: Asked,
  fieldKeys?: Receipt["fieldKeys"],
) =>
  effectsFit(identity, { personId: ANA, did, effects, fieldKeys }, TAGS, asked);

type Wrong = readonly [string, readonly PersonEffect[]];

describe("#2586 the receipt of a person that the import adds", () => {
  const asked = { restrictions: ["no_mail", "no_contact"] };

  it("holds the person once and every restriction that was asked for", () => {
    const effects = [
      created(),
      restricted("no_mail"),
      restricted("no_contact"),
    ];

    expect(fits(ADDED, ["added"], effects, asked)).toBe(true);
    expect(fits(ADDED, ["added"], effects)).toBe(true);
    expect(fits(ADDED, ["added"], [created()], { restrictions: [] })).toBe(
      true,
    );
  });

  it.each<Wrong>([
    ["names no person", [restricted("no_mail"), restricted("no_contact")]],
    [
      "names the person twice",
      [created(), created(), restricted("no_mail"), restricted("no_contact")],
    ],
    [
      "names somebody else",
      [
        created(BEN),
        restricted("no_mail", { personId: BEN }),
        restricted("no_contact", { personId: BEN }),
      ],
    ],
    ["leaves out a restriction", [created(), restricted("no_mail")]],
    [
      "brings a restriction that nobody asked for",
      [
        created(),
        restricted("no_mail"),
        restricted("no_contact"),
        restricted("no_email"),
      ],
    ],
    [
      "brings one restriction twice",
      [
        created(),
        restricted("no_mail"),
        restricted("no_mail"),
        restricted("no_contact"),
      ],
    ],
    [
      "names a value beside the person",
      [
        created(),
        restricted("no_mail"),
        restricted("no_contact"),
        filled("employer"),
      ],
    ],
    ["is empty", []],
  ])("is refused when it %s", (_problem, effects) => {
    expect(fits(ADDED, ["added"], effects, asked)).toBe(false);
  });

  const values = (...lists: readonly (readonly [string, string])[]) => ({
    restrictions: [],
    lists: lists.map(([field, value]) => ({ field, value })),
  });

  it("names each list that the row puts the person on", () => {
    const news = values(["list", "News"]);
    const two = values(["list", "News"], ["list", "Prayer"]);

    expect(fits(ADDED, ["added"], [created(), listed()], news)).toBe(true);
    expect(fits(ADDED, ["added"], [created(), listed(), listed()], two)).toBe(
      true,
    );
    expect(fits(ADDED, ["added"], [created(), listed()])).toBe(true);
  });

  it("may name a list once that two columns of the row name", () => {
    const same = values(["list", "News"], ["letters", " news "]);
    const both = [created(), listed(), listed("letters")];

    expect(fits(ADDED, ["added"], [created(), listed()], same)).toBe(true);
    expect(fits(ADDED, ["added"], both, same)).toBe(true);
  });

  it.each<Wrong>([
    ["leaves out both lists", [created()]],
    ["leaves out one of two lists", [created(), listed()]],
    [
      "brings a list more than the row names",
      [created(), listed(), listed(), listed()],
    ],
    [
      "names a list in a column that holds none",
      [created(), listed(), listed("letters")],
    ],
    [
      "names one membership twice",
      [created(), listed("list", ITEM), listed("list", ITEM)],
    ],
    [
      "puts somebody else on a list",
      [
        created(),
        listed(),
        effect("list_joined", {
          personId: BEN,
          field: "list",
          itemId: ITEM,
          parentId: HOME,
        }),
      ],
    ],
  ])("is refused when it %s", (_problem, effects) => {
    const two = values(["list", "News"], ["list", "Prayer"]);

    expect(fits(ADDED, ["added"], effects, two)).toBe(false);
  });

  it("names no list when the row holds none", () => {
    expect(fits(ADDED, ["added"], [created(), listed()], values())).toBe(false);
  });
});

describe("#2586 the receipt of a household", () => {
  it.each<Wrong>([
    ["a household that was there", [linked()]],
    ["a new household", [homeOf(), linked()]],
    [
      "a new household with a new second person",
      [homeOf(), linked(), created(BEN), linked(BEN)],
    ],
    ["a second person who was there", [linked(), linked(BEN)]],
  ])("may name %s", (_what, effects) => {
    expect(fits(HOUSEHOLD, ["added"], effects)).toBe(true);
  });

  it.each<Wrong>([
    ["links nobody", [homeOf()]],
    ["links into two households", [linked(), linked(BEN, OTHER_HOME)]],
    ["links one person twice", [linked(), linked()]],
    [
      "makes a household for somebody else",
      [homeOf(BEN), linked(), linked(BEN)],
    ],
    [
      "makes another household than it links to",
      [homeOf(ANA, OTHER_HOME), linked()],
    ],
    [
      "makes a household without the person of the row",
      [homeOf(), linked(BEN)],
    ],
    ["makes two households", [homeOf(), homeOf(ANA, OTHER_HOME), linked()]],
    ["adds a second person without a link", [linked(), created(BEN)]],
    ["adds the person of the row", [linked(), created()]],
    [
      "adds two people",
      [linked(), created(BEN), linked(BEN), created(HOME), linked(HOME)],
    ],
    ["names a field", [linked(), filled("employer")]],
    ["is empty", []],
  ])("is refused when it %s", (_problem, effects) => {
    expect(fits(HOUSEHOLD, ["added"], effects)).toBe(false);
  });

  it("is refused when it adds a second person although the row names none", () => {
    const effects = [linked(), created(BEN), linked(BEN)];

    expect(fits(HOUSEHOLD, ["added"], effects, { mayAddPerson: true })).toBe(
      true,
    );

    expect(fits(HOUSEHOLD, ["added"], effects, { mayAddPerson: false })).toBe(
      false,
    );
  });
});

describe("#2586 the receipt of one change", () => {
  const kept = (field: string, details: Details = {}) =>
    effect("evidence_kept", { field, itemId: randomUUID(), ...details });

  const clearedField = (field: string, details: Details = {}) =>
    effect("field_cleared", {
      field,
      before: earlier("text", "Southside"),
      ...details,
    });

  it.each([
    ["restriction", "added", "no_mail", restricted, kept],
    ["optIn", "added", "opted_in", kept, restricted],
    ["clear", "cleared", "employer", clearedField, filled],
  ] as const)(
    "names exactly the %s that was asked for",
    (part, did, field, right, wrong) => {
      const identity = partIdentity[part](MATCHED, field);

      expect(fits(identity, [did], [right(field)])).toBe(true);
      expect(fits(identity, [did], [])).toBe(false);
      expect(fits(identity, [did], [right("other")])).toBe(false);
      expect(fits(identity, [did], [right(field), right(field)])).toBe(false);
      expect(fits(identity, [did], [wrong(field)])).toBe(false);
      expect(fits(identity, [did], [right(field, { personId: BEN })])).toBe(
        false,
      );
    },
  );

  it.each([
    ["restriction", "no_mail", restricted],
    ["optIn", "opted_in", kept],
  ] as const)(
    "names no change when the %s was there before",
    (part, field, change) => {
      const identity = partIdentity[part](MATCHED, field);

      expect(fits(identity, ["already_there"], [])).toBe(true);
      expect(fits(identity, ["already_there"], [change(field)])).toBe(false);
    },
  );
});

describe("#2586 the receipt of the fields of a person who was there", () => {
  it.each<readonly [string, Receipt["did"], readonly PersonEffect[]]>([
    ["a filled field", ["added"], [filled("employer")]],
    [
      "a replaced field",
      ["replaced"],
      [
        effect("field_replaced", {
          field: "employer",
          before: earlier("text", "Southside"),
        }),
      ],
    ],
    ["a phone beside the main one", ["added_not_main"], [contact()]],
    ["a phone as the main one", ["added"], [contact(), madeMain()]],
    ["an address beside the current one", ["added_not_current"], [moved()]],
    ["an address in place of another", ["added"], [moved(), endedAt()]],
    [
      "a shared address",
      ["shares_address"],
      [effect("mailbox_shared", { field: "email" })],
    ],
    ["tags", ["added"], [tagged()]],
    [
      "a list",
      ["added"],
      [effect("list_joined", { field: "list", itemId: ITEM, parentId: HOME })],
    ],
    [
      "nothing for what was kept or already there",
      ["kept", "already_there"],
      [],
    ],
  ])("may name %s", (_what, did, effects) => {
    expect(fits(MATCHED, did, effects)).toBe(true);
  });

  it.each<readonly [string, Receipt["did"], readonly PersonEffect[]]>([
    ["leaves out a result", ["added", "added"], [filled("employer")]],
    [
      "names more than was done",
      ["added"],
      [filled("employer"), filled("city")],
    ],
    [
      "names a change where everything was kept",
      ["kept"],
      [filled("employer")],
    ],
    ["names somebody else", ["added"], [filled("employer", { personId: BEN })]],
    [
      "replaces where a field was filled",
      ["added"],
      [
        effect("field_replaced", {
          field: "employer",
          before: earlier("text", "Southside"),
        }),
      ],
    ],
    [
      "makes a phone the main one that it did not add",
      ["added"],
      [contact(), madeMain("phone", ENDED)],
    ],
    [
      "ends an address for one that it did not add",
      ["added"],
      [moved(), endedAt("home", ENDED)],
    ],
    ["changes the tags twice", ["added", "added"], [tagged(), tagged()]],
    ["changes tags where nothing was added", ["kept"], [tagged()]],
    ["creates the person", ["added"], [created()]],
    ["adds one phone twice", ["added", "added"], [contact(), contact()]],
  ])("is refused when it %s", (_problem, did, effects) => {
    expect(fits(MATCHED, did, effects)).toBe(false);
  });

  it("is refused when a result and its change name different fields", () => {
    const effects = [filled("employer")];

    expect(fits(MATCHED, ["added"], effects, {}, ["employer"])).toBe(true);
    expect(fits(MATCHED, ["added"], effects, {}, ["city"])).toBe(false);
  });

  it.each<readonly [string, Receipt["did"], readonly string[]]>([
    ["tags of one column", ["added", "added"], ["tag", "tag"]],
    ["tags of two columns", ["added", "added"], ["interest", "tag"]],
    [
      "one tag beside one that was there",
      ["already_there", "added"],
      ["tag", "tag"],
    ],
  ])("names one change for %s", (_what, did, fieldKeys) => {
    expect(fits(MATCHED, did, [tagged()], {}, fieldKeys)).toBe(true);
  });

  it.each<readonly [string, readonly string[] | undefined]>([
    ["behind a tag", ["tag", "employer"]],
    ["before a tag", ["employer", "tag"]],
    ["in place of a tag", ["employer", "employer"]],
    ["in a receipt that names no field", undefined],
  ])("is refused when a change is missing %s", (_where, fieldKeys) => {
    expect(fits(MATCHED, ["added", "added"], [tagged()], {}, fieldKeys)).toBe(
      false,
    );
  });

  it("is refused when the only change is missing and a tag stands in for it", () => {
    expect(fits(MATCHED, ["added"], [tagged()], {}, ["tag"])).toBe(true);
    expect(fits(MATCHED, ["added"], [tagged()], {}, ["employer"])).toBe(false);
  });

  it("is refused when its change of the tags names a column that added none", () => {
    const interest = [tagged("interest")];
    const both = ["already_there", "added"] as const;

    expect(fits(MATCHED, ["added"], interest, {}, ["interest"])).toBe(true);
    expect(fits(MATCHED, ["added"], interest, {}, ["tag"])).toBe(false);
    expect(fits(MATCHED, both, interest, {}, ["interest", "tag"])).toBe(false);
  });

  const phone = (primary: boolean): PersonAddition => ({
    add: "contact",
    field: "phone",
    value: { field: "phone", value: "555-0101" },
    primary,
  });

  const address = (previousEndsOn?: string): PersonAddition => ({
    add: "address",
    field: "home",
    parts: [{ field: "home", value: "1 Main St" }],
    previousEndsOn,
  });

  const employer: PersonAddition = {
    add: "empty_field",
    field: "employer",
    value: { field: "employer", value: "Northside" },
  };

  it.each<
    readonly [
      string,
      PersonAddition,
      readonly PersonEffect[],
      readonly PersonEffect[],
    ]
  >([
    [
      "a phone that was to be the main one",
      phone(true),
      [contact(), madeMain()],
      [contact()],
    ],
    [
      "a phone that was not to be the main one",
      phone(false),
      [contact()],
      [contact(), madeMain()],
    ],
    [
      "an address that was to replace the current one",
      address("2027-01-01"),
      [moved(), endedAt()],
      [moved(), endedAt("home", ENDED)],
    ],
    [
      "an address that was to stand beside the current one",
      address(),
      [moved()],
      [moved(), endedAt()],
    ],
    ["an empty field", employer, [filled("employer")], [contact("employer")]],
  ])(
    "holds the owner to what was asked for %s",
    (_what, addition, right, wrong) => {
      const asked = { additions: [addition] };
      const keys = [addition.field];

      expect(fits(MATCHED, ["added"], right, asked, keys)).toBe(true);
      expect(fits(MATCHED, ["added"], wrong, asked, keys)).toBe(false);
    },
  );
});

describe("#2586 what each kind of change has to say", () => {
  const written = randomUUID();

  it.each<readonly [string, PersonEffect]>([
    [
      "a filled field without what was there",
      effect("field_filled", { field: "employer" }),
    ],
    [
      "a filled field that had a value",
      filled("employer", { before: earlier("text", "Southside") }),
    ],
    [
      "a filled field without its name",
      effect("field_filled", { before: { state: "absent" } }),
    ],
    ["a filled field with an item", filled("employer", { itemId: ITEM })],
    [
      "tags with another type",
      effect("tags_changed", {
        field: "tag",
        before: earlier("text", "Choir"),
      }),
    ],
    [
      "tags that were null",
      effect("tags_changed", {
        field: "tag",
        before: { state: "null", write: written },
      }),
    ],
  ])("refuses %s", (_what, wrong) => {
    expect(fits(MATCHED, ["added"], [wrong])).toBe(false);
  });

  it.each<Before>([
    { state: "absent" },
    { state: "null", write: written },
    { state: "empty", write: written },
  ])("takes a filled field that was $state before", (before) => {
    expect(fits(MATCHED, ["added"], [filled("employer", { before })])).toBe(
      true,
    );
  });

  it("knows no change without the row it belongs to", () => {
    expect(fits("person/1", ["added"], [created()])).toBe(false);
    expect(() => inRow("person/1", [created()])).toThrow("unexpected_failure");

    expect(inRow(ADDED, [created()])).toMatchObject([
      { kind: "person_created", part: "person" },
    ]);
  });
});
