import type { RpcClient } from "@asym/database/types";
import { z } from "zod";

import { splitFullName } from "../../crm/mapping/normalize";
import { openMatchSight } from "../../identity/tenant-guard";
import type { HoldOwners } from "../imports-migration/hold-rule";
import type {
  PersonValue,
  RecordSight,
} from "../imports-migration/import-owners";

const personSchema = z.object({
  party_id: z.guid(),
  name: z.string().nullable(),
  type: z.string().nullable(),
  organization: z.string().nullable(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  do_not_contact: z.boolean(),
});

type SeenPerson = z.output<typeof personSchema>;

const peopleSchema = z.array(personSchema);
const partiesSchema = z.array(z.guid());

const recordedSchema = z.object({
  outcomes: z.array(z.enum(["already_counted", "counted"])),
});

const failure = () => new Error("unexpected_failure");

const answerOf = <Answer>(
  schema: z.ZodType<Answer>,
  { data, error }: { readonly data: unknown; readonly error: unknown },
): Answer => {
  const parsed = schema.safeParse(data);

  if (error !== null || !parsed.success) {
    throw failure();
  }

  return parsed.data;
};

const isIndividual = ({ type }: SeenPerson) =>
  type === null || type === "individual";

const seenAs = (person: SeenPerson): RecordSight => {
  const { firstName, lastName } = splitFullName(
    isIndividual(person) ? person.name : null,
  );

  const now: readonly PersonValue[] = [
    { field: "first_name", value: firstName },
    { field: "last_name", value: lastName },
    { field: "email", value: person.email ?? "" },
    { field: "phone", value: person.phone ?? "" },
  ];

  return {
    sight: "seen",
    label: person.name || person.organization || "Unnamed donor",
    now: now.filter(({ value }) => value !== ""),
  };
};

export function createMatchSight(client?: RpcClient): HoldOwners {
  const database = openMatchSight(client);

  return {
    sightOf: async ({ tenantId, personId }, recordIds) => {
      const people = answerOf(
        peopleSchema,
        await database.readSight({
          p_tenant_id: tenantId,
          p_viewer_profile_id: personId,
          p_party_ids: [...recordIds],
        }),
      );

      const seen = new Map(
        people.map((person) => [person.party_id, seenAs(person)]),
      );

      return recordIds.map(
        (id) => seen.get(id.toLowerCase()) ?? { sight: "hidden" },
      );
    },

    staffAmong: async ({ tenantId, recordIds }) => {
      const staff = new Set(
        answerOf(
          partiesSchema,
          await database.readStaff({
            p_tenant_id: tenantId,
            p_party_ids: [...recordIds],
          }),
        ),
      );

      return recordIds.map((id) => staff.has(id.toLowerCase()));
    },

    deceasedAmong: async ({ recordIds }) =>
      await Promise.resolve(recordIds.map(() => false)),

    auditRestrictedMatches: async (matches) => {
      const [first] = matches;

      if (first === undefined) {
        return [];
      }

      const isOneCheck = matches.every(
        ({ tenantId, importId, actorId }) =>
          tenantId === first.tenantId &&
          importId === first.importId &&
          actorId === first.actorId,
      );

      if (!isOneCheck) {
        throw failure();
      }

      const { outcomes } = answerOf(
        recordedSchema,
        await database.recordMatches({
          p_expected_tenant_id: first.tenantId,
          p_import_id: first.importId,
          p_expected_profile_id: first.actorId,
          p_identities: matches.map(({ identity }) => identity),
          p_record_ids: matches.map(({ recordId }) => recordId),
        }),
      );

      if (outcomes.length !== matches.length) {
        throw failure();
      }

      return outcomes;
    },
  };
}
