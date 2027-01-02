import type {
  AdditionAnswer,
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
  PersonAddition,
  PersonFilledIn,
  PersonRestricted,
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
}

export type Asked =
  | {
      readonly port: "replacePersonFields";
      readonly request: PersonWithReplacements;
    }
  | { readonly port: "fillInPerson"; readonly request: PersonFilledIn }
  | { readonly port: "clearPersonField"; readonly request: FieldToClear }
  | { readonly port: "restrictPerson"; readonly request: PersonRestricted }
  | { readonly port: "addToHousehold"; readonly request: HouseholdMember }
  | { readonly port: "keepOptInEvidence"; readonly request: OptInEvidence };

type Port = Asked["port"];

type Refused = Exclude<AdditionAnswer, { outcome: "added" }>;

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

const CHANGED = {
  outcome: "refused",
  code: "changed_since_check",
} as const;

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
) {
  const people = new Map<string, Person>();
  const asked: Asked[] = [];
  const outbox: string[] = [];
  const emails = new Map<string, string>();
  const gone = new Set<string>();

  const filledIn = new Map<string, FillInAnswer>();
  const replaced = new Map<string, FillInAnswer<ReplaceResult>>();
  const added = new Map<string, AdditionAnswer>();
  const grouped = new Map<string, HouseholdAnswer>();
  const cleared = new Map<string, ClearAnswer>();
  const clearedUnder = new Map<string, number>();

  const holders = new Map<string, { personId: string; requested: number }>();
  const hooks: Hooks = {};

  const personOf = (id: string): Person => {
    const known = people.get(id);

    if (known !== undefined) {
      return known;
    }

    const person: Person = {
      version: 1,
      fields: new Map(),
      details: [],
      restrictions: new Set(),
      households: new Set(),
      evidence: [],
      staffChangedIn: new Map(),
    };

    people.set(id, person);

    return person;
  };

  const announce = (port: Port | "addPerson", { origin }: ImportWrite) => {
    if ((origin as { readonly kind: string }).kind !== "import") {
      outbox.push(port);
    }
  };

  const addOne = (
    id: string,
    revision: string,
    addition: PersonAddition,
  ): Did => {
    const person = personOf(id);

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

        person.fields.set(addition.field, {
          value: addition.value.value,
          changedIn: person.version + 1,
        });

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

        const isPrimary =
          addition.primary && !staffChanged(`main/${addition.field}`);

        if (isPrimary) {
          setMain(person, addition.field);
        }

        person.details.push({
          field: addition.field,
          values: [value],
          isPrimary,
        });

        return addition.primary && !isPrimary ? "added_not_main" : "added";
      }

      case "address": {
        const { previousEndsOn: endsOn, parts, field } = addition;
        const values = parts.map(({ value }) => value);

        if (has(field, values)) {
          return "already_there";
        }

        const staysCurrent = staffChanged(`current/${field}`);

        if (endsOn !== undefined && !staysCurrent) {
          for (const [index, detail] of person.details.entries()) {
            if (detail.field === field && detail.endsOn === undefined) {
              person.details[index] = { ...detail, endsOn };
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
        if (has(addition.field, [addition.value.value])) {
          return "already_there";
        }

        person.details.push({
          field: addition.field,
          values: [addition.value.value],
        });

        return "added";
      }

      default: {
        throw new Error("unexpected_failure");
      }
    }
  };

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
    const known = answered.get(key);

    if (known !== undefined) {
      hooks.after?.(call);

      return known;
    }

    hooks.before?.(call);

    if (
      (await hooks.mayWrite?.(request)) === false ||
      (call.port === "clearPersonField" && !mayClear(call.request))
    ) {
      return { outcome: "authority_lost" };
    }

    const isProtected = hooks.isProtected?.(id, actingPerson.personId) ?? false;

    if (gone.has(id) || survivor !== id || isProtected) {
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
          const { record, additions, replacements } = request;
          const person = personOf(record.id);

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

            person.fields.set(field, { value, changedIn: person.version + 1 });

            return { field, did: "replaced" as const };
          });

          const extra = additions.map((addition) => ({
            field: addition.field,
            did:
              request.sharedAddress?.keeps === false &&
              addition.field === "email"
                ? ("shares_address" as const)
                : addOne(record.id, record.revision, addition),
          }));

          person.version += 1;

          return {
            outcome: "answered",
            bindingSaved,
            fields: [...fields, ...extra],
          };
        },
      ),
    fillInPerson: async (request) => {
      const answer = await once<FillInAnswer>(
        filledIn,
        { port: "fillInPerson", request },
        (bindingSaved) => {
          const { record, additions } = request;

          const fields = additions.map((addition) => ({
            field: addition.field,
            did:
              request.sharedAddress?.keeps === false &&
              addition.field === "email"
                ? ("shares_address" as const)
                : addOne(record.id, record.revision, addition),
          }));

          personOf(record.id).version += 1;

          return { outcome: "answered" as const, bindingSaved, fields };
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

          clearedUnder.set(key, already + 1);
          person.version += 1;
          person.fields.set(field, { value: "", changedIn: person.version });

          return { outcome: "cleared" };
        },
      ),
    restrictPerson: async (request) =>
      await once<AdditionAnswer>(
        added,
        { port: "restrictPerson", request },
        () => {
          personOf(request.personId).restrictions.add(request.restriction);

          return { outcome: "added" as const };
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

          return { outcome: "added" as const };
        },
      ),
    keepOptInEvidence: async (request) =>
      await once<AdditionAnswer>(
        added,
        { port: "keepOptInEvidence", request },
        () => {
          personOf(request.personId).evidence.push(request.given);

          return { outcome: "added" as const };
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
    hooks,
    personOf,
    wrote: (key: string): FoundWrite => {
      const recorded = holders.get(key);
      const filled = replaced.get(key) ?? filledIn.get(key);
      const answer = added.get(key) ?? grouped.get(key) ?? cleared.get(key);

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
        };
      }

      const did = FIELD_RESULTS.find((result) => result === answer?.outcome);

      return did === undefined
        ? { outcome: "unknown" }
        : { outcome: "written", ...recorded, did: [did] };
    },
    add: (id: string, person: ImportedPerson) => {
      const { fields, restrictions } = personOf(id);
      announce("addPerson", person);

      for (const restriction of person.restrictions) {
        restrictions.add(restriction);
      }

      for (const { field, value } of person.values) {
        if (field === "email" && person.sharedAddress?.keeps === false) {
          continue;
        }

        fields.set(field, { value, changedIn: 1 });
      }
    },
    edit: (id: string, field: string, value: string) => {
      const person = personOf(id);
      person.version += 1;
      person.fields.set(field, { value, changedIn: person.version });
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
      person.details.push({
        field,
        values: [value],
        isPrimary: what === "main",
      });
    },
  };
}
