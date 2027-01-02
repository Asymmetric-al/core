import type {
  FieldChange,
  MatchAnswer,
  PeopleField,
  PeopleFieldKind,
  PersonFound,
  PersonValue,
  RecordSight,
  ValidationAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { Stage } from "../issue-2557/harness";
import { recordIdOf } from "../issue-2561/people";

const field = (
  key: string,
  label: string,
  kind: PeopleFieldKind,
  partOf?: string,
): PeopleField => ({
  key,
  label,
  kind,
  partOf,
  cardinality: kind === "text" ? "single" : "multiple",
  required: false,
});

export const FIELDS: readonly PeopleField[] = [
  {
    ...field("first_name", "First name", "text"),
    required: true,
  },
  field("employer", "Employer", "text"),
  field("email", "Email", "email"),
  field("phone", "Phone", "phone"),
  field("phone_first", "Main phone", "makes_primary", "phone"),
  field("street", "Street", "address"),
  field("postcode", "Postal code", "postal_code"),
  field("current", "Current address", "makes_current", "address"),
  field("tag", "Tag", "tag"),
  field("interest", "Interest", "tag"),
  field("list", "List", "list"),
  field("household", "Household ID", "household_id"),
  field("second", "Person 2", "household_person"),
  field("no_mail", "No mail", "restriction"),
  field("no_contact", "No contact", "restriction"),
  field("opted_in", "Opt-in date", "opt_in_date"),
  field("donor", "Donor ID", "source_id"),
];

const single = (
  key: string,
  label: string,
  kind: PeopleFieldKind,
): PeopleField => ({ ...field(key, label, kind), cardinality: "single" });

export const SINGLE_FIELDS: readonly PeopleField[] = [
  single("job", "Job title", "text"),
  single("custom_note", "Note", "text"),
  {
    ...single("region", "Region", "option"),
    options: {
      allowsOpenValues: true,
      choices: [
        { id: "north", label: "North" },
        { id: "south", label: "South" },
        { id: "east", label: "East" },
      ],
    },
  },
  single("joined", "Joined on", "date"),
  single("newsletter", "Newsletter", "yes_no"),
];

const NOT_SHOWN: ReadonlySet<PeopleFieldKind | undefined> = new Set([
  "restriction",
  "makes_primary",
  "makes_current",
  "source_id",
]);

const nameOf = (values: readonly PersonValue[]) =>
  values.find(({ field: key }) => key === "first_name")?.value ?? "";

export const idOf = recordIdOf;

export function knownPeople(
  s: Pick<Stage, "answers" | "crm" | "offer">,
  more: readonly PeopleField[] = [],
) {
  const { crm, answers } = s;
  const known = new Set<string>();
  const hidden = new Set<string>();
  const restricted = new Set<string>();
  const fields = [...FIELDS, ...more];
  const fieldOf = new Map(fields.map((each) => [each.key, each]));
  s.offer(fields);

  answers.match = ({ values }): MatchAnswer => {
    const name = nameOf(values);
    const id = idOf(name);

    if (known.has(name)) {
      return {
        match: "matched",
        by: "owner_rule",
        record: { id, revision: `r${crm.personOf(id).version}` },
      };
    }

    const email = values.find(({ field: key }) => key === "email")?.value;
    const holder = email === undefined ? undefined : crm.emails.get(email);

    return holder === undefined
      ? { match: "none" }
      : {
          match: "uncertain",
          reason: "email_in_use",
          record: { id: holder, revision: "r1" },
        };
  };

  answers.validate = ({
    values,
    record,
    restores,
    replace = [],
    clear = [],
  }): ValidationAnswer => {
    if (record === undefined) {
      return { outcome: "accepted", changes: [] };
    }

    const person = crm.personOf(record.id);
    const isInAsym = restores === true || !crm.archived.has(record.id);

    const has = (key: string, value: string) =>
      person.fields.get(key)?.value === value ||
      person.details.some(
        (detail) => detail.field === key && detail.values.includes(value),
      );

    return {
      outcome: "accepted",
      existingRestrictions: [...person.restrictions],
      changes: [
        ...values.flatMap(({ field: key, value }): FieldChange[] => {
          const { kind, cardinality } = fieldOf.get(key) ?? {};
          const now = person.fields.get(key)?.value ?? "";

          if (key === "first_name" || NOT_SHOWN.has(kind) || has(key, value)) {
            return [];
          }

          if (cardinality !== "single" || now === "") {
            return [{ field: key, kept: false, result: value }];
          }

          return replace.includes(key)
            ? [{ field: key, kept: false, replaces: true, result: value }]
            : [{ field: key, kept: true }];
        }),
        ...clear.flatMap((key): FieldChange[] =>
          person.fields.get(key)?.value.trim()
            ? [{ field: key, kept: false, clears: true, result: "" }]
            : [],
        ),
      ].filter(({ kept }) => kept || isInAsym),
    };
  };

  answers.sight = (id): RecordSight =>
    hidden.has(id)
      ? { sight: "hidden" }
      : {
          sight: "seen",
          label: "A person",
          now: [
            ...[...crm.personOf(id).fields].map(([key, { value }]) => ({
              field: key,
              value,
            })),
            ...crm
              .personOf(id)
              .details.flatMap(({ field: key, values }) =>
                values.map((value) => ({ field: key, value })),
              ),
          ],
          doNotContact: restricted.has(id),
        };

  return {
    knows: (name: string) => known.has(name),
    know: (name: string, values: Readonly<Record<string, string>> = {}) => {
      known.add(name);
      const person = crm.personOf(idOf(name));

      for (const [key, value] of Object.entries(values)) {
        const { kind, cardinality } = fieldOf.get(key) ?? {};

        if (cardinality === "single") {
          person.fields.set(key, { value, changedIn: 1 });
        } else {
          person.details.push({
            field: kind === "address" ? "address" : key,
            values: [value],
            isPrimary: true,
          });
        }
      }

      return idOf(name);
    },
    hide: (name: string) => {
      hidden.add(idOf(name));
    },
    askNoContact: (name: string) => {
      restricted.add(idOf(name));
    },
  };
}

export function findKnownPeople(
  { answers, crm }: Pick<Stage, "answers" | "crm">,
  { knows }: Pick<ReturnType<typeof knownPeople>, "knows">,
  isUncertain: (name: string) => boolean = () => false,
) {
  const revisionOf = (id: string) => `r${crm.personOf(id).version}`;
  answers.revision = revisionOf;

  answers.find = ({ values }): PersonFound => {
    const name = nameOf(values);
    const id = idOf(name);

    return knows(name)
      ? {
          found: "one_person",
          record: {
            id,
            revision: revisionOf(id),
            firstName: isUncertain(name) ? "differs" : "agrees",
          },
        }
      : { found: "nobody" };
  };
}

const DATE_RULES = { rules: { dateFormat: "year_first" } } as const;

export const PHONE_RULES = { rules: { country: "US" } } as const;

export const csv = (
  rows: readonly Readonly<Record<string, string>>[],
  fields: readonly PeopleField[] = FIELDS,
) => {
  const keys = fields.filter(({ key }) => rows.some((row) => key in row));

  return {
    file: [
      keys.map(({ label }) => label).join(","),
      ...rows.map((row) => keys.map(({ key }) => row[key] ?? "").join(",")),
    ].join("\n"),
    columns: keys.map(({ key, kind }, index) => ({
      column: index + 1,
      field: key,
      ...(kind === "phone" && PHONE_RULES),
      ...((kind === "opt_in_date" || kind === "date") && DATE_RULES),
    })),
  };
};
