import { randomUUID } from "node:crypto";

import type {
  PersonFound,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ImportSources } from "../../../../packages/api/src/admin/imports-migration/import-sources";
import {
  findBoundPeople,
  lookUpSource,
  prepareSourceBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import { ownerDoubles as bindingDoubles } from "../issue-2554/owner-doubles";
import { PEOPLE_FIELDS } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";

export const SOURCE_FIELD = "constituent_id";

export const FIELDS = [
  ...PEOPLE_FIELDS,
  {
    key: SOURCE_FIELD,
    label: "Donor ID",
    cardinality: "single",
    kind: "source_id",
    required: false,
  },
] as const;

export const HEADER = "First name,Last Name,Email,Donor ID";

export const COLUMNS = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: SOURCE_FIELD },
];

export const fileOf = (...lines: readonly string[]) =>
  [HEADER, ...lines].join("\n");

export function boundSources() {
  const doubles = bindingDoubles();
  const broken: boolean[] = [];

  const owners: typeof doubles.owners = {
    ...doubles.owners,
    bindingCommand: {
      record: async (binding) => {
        if (broken.shift() === true) {
          throw new Error(`cannot bind ${binding.sourceId}`);
        }

        return await doubles.owners.bindingCommand.record(binding);
      },
    },
  };

  const sources: ImportSources = {
    lookUp: async (namespaces, viewer, row) =>
      await lookUpSource({ namespaces, owners }, viewer, { ...row }),
    boundPeople: async (namespaces, viewer, { personIds, ...source }) =>
      await findBoundPeople({ namespaces, owners }, viewer, {
        ...source,
        personIds: [...personIds],
      }),
    prepare: async (namespaces, run, row) =>
      await prepareSourceBinding({ namespaces, owners }, run, { ...row }),
  };

  return {
    ...doubles,
    owners,
    sources,
    breakNextBinding: () => {
      broken.push(true);
    },
  };
}

const valueOf = (values: readonly PersonValue[], wanted: string) =>
  values
    .find(({ field }) => field === wanted)
    ?.value.trim()
    .toLowerCase();

interface KnownPerson {
  readonly id: string;
  readonly first: string;
  readonly email: string;
}

export function directory(
  s: Pick<Stage, "addedWithout" | "answers" | "asked" | "isErased" | "people">,
) {
  const others: KnownPerson[] = [];
  const mailboxes = new Set<string>();
  const mergedInto = new Map<string, string>();
  const erased = new Set<string>();

  const survivorOf = (id: string): string => {
    const next = mergedInto.get(id);

    return next === undefined ? id : survivorOf(next);
  };

  const forget = () => {
    s.answers.revision = (id) =>
      erased.has(id) || mergedInto.has(id) ? null : "r1";
  };

  const everyone = (tenantId?: string): readonly KnownPerson[] => [
    ...others.flatMap((person) => {
      const id = survivorOf(person.id);

      return erased.has(id)
        ? []
        : [
            {
              id,
              first: others.find((other) => other.id === id)?.first ?? "",
              email: person.email,
            },
          ];
    }),
    ...s.asked.flatMap(({ actingPerson, identity, values }) => {
      if (tenantId !== undefined && actingPerson.tenantId !== tenantId) {
        return [];
      }

      const id = s.people.get(`${actingPerson.tenantId}/${identity}`);

      return id === undefined || s.isErased(id)
        ? []
        : [
            {
              id,
              first: valueOf(values, "first_name") ?? "",
              email: valueOf(values, "email") ?? "",
            },
          ];
    }),
  ];

  s.answers.sight = (id) => ({ sight: "seen", label: `Person ${id}`, now: [] });

  const withEmail = (values: readonly PersonValue[], tenantId?: string) => {
    const email = valueOf(values, "email");

    return [
      ...new Map(
        email === undefined
          ? []
          : everyone(tenantId)
              .filter((person) => person.email === email)
              .map((person) => [person.id, person]),
      ).values(),
    ];
  };

  s.answers.matchesNow = ({ actingPerson: { tenantId }, values }) =>
    withEmail(values, tenantId).flatMap(({ id, first }) =>
      first === valueOf(values, "first_name") ? [id] : [],
    );

  s.answers.holdersNow = ({ actingPerson: { tenantId }, values }) =>
    withEmail(values, tenantId).flatMap(({ id }) =>
      s.addedWithout.has(id) ? [] : [id],
    );

  s.answers.validate = ({ values, separateFrom = [] }) => ({
    outcome: "accepted",
    changes: [],
    ...(withEmail(values).some(({ id }) => separateFrom.includes(id)) && {
      leftOut: ["email"],
    }),
  });

  s.answers.find = ({ values }): PersonFound => {
    const found = withEmail(values);

    const records = found.map(({ id, first }) => ({
      id,
      revision: "r1",
      firstName:
        first === valueOf(values, "first_name")
          ? ("agrees" as const)
          : ("differs" as const),
    }));

    const [person] = found;
    const [record] = records;

    if (person === undefined || record === undefined) {
      return { found: "nobody" };
    }

    const agreeing = records.filter(({ firstName }) => firstName === "agrees");
    const [agrees] = agreeing;
    const holders = records.filter(({ id }) => !s.addedWithout.has(id));

    if (
      holders.length < records.length &&
      holders.length === 1 &&
      agreeing.length === 1 &&
      agrees !== undefined &&
      holders.includes(agrees)
    ) {
      return { found: "one_person", record: agrees };
    }

    if (mailboxes.has(person.email) || holders.length < records.length) {
      return { found: "shared_mailbox", records };
    }

    return records.length > 1
      ? { found: "several_people", records }
      : {
          found: "one_person",
          record,
        };
  };

  return {
    add: (first: string, email: string) => {
      const id = randomUUID();
      others.push({ id, first: first.toLowerCase(), email });

      return id;
    },
    share: (email: string) => {
      mailboxes.add(email);
    },
    merge: (id: string, survivorId: string) => {
      mergedInto.set(id, survivorId);
      forget();
    },
    erase: (id: string) => {
      erased.add(id);
      forget();
    },
  };
}
