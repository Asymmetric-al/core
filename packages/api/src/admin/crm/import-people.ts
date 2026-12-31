import { createHash } from "node:crypto";

import { rpcArgs } from "@asym/database/types";
import type { Json, RpcClient } from "@asym/database/types";
import { z } from "zod";

import { DUPLICATE_KINDS } from "../imports-migration/import-owners";
import type {
  DuplicateAnswer,
  FoundRecord,
  ImportOwners,
  PeopleField,
  PersonFound,
  PersonValue,
  ValidationAnswer,
} from "../imports-migration/import-owners";

export type CrmPeopleOwner = Pick<
  ImportOwners,
  | "duplicateLinks"
  | "fileDuplicates"
  | "findPeople"
  | "peopleFields"
  | "revisionsOf"
  | "validate"
>;

const field = (
  key: string,
  label: string,
  kind: PeopleField["kind"],
  more: Pick<Partial<PeopleField>, "partOf" | "required"> = {},
): PeopleField => ({
  key,
  label,
  kind,
  cardinality: "single",
  required: false,
  ...more,
});

const PART = { partOf: "address" } as const;

export const CRM_PEOPLE_FIELDS: readonly PeopleField[] = [
  field("first_name", "First name", "text", { required: true }),
  field("last_name", "Last name", "text"),
  field("email", "Email", "email"),
  field("phone", "Phone", "phone"),
  field("address_street", "Street", "address", PART),
  field("address_street2", "Street, line 2", "address", PART),
  field("address_city", "City", "address", PART),
  field("address_state", "State or province", "address", PART),
  field("address_zip", "Postal code", "postal_code", PART),
  field("address_country", "Country", "address", PART),
];

export const CRM_PEOPLE_RULES = "crm-people-rules-7";

const CATALOG = {
  catalogRevision: `crm-people-${createHash("sha256")
    .update(JSON.stringify(CRM_PEOPLE_FIELDS))
    .digest("hex")
    .slice(0, 16)}`,
  policyRevision: CRM_PEOPLE_RULES,
  fields: CRM_PEOPLE_FIELDS,
};

const unknownSchema = z.object({ outcome: z.literal("unknown_anchor") });

const answeredSchema = z.object({
  outcome: z.literal("answered"),
  tenant_id: z.guid(),
});

const index = z.int().nonnegative();

const foundSchema = answeredSchema.extend({
  people: z.array(
    z.union([
      z.object({
        row_number: index,
        id: z.guid(),
        revision: z.string().min(1),
        agrees: z.boolean(),
        shares: z.literal(true).optional(),
      }),
      z.strictObject({ row_number: index, shares: z.literal(true) }),
    ]),
  ),
});

const changeSchema = z.discriminatedUnion("kept", [
  z.object({ field: z.string(), kept: z.literal(true) }),
  z.object({ field: z.string(), kept: z.literal(false), result: z.string() }),
]);

const checkedSchema = answeredSchema.extend({
  people: z.array(
    z.object({
      row_number: index,
      refused: z.array(z.string()),
      changes: z.array(changeSchema),
      left_out: z.tuple([z.literal("email")]).optional(),
    }),
  ),
});

const revisionsSchema = answeredSchema.extend({
  revisions: z.record(z.string(), z.string().min(1)),
});

const filedSchema = answeredSchema.extend({
  people: z.array(
    z.object({
      row_number: index,
      duplicate_id: z.guid().nullable(),
      duplicate_kind: z.enum(DUPLICATE_KINDS).nullable(),
      other_record_id: z.guid().nullable(),
    }),
  ),
});

const donorsSchema = answeredSchema.extend({
  donors: z.record(z.string(), z.guid()),
});

const REFUSALS = new Set(["22023", "42501"]);
const MOVED = "CRM01";

interface Reply {
  readonly data: Json;
  readonly error: { readonly code: string } | null;
}

function read<Answer extends { readonly tenant_id: string }>(
  schema: z.ZodType<Answer>,
  tenantId: string,
  { data, error }: Reply,
): Answer | undefined {
  if (error !== null) {
    if (REFUSALS.has(error.code)) {
      throw new Error("crm_people_refused");
    }

    if (error.code === MOVED) {
      throw new Error("crm_people_moved");
    }

    throw new Error("crm_people_failed");
  }

  if (unknownSchema.safeParse(data).success) {
    return undefined;
  }

  const answer = schema.parse(data);

  if (answer.tenant_id !== tenantId.toLowerCase()) {
    throw new Error("crm_people_failed");
  }

  return answer;
}

const known = <Answer>(answer: Answer | undefined): Answer => {
  if (answer === undefined) {
    throw new Error("crm_import_not_known");
  }

  return answer;
};

const valueOf = (values: readonly PersonValue[], wanted: string) =>
  values.find(({ field: key }) => key === wanted)?.value ?? null;

async function askFromFirst<Answer>(
  ids: readonly string[],
  ask: (ids: string[]) => Promise<Answer | undefined>,
): Promise<Answer | undefined> {
  for (const [start] of ids.entries()) {
    const answer = await ask(ids.slice(start));

    if (answer !== undefined) {
      return answer;
    }
  }

  return undefined;
}

interface AtAddress {
  readonly record?: FoundRecord;
  readonly marked: boolean;
}

function foundAt(people: readonly AtAddress[]): PersonFound {
  const records = people.flatMap(({ record }) => record ?? []);
  const [first, ...others] = records;

  if (people.some(({ marked }) => marked)) {
    return { found: "shared_mailbox", records };
  }

  if (first === undefined) {
    return { found: "nobody" };
  }

  return others.length === 0
    ? { found: "one_person", record: first }
    : { found: "several_people", records };
}

export function createCrmPeopleOwner(client: RpcClient): CrmPeopleOwner {
  return {
    peopleFields: async () => await Promise.resolve(CATALOG),

    findPeople: async ({ actingPerson: { tenantId }, importId, people }) => {
      if (people.length === 0) {
        return [];
      }

      const { people: found } = known(
        read(
          foundSchema,
          tenantId,
          await client.rpc(
            "find_crm_people",
            rpcArgs("find_crm_people", {
              p_expected_tenant_id: tenantId,
              p_import_id: importId,
              p_rows: people.map(({ values }, position) => ({
                row_number: position,
                email: valueOf(values, "email"),
                first_name: valueOf(values, "first_name"),
                last_name: valueOf(values, "last_name"),
              })),
            }),
          ),
        ),
      );

      const byRow = new Map<number, AtAddress[]>();

      for (const person of found) {
        const row = person.row_number;
        const atAddress = byRow.get(row) ?? [];

        if ("id" in person) {
          const { id, revision, agrees } = person;

          atAddress.push({
            record: { id, revision, firstName: agrees ? "agrees" : "differs" },
            marked: person.shares === true,
          });
        } else {
          atAddress.push({ marked: true });
        }

        byRow.set(row, atAddress);
      }

      return people.map((_, position) => foundAt(byRow.get(position) ?? []));
    },

    revisionsOf: async ({ tenantId, recordIds }) => {
      const answer = await askFromFirst(recordIds, async (ids) =>
        read(
          revisionsSchema,
          tenantId,
          await client.rpc(
            "read_crm_person_revisions",
            rpcArgs("read_crm_person_revisions", {
              p_expected_tenant_id: tenantId,
              p_record_ids: ids,
            }),
          ),
        ),
      );

      return recordIds.map((id) => answer?.revisions[id.toLowerCase()] ?? null);
    },

    validate: async ({ actingPerson: { tenantId }, importId, people }) => {
      if (people.length === 0) {
        return [];
      }

      const { people: checked } = known(
        read(
          checkedSchema,
          tenantId,
          await client.rpc(
            "check_crm_people",
            rpcArgs("check_crm_people", {
              p_expected_tenant_id: tenantId,
              p_import_id: importId,
              p_rows: people.map(
                (
                  { values, record, restores, separateFrom, emailMatch },
                  position,
                ) => ({
                  row_number: position,
                  record_id: record?.id ?? null,
                  ...(record !== undefined && {
                    record_revision: record.revision,
                  }),
                  ...(restores && { restores }),
                  ...(separateFrom !== undefined && {
                    separate_from: [...separateFrom],
                  }),
                  ...(emailMatch && {
                    email_candidates: [...emailMatch.ids],
                    marked: emailMatch.marked,
                  }),
                  given: values.map(({ field: key, value, country, date }) => ({
                    field: key,
                    value,
                    ...(country !== undefined && { country }),
                    ...(date !== undefined && { date }),
                  })),
                }),
              ),
            }),
          ),
        ),
      );

      const byRow = new Map(
        checked.map((answer) => [answer.row_number, answer]),
      );

      return people.map((_, position): ValidationAnswer => {
        const answer = byRow.get(position);

        if (answer === undefined) {
          throw new Error("crm_people_failed");
        }

        const { refused, changes, left_out: leftOut } = answer;

        return refused.length > 0
          ? { outcome: "refused", fields: refused }
          : {
              outcome: "accepted",
              changes,
              ...(leftOut !== undefined && { leftOut }),
            };
      });
    },

    fileDuplicates: async ({ actingPerson, importId, people }) => {
      if (people.length === 0) {
        return [];
      }

      const { tenantId, personId } = actingPerson;

      const { people: filed } = known(
        read(
          filedSchema,
          tenantId,
          await client.rpc(
            "file_crm_duplicates",
            rpcArgs("file_crm_duplicates", {
              p_expected_tenant_id: tenantId,
              p_import_id: importId,
              p_acting_profile_id: personId,
              p_rows: people.map((added, position) => ({
                row_number: position,
                identity: added.identity,
                added_id: added.personId,
                matched_id: added.matchedId ?? null,
                reason: added.reason,
              })),
            }),
          ),
        ),
      );

      const byRow = new Map(filed.map((answer) => [answer.row_number, answer]));

      return people.map((_, position): DuplicateAnswer => {
        const answer = byRow.get(position);

        if (answer === undefined) {
          throw new Error("crm_people_failed");
        }

        const {
          duplicate_id: duplicateId,
          duplicate_kind: kind,
          other_record_id: otherId,
        } = answer;

        return duplicateId === null || kind === null || otherId === null
          ? { outcome: "nothing_to_file" }
          : { outcome: "filed", duplicateId, kind, otherId };
      });
    },

    duplicateLinks: async ({ tenantId, personId }, duplicateIds) => {
      const answer = await askFromFirst(duplicateIds, async (ids) =>
        read(
          donorsSchema,
          tenantId,
          await client.rpc(
            "read_crm_duplicate_donors",
            rpcArgs("read_crm_duplicate_donors", {
              p_expected_tenant_id: tenantId,
              p_viewer_profile_id: personId,
              p_duplicate_ids: ids,
            }),
          ),
        ),
      );

      return duplicateIds.map((id) => {
        const donor = answer?.donors[id.toLowerCase()];

        return donor === undefined
          ? { sight: "hidden" }
          : { sight: "seen", path: `/crm?donor=${donor}` };
      });
    },
  };
}
