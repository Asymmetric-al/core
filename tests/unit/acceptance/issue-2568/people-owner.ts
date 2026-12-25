import type {
  AdditionAnswer,
  FillInAnswer,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  ImportWrite,
  OptInEvidence,
  PersonAddition,
  PersonFilledIn,
  PersonRestricted,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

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
}

export type Asked =
  | { readonly port: "fillInPerson"; readonly request: PersonFilledIn }
  | { readonly port: "restrictPerson"; readonly request: PersonRestricted }
  | { readonly port: "addToHousehold"; readonly request: HouseholdMember }
  | { readonly port: "keepOptInEvidence"; readonly request: OptInEvidence };

type Port = Asked["port"];

interface Hooks {
  before?: ((asked: Asked) => void) | undefined;
  after?: ((asked: Asked) => void) | undefined;
  answer?: ((asked: Asked) => AdditionAnswer | undefined) | undefined;
}

const versionOf = (revision: string) => Number(revision.replace("r", ""));

export function createPeopleOwner() {
  const people = new Map<string, Person>();
  const asked: Asked[] = [];
  const outbox: string[] = [];
  const answered = new Map<string, AdditionAnswer | FillInAnswer>();
  const emails = new Map<string, string>();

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
  ): "added" | "email_taken" | "kept" => {
    const person = personOf(id);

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

        person.details.push({
          field: addition.field,
          values: [value],
          isPrimary: addition.primary,
        });

        return "added";
      }

      case "address": {
        const { previousEndsOn: endsOn, parts, field } = addition;

        if (endsOn !== undefined) {
          for (const [index, detail] of person.details.entries()) {
            if (detail.field === field && detail.endsOn === undefined) {
              person.details[index] = { ...detail, endsOn };
            }
          }
        }

        person.details.push({ field, values: parts.map(({ value }) => value) });

        return "added";
      }

      default: {
        person.details.push({
          field: addition.field,
          values: [addition.value.value],
        });

        return "added";
      }
    }
  };

  const once = async <Answer extends AdditionAnswer | FillInAnswer>(
    call: Asked,
    write: () => Answer,
  ): Promise<Answer | AdditionAnswer> => {
    asked.push(call);
    await Promise.resolve();

    const { actingPerson, identity } = call.request;
    const key = `${actingPerson.tenantId}/${identity}`;
    const known = answered.get(key);

    if (known !== undefined) {
      hooks.after?.(call);

      return known as Answer;
    }

    hooks.before?.(call);

    const given = hooks.answer?.(call);

    if (given !== undefined) {
      return given;
    }

    const answer = write();
    answered.set(key, answer);
    announce(call.port, call.request);
    hooks.after?.(call);

    return answer;
  };

  const ports: Pick<ImportOwners, Port> = {
    fillInPerson: async (request) => {
      const answer = await once({ port: "fillInPerson", request }, () => {
        const { record, additions } = request;

        const fields = additions.map((addition) => ({
          field: addition.field,
          did: addOne(record.id, record.revision, addition),
        }));

        personOf(record.id).version += 1;

        return { outcome: "answered" as const, fields };
      });

      if (answer.outcome === "added") {
        throw new TypeError("This port answers for each field");
      }

      return answer;
    },
    restrictPerson: async (request) =>
      await once({ port: "restrictPerson", request }, () => {
        personOf(request.personId).restrictions.add(request.restriction);

        return { outcome: "added" as const };
      }),
    addToHousehold: async (request) =>
      await once({ port: "addToHousehold", request }, () => {
        personOf(request.personId).households.add(
          JSON.stringify(request.household),
        );

        return { outcome: "added" as const };
      }),
    keepOptInEvidence: async (request) =>
      await once({ port: "keepOptInEvidence", request }, () => {
        personOf(request.personId).evidence.push(request.given);

        return { outcome: "added" as const };
      }),
  };

  return {
    ports,
    asked,
    outbox,
    people,
    emails,
    hooks,
    personOf,
    add: (id: string, person: ImportedPerson) => {
      const { fields } = personOf(id);
      announce("addPerson", person);

      for (const { field, value } of person.values) {
        fields.set(field, { value, changedIn: 1 });
      }
    },
    edit: (id: string, field: string, value: string) => {
      const person = personOf(id);
      person.version += 1;
      person.fields.set(field, { value, changedIn: person.version });
    },
  };
}
