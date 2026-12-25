import { randomUUID } from "node:crypto";

import type {
  PersonFound,
  PersonValue,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ImportSources } from "../../../../packages/api/src/admin/imports-migration/import-sources";
import {
  lookUpSource,
  recordSourceBinding,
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
  const bindings = bindingDoubles();
  const { owners } = bindings;

  const sources: ImportSources = {
    lookUp: async (namespaces, viewer, row) =>
      await lookUpSource({ namespaces, owners }, viewer, { ...row }),
    record: async (namespaces, run, { target, ...row }) =>
      await recordSourceBinding({ namespaces, owners }, run, {
        ...row,
        target: { ...target },
      }),
  };

  return { ...bindings, sources };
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

export function directory(s: Stage) {
  const others: KnownPerson[] = [];
  const mailboxes = new Set<string>();

  const everyone = (): readonly KnownPerson[] => [
    ...others,
    ...s.asked.flatMap(({ actingPerson, identity, values }) => {
      const id = s.people.get(`${actingPerson.tenantId}/${identity}`);

      return id === undefined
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

  s.answers.find = ({ values }): PersonFound => {
    const email = valueOf(values, "email");

    const found = new Map(
      email === undefined
        ? []
        : everyone()
            .filter((person) => person.email === email)
            .map((person) => [person.id, person]),
    );

    const [person] = found.values();

    if (person === undefined) {
      return { found: "nobody" };
    }

    const record = { id: person.id, revision: "r1" };

    if (mailboxes.has(person.email)) {
      return { found: "shared_mailbox", record };
    }

    return found.size > 1
      ? { found: "several_people", record }
      : {
          found: "one_person",
          firstName:
            person.first === valueOf(values, "first_name")
              ? "agrees"
              : "differs",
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
  };
}
