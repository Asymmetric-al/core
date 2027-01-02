import { randomUUID } from "node:crypto";

import type {
  AdditionAnswer,
  Before,
  BoundWrite,
  ClearAnswer,
  FieldToClear,
  FillInAnswer,
  FoundWrite,
  HouseholdAnswer,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  ImportWrite,
  OptInEvidence,
  PeopleFieldKind,
  PersonAddition,
  PersonEffect,
  PersonFilledIn,
  PersonRestricted,
  PersonToRestore,
  PersonValue,
  PersonWithReplacements,
  ReplaceResult,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { FIELD_RESULTS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type {
  BindingTarget,
  OwnerPorts,
  SourceNamespace,
  UntargetedBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import { keepAll, keepMap } from "../issue-2586/pending-writes";

export interface Detail {
  readonly field: string;
  readonly values: readonly string[];
  readonly isPrimary?: boolean;
  readonly endsOn?: string;
}

interface Person {
  version: number;
  readonly fields: Map<
    string,
    { readonly value: string; readonly changedIn: number }
  >;
  readonly details: Detail[];
  readonly restrictions: Set<string>;
  readonly households: Set<string>;
  readonly evidence: PersonValue[];
  readonly staffChangedIn: Map<string, number>;
  readonly marks: Map<string, string>;
}

interface Writing {
  readonly id: string;
  readonly revision: string;
  readonly write: string;
  readonly effects: PersonEffect[];
}

export type Asked =
  | {
      readonly port: "replacePersonFields";
      readonly request: PersonWithReplacements;
    }
  | { readonly port: "fillInPerson"; readonly request: PersonFilledIn }
  | { readonly port: "clearPersonField"; readonly request: FieldToClear }
  | { readonly port: "restrictPerson"; readonly request: PersonRestricted }
  | { readonly port: "restorePerson"; readonly request: PersonToRestore }
  | { readonly port: "addToHousehold"; readonly request: HouseholdMember }
  | { readonly port: "keepOptInEvidence"; readonly request: OptInEvidence };

type Port = Asked["port"];

type Refused = Exclude<AdditionAnswer, { outcome: "added" | "already_there" }>;

interface Hooks {
  before?: ((asked: Asked) => void) | undefined;
  after?: ((asked: Asked) => void) | undefined;
  answer?: ((asked: Asked) => Refused | undefined) | undefined;
  isProtected?: ((id: string, viewer: string) => boolean) | undefined;
  mayWrite?: ((write: ImportWrite) => Promise<boolean>) | undefined;
}

type Did = Extract<
  FillInAnswer,
  { outcome: "answered" }
>["fields"][number]["did"];

const setMain = ({ details }: Person, field: string) => {
  for (const [index, detail] of details.entries()) {
    if (detail.field === field && detail.isPrimary === true) {
      details[index] = { ...detail, isPrimary: false };
    }
  }
};

const versionOf = (revision: string) => Number(revision.replace("r", ""));

const markOf = (marks: Map<string, string>, key: string) => {
  const known = marks.get(key) ?? randomUUID();
  marks.set(key, known);

  return known;
};

const itemOf = (
  marks: Map<string, string>,
  { field, values }: Pick<Detail, "field" | "values">,
) => markOf(marks, `item/${JSON.stringify([field, values])}`);

const CHANGED = {
  outcome: "refused",
  code: "changed_since_check",
} as const;

const FOR_ARCHIVED: ReadonlySet<Port> = new Set([
  "restorePerson",
  "restrictPerson",
]);

type BindingPorts = Pick<
  OwnerPorts,
  "bindingCommand" | "bindingLookup" | "survivors" | "tombstones"
>;

const nameOf = (space: SourceNamespace) =>
  JSON.stringify([
    space.tenantId,
    space.environment,
    space.sourceSystem,
    space.installation,
    space.mode,
  ]);

const survivorOf = async (
  { survivors }: Pick<BindingPorts, "survivors">,
  tenantId: string,
  target: BindingTarget,
): Promise<string> => {
  const { id } = await survivors.survivorOf(tenantId, target);

  return id;
};

async function bindsTo(
  owners: BindingPorts,
  binding: UntargetedBinding,
  id: string,
  chosen: boolean,
): Promise<"existing" | "recorded" | "refused"> {
  if (await owners.tombstones.isErased(binding)) {
    return "refused";
  }

  const { tenantId } = binding.namespace;
  const person: BindingTarget = { kind: "person", id };

  const own = await owners.bindingLookup.bySource(binding);

  const holders = await Promise.all(
    own.map(async ({ target }) => await survivorOf(owners, tenantId, target)),
  );

  if (holders.length > 0) {
    return holders.includes(id) ? "existing" : "refused";
  }

  const others = await owners.bindingLookup.byTarget(tenantId, [
    person,
    ...(await owners.survivors.mergedInto(tenantId, person)),
  ]);

  const isSecond = others.some(
    ({ namespace, recordFamily }) =>
      nameOf(namespace) === nameOf(binding.namespace) &&
      recordFamily === binding.recordFamily,
  );

  if (isSecond && !chosen) {
    return "refused";
  }

  const { outcome } = await owners.bindingCommand.record({
    ...binding,
    target: person,
  });

  return outcome === "recorded" ? outcome : "refused";
}

export function createPeopleOwner(
  bound: BindingPorts | undefined,
  mayClear: (request: FieldToClear) => boolean,
  kindOf: (field: string) => PeopleFieldKind | undefined,
  places: ReadonlyMap<string, string> = new Map(),
) {
  const known = new Map(places);
  const people = new Map<string, Person>();
  const asked: Asked[] = [];
  const outbox: string[] = [];
  const emails = new Map<string, string>();
  const gone = new Set<string>();
  const archived = new Map<string, "import_reversal" | "person">();

  const filledIn = new Map<string, FillInAnswer>();
  const replaced = new Map<string, FillInAnswer<ReplaceResult>>();
  const added = new Map<string, AdditionAnswer>();
  const grouped = new Map<string, HouseholdAnswer>();
  const restored = new Map<string, AdditionAnswer>();
  const cleared = new Map<string, ClearAnswer>();
  const clearedUnder = new Map<string, number>();

  const holders = new Map<string, { personId: string; requested: number }>();
  const hooks: Hooks = {};

  const personOf = (id: string): Person => {
    const earlier = people.get(id);

    if (earlier !== undefined) {
      return earlier;
    }

    const person: Person = {
      version: 1,
      fields: new Map(),
      details: [],
      restrictions: new Set(),
      households: new Set(),
      evidence: [],
      staffChangedIn: new Map(),
      marks: new Map(),
    };

    people.set(id, person);

    return person;
  };

  const restorable = (id: string) =>
    archived.get(id) === "import_reversal" && !gone.has(id)
      ? `r${personOf(id).version}`
      : null;

  const announce = (port: Port | "addPerson", { origin }: ImportWrite) => {
    if ((origin as { readonly kind: string }).kind !== "import") {
      outbox.push(port);
    }
  };

  const valueOf = ({ fields, marks }: Person, field: string): Before => {
    const now = fields.get(field);

    if (now === undefined) {
      return { state: "absent" };
    }

    const write = markOf(marks, `field/${field}`);

    if (now.value !== "") {
      return {
        state: "value",
        type: kindOf(field) ?? "text",
        value: now.value,
        write,
      };
    }

    return { state: field.startsWith("custom") ? "empty" : "null", write };
  };

  const tagsOf = ({ details, marks }: Person): Before => {
    const tags = details
      .filter(({ field }) => kindOf(field) === "tag")
      .flatMap(({ values }) => values.map((tag) => markOf(known, `tag/${tag}`)))
      .toSorted();

    if (tags.length > 0) {
      return {
        state: "value",
        type: "tag_set",
        value: JSON.stringify(tags),
        write: markOf(marks, "tags"),
      };
    }

    const write = marks.get("tags");

    return write === undefined
      ? { state: "absent" }
      : { state: "empty", write };
  };

  const setField = (
    { id, write, effects }: Writing,
    kind: "field_cleared" | "field_filled" | "field_replaced",
    field: string,
    value: string,
  ) => {
    const person = personOf(id);
    const before = valueOf(person, field);
    effects.push({ kind, personId: id, write, field, before });
    person.fields.set(field, { value, changedIn: person.version + 1 });
    person.marks.set(`field/${field}`, write);
  };

  const share = (
    { id, write, effects }: Writing,
    field: string,
    address: string,
  ): Did => {
    const { marks } = personOf(id);

    if (marks.has(`shares/${address}`)) {
      return "already_there";
    }

    marks.set(`shares/${address}`, write);
    effects.push({ kind: "mailbox_shared", personId: id, write, field });

    return "shares_address";
  };

  const joinHousehold = ({
    personId,
    household,
    actingPerson: { tenantId },
  }: HouseholdMember) => {
    const write = randomUUID();
    const { secondPerson } = household;

    const place = `home/${tenantId}/${
      "sourceId" in household ? household.sourceId : personId
    }`;

    const isNew = !known.has(place);
    const home = markOf(known, place);
    const second = secondPerson === undefined ? [] : [randomUUID()];

    for (const id of second) {
      personOf(id);
    }

    return [
      ...second.map((id): PersonEffect => ({
        kind: "person_created",
        personId: id,
        write,
      })),
      ...(isNew
        ? [
            {
              kind: "household_created",
              personId,
              write,
              itemId: home,
            } as const,
          ]
        : []),
      ...[personId, ...second].map((id): PersonEffect => ({
        kind: "household_linked",
        personId: id,
        write,
        itemId: randomUUID(),
        parentId: home,
      })),
    ];
  };

  const addOne = (writing: Writing, addition: PersonAddition): Did => {
    const { id, revision, write, effects } = writing;
    const person = personOf(id);
    const { marks } = person;

    const staffChanged = (what: string) =>
      (person.staffChangedIn.get(what) ?? 0) > versionOf(revision);

    const has = (field: string, values: readonly string[]) =>
      person.details.some(
        (detail) =>
          detail.field === field &&
          detail.values.join("\n") === values.join("\n"),
      );

    switch (addition.add) {
      case "empty_field": {
        const now = person.fields.get(addition.field);

        if (
          now !== undefined &&
          (now.value !== "" || now.changedIn > versionOf(revision))
        ) {
          return "kept";
        }

        setField(writing, "field_filled", addition.field, addition.value.value);

        return "added";
      }

      case "contact": {
        const { value } = addition.value;
        const holder = emails.get(value);

        if (holder !== undefined && holder !== id) {
          return "email_taken";
        }

        if (has(addition.field, [value])) {
          return "already_there";
        }

        const { field } = addition;
        const isPrimary = addition.primary && !staffChanged(`main/${field}`);
        const itemId = itemOf(marks, { field, values: [value] });

        effects.push({
          kind: "contact_added",
          personId: id,
          write,
          field,
          itemId,
        });

        if (isPrimary) {
          const main = person.details.find(
            (detail) => detail.field === field && detail.isPrimary === true,
          );

          effects.push({
            kind: "contact_made_main",
            personId: id,
            write,
            field,
            itemId,
            before:
              main === undefined
                ? { state: "absent" }
                : {
                    state: "value",
                    type: "detail",
                    value: itemOf(marks, main),
                    write: markOf(marks, `main/${field}`),
                  },
          });

          setMain(person, field);
          marks.set(`main/${field}`, write);
        }

        person.details.push({ field, values: [value], isPrimary });

        return addition.primary && !isPrimary ? "added_not_main" : "added";
      }

      case "address": {
        const { previousEndsOn: endsOn, parts, field } = addition;
        const values = parts.map(({ value }) => value);

        if (has(field, values)) {
          return "already_there";
        }

        const staysCurrent = staffChanged(`current/${field}`);
        const address = itemOf(marks, { field, values });

        effects.push({
          kind: "address_added",
          personId: id,
          write,
          field,
          itemId: address,
        });

        if (endsOn !== undefined && !staysCurrent) {
          for (const [index, detail] of person.details.entries()) {
            if (detail.field === field && detail.endsOn === undefined) {
              const itemId = itemOf(marks, detail);

              effects.push({
                kind: "address_ended",
                personId: id,
                write,
                field,
                itemId,
                parentId: address,
                before: {
                  state: "null",
                  write: markOf(marks, `end/${itemId}`),
                },
              });

              person.details[index] = { ...detail, endsOn };
              marks.set(`end/${itemId}`, write);
            }
          }
        }

        person.details.push({ field, values });

        return endsOn !== undefined && staysCurrent
          ? "added_not_current"
          : "added";
      }

      case "list":
      case "tag": {
        const { field } = addition;
        const { value } = addition.value;

        if (has(field, [value])) {
          return "already_there";
        }

        if (addition.add === "list") {
          effects.push({
            kind: "list_joined",
            personId: id,
            write,
            field,
            itemId: itemOf(marks, { field, values: [value] }),
            parentId: markOf(known, `list/${value}`),
          });
        } else if (effects.every(({ kind }) => kind !== "tags_changed")) {
          effects.push({
            kind: "tags_changed",
            personId: id,
            write,
            field,
            before: tagsOf(person),
          });

          marks.set("tags", write);
        }

        person.details.push({ field, values: [value] });

        return "added";
      }

      default: {
        throw new Error("unexpected_failure");
      }
    }
  };

  const addAll = (
    writing: Writing,
    { additions, sharedAddress }: PersonFilledIn,
  ) =>
    additions.map((addition) => ({
      field: addition.field,
      did:
        sharedAddress?.keeps === false &&
        addition.add === "contact" &&
        addition.field === "email"
          ? share(writing, addition.field, addition.value.value)
          : addOne(writing, addition),
    }));

  const writingTo = ({
    record: { id, revision },
  }: PersonFilledIn): Writing => ({
    id,
    revision,
    write: randomUUID(),
    effects: [],
  });

  let binds: Promise<unknown> = Promise.resolve();

  const bind = async (
    { binding, chosen }: Pick<BoundWrite, "binding" | "chosen">,
    id: string,
  ) => {
    if (binding === undefined) {
      return "absent" as const;
    }

    if (bound === undefined) {
      throw new Error("No owner of bindings");
    }

    const answer = binds.then(
      async () => await bindsTo(bound, binding, id, chosen),
    );

    binds = answer.catch(() => undefined);

    return await answer;
  };

  const once = async <Answer>(
    answered: Map<string, Answer>,
    call: Asked,
    write: (bindingSaved: boolean) => Answer,
  ): Promise<Answer | Refused> => {
    asked.push(call);

    const { request } = call;
    const { actingPerson, identity } = request;
    const id = "record" in request ? request.record.id : request.personId;

    const survivor =
      bound === undefined
        ? await Promise.resolve(id)
        : await survivorOf(bound, actingPerson.tenantId, {
            kind: "person",
            id,
          });

    const key = `${actingPerson.tenantId}/${identity}`;
    const earlier = answered.get(key);

    if (earlier !== undefined) {
      hooks.after?.(call);

      return earlier;
    }

    hooks.before?.(call);

    if (
      (await hooks.mayWrite?.(request)) === false ||
      (call.port === "clearPersonField" && !mayClear(call.request))
    ) {
      return { outcome: "authority_lost" };
    }

    const isProtected = hooks.isProtected?.(id, actingPerson.personId) ?? false;

    if (
      gone.has(id) ||
      survivor !== id ||
      isProtected ||
      (archived.has(id) && !FOR_ARCHIVED.has(call.port))
    ) {
      return CHANGED;
    }

    if (
      call.port === "restorePerson" &&
      archived.has(id) &&
      restorable(id) !== call.request.revision
    ) {
      return CHANGED;
    }

    const given = hooks.answer?.(call);

    if (given !== undefined) {
      return given;
    }

    const binding = "binding" in request ? await bind(request, id) : "absent";

    if (binding === "refused") {
      return CHANGED;
    }

    const answer = write(binding === "recorded");
    answered.set(key, answer);
    holders.set(key, {
      personId: id,
      requested:
        "additions" in request
          ? request.additions.length +
            ("replacements" in request ? request.replacements.length : 0)
          : 1,
    });
    announce(call.port, call.request);
    hooks.after?.(call);

    return answer;
  };

  const ports: Pick<ImportOwners, Port> = {
    replacePersonFields: async (request) =>
      await once<FillInAnswer<ReplaceResult>>(
        replaced,
        { port: "replacePersonFields", request },
        (bindingSaved) => {
          const { record, replacements } = request;
          const person = personOf(record.id);
          const writing = writingTo(request);

          const fields = replacements.map(({ field, value }) => {
            const now = person.fields.get(field);

            if (
              !now?.value.trim() ||
              now.value === value ||
              now.changedIn > versionOf(record.revision) ||
              value.trim() === ""
            ) {
              return { field, did: "kept" as const };
            }

            setField(writing, "field_replaced", field, value);

            return { field, did: "replaced" as const };
          });

          const extra = addAll(writing, request);

          person.version += 1;

          return {
            outcome: "answered",
            bindingSaved,
            fields: [...fields, ...extra],
            effects: writing.effects,
          };
        },
      ),
    fillInPerson: async (request) => {
      const answer = await once<FillInAnswer>(
        filledIn,
        { port: "fillInPerson", request },
        (bindingSaved) => {
          const writing = writingTo(request);
          const fields = addAll(writing, request);

          personOf(request.record.id).version += 1;

          return {
            outcome: "answered" as const,
            bindingSaved,
            fields,
            effects: writing.effects,
          };
        },
      );

      return answer;
    },
    clearPersonField: async (request) =>
      await once<ClearAnswer>(
        cleared,
        { port: "clearPersonField", request },
        () => {
          const { personId, field, revision, confirmation } = request;
          const person = personOf(personId);
          const now = person.fields.get(field);
          const key = `${confirmation.operationId}/${field}`;
          const already = clearedUnder.get(key) ?? 0;

          if (
            !now?.value.trim() ||
            now.changedIn > versionOf(revision) ||
            already >= confirmation.values
          ) {
            return { outcome: "kept" };
          }

          const effects: PersonEffect[] = [];

          clearedUnder.set(key, already + 1);
          setField(
            { id: personId, revision, write: randomUUID(), effects },
            "field_cleared",
            field,
            "",
          );
          person.version += 1;

          return { outcome: "cleared", effects };
        },
      ),
    restrictPerson: async (request) =>
      await once<AdditionAnswer>(
        added,
        { port: "restrictPerson", request },
        () => {
          const { personId, restriction } = request;
          const { restrictions } = personOf(personId);

          if (restrictions.has(restriction)) {
            return { outcome: "already_there" };
          }

          restrictions.add(restriction);

          return {
            outcome: "added" as const,
            effects: [
              {
                kind: "restriction_added" as const,
                personId,
                write: randomUUID(),
                field: restriction,
                itemId: randomUUID(),
              },
            ],
          };
        },
      ),
    restorePerson: async (request) =>
      await once<AdditionAnswer>(
        restored,
        { port: "restorePerson", request },
        () => {
          const { personId } = request;

          if (!archived.delete(personId)) {
            return { outcome: "already_there" };
          }

          personOf(personId).version += 1;

          return {
            outcome: "added" as const,
            effects: [
              {
                kind: "person_unarchived" as const,
                personId,
                write: randomUUID(),
              },
            ],
          };
        },
      ),
    addToHousehold: async (request) =>
      await once<HouseholdAnswer>(
        grouped,
        { port: "addToHousehold", request },
        () => {
          const { households, staffChangedIn } = personOf(request.personId);
          const { revision, household } = request;

          if (
            revision !== undefined &&
            (staffChangedIn.get("household") ?? 0) > versionOf(revision)
          ) {
            return { outcome: "kept" };
          }

          const named = JSON.stringify(household);

          if (households.has(named)) {
            return { outcome: "already_there" };
          }

          households.add(named);

          return { outcome: "added" as const, effects: joinHousehold(request) };
        },
      ),
    keepOptInEvidence: async (request) =>
      await once<AdditionAnswer>(
        added,
        { port: "keepOptInEvidence", request },
        () => {
          const { personId, given } = request;
          const { evidence } = personOf(personId);

          if (
            evidence.some(
              ({ field, value }) =>
                field === given.field && value === given.value,
            )
          ) {
            return { outcome: "already_there" };
          }

          evidence.push(given);

          return {
            outcome: "added" as const,
            effects: [
              {
                kind: "evidence_kept" as const,
                personId,
                write: randomUUID(),
                field: given.field,
                itemId: randomUUID(),
              },
            ],
          };
        },
      ),
  };

  return {
    ports,
    asked,
    outbox,
    people,
    emails,
    gone,
    archived,
    restorable,
    hooks,
    kindOf,
    known,
    personOf,
    snapshot: keepAll(
      keepMap(known),
      keepMap(people),
      keepMap(filledIn),
      keepMap(replaced),
      keepMap(added),
      keepMap(grouped),
      keepMap(restored),
      keepMap(archived),
      keepMap(cleared),
      keepMap(clearedUnder),
      keepMap(holders),
    ),
    wrote: (key: string): FoundWrite => {
      const recorded = holders.get(key);
      const filled = replaced.get(key) ?? filledIn.get(key);

      const answer =
        added.get(key) ??
        grouped.get(key) ??
        cleared.get(key) ??
        restored.get(key);

      if (recorded === undefined) {
        return { outcome: "not_written" };
      }

      if (filled?.outcome === "answered") {
        return {
          outcome: "written",
          ...recorded,
          bindingSaved: filled.bindingSaved,
          fieldKeys: filled.fields.map(({ field }) => field),
          did: filled.fields.map(({ did }) => did),
          effects: filled.effects,
        };
      }

      const did = FIELD_RESULTS.find((result) => result === answer?.outcome);

      return did === undefined
        ? { outcome: "unknown" }
        : {
            outcome: "written",
            ...recorded,
            did: [did],
            effects:
              answer !== undefined && "effects" in answer ? answer.effects : [],
          };
    },
    add: (id: string, person: ImportedPerson): readonly PersonEffect[] => {
      const { fields, restrictions, marks } = personOf(id);
      const write = randomUUID();
      announce("addPerson", person);

      for (const restriction of person.restrictions) {
        restrictions.add(restriction);
      }

      const effects: PersonEffect[] = [
        { kind: "person_created", personId: id, write },
        ...[...new Set(person.restrictions)].map((field): PersonEffect => ({
          kind: "restriction_added",
          personId: id,
          write,
          field,
          itemId: randomUUID(),
        })),
      ];

      for (const value of person.values) {
        const { field } = value;

        if (field === "email" && person.sharedAddress?.keeps === false) {
          continue;
        }

        if (kindOf(field) === "list") {
          addOne(
            { id, revision: "r1", write, effects },
            { add: "list", field, value },
          );
        } else {
          fields.set(field, { value: value.value, changedIn: 1 });
          marks.set(`field/${field}`, write);
        }
      }

      return effects;
    },
    archive: (id: string, by: "import_reversal" | "person") => {
      personOf(id).version += 1;
      archived.set(id, by);
    },
    edit: (id: string, field: string, value: string) => {
      const person = personOf(id);
      person.version += 1;
      person.fields.set(field, { value, changedIn: person.version });
      person.marks.set(`field/${field}`, randomUUID());
    },
    staffSets: (
      id: string,
      what: "current" | "household" | "main",
      field: string,
      value: string,
    ) => {
      const person = personOf(id);
      person.version += 1;

      if (what === "household") {
        person.staffChangedIn.set(what, person.version);
        person.households.clear();
        person.households.add(value);

        return;
      }

      person.staffChangedIn.set(`${what}/${field}`, person.version);
      setMain(person, field);
      person.marks.set(`main/${field}`, randomUUID());
      person.details.push({
        field,
        values: [value],
        isPrimary: what === "main",
      });
    },
  };
}
