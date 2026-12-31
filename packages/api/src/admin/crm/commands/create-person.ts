import { rpcArgs } from "@asym/database/types";
import type { RpcClient, RpcResponse } from "@asym/database/types";
import { z } from "zod";

import { assertCrmTenantAccess } from "../../../crm/auth/access";
import type { ActorContext } from "../../../crm/types";
import { staffRefusalError } from "../../../identity/staff-refusal";
import { ApiHttpError } from "../../../shared/api-http-error";
import type { ImportWrite } from "../../imports-migration/import-owners";

const text = z.string().optional();

const newPersonSchema = z.strictObject({
  firstName: text,
  lastName: text,
  email: text,
  phone: text,
  address: z
    .strictObject({
      street: text,
      street2: text,
      city: text,
      state: text,
      zip: text,
      country: text,
    })
    .optional(),
});

export type NewPerson = z.input<typeof newPersonSchema>;

export const PERSON_FIELDS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "address_street",
  "address_street2",
  "address_city",
  "address_state",
  "address_zip",
  "address_country",
] as const;

export type PersonField = (typeof PERSON_FIELDS)[number];

const importedValuesSchema = z.array(
  z.union([
    z.strictObject({ field: z.enum(PERSON_FIELDS), value: z.string() }),
    z.strictObject({
      field: z.literal("phone"),
      value: z.string(),
      country: z.string().regex(/^[A-Z]{2}$/),
    }),
  ]),
);

export type ImportedPersonValue = z.input<typeof importedValuesSchema>[number];

const addedSchema = z.strictObject({
  outcome: z.literal("added"),
  personId: z.guid(),
  repeated: z.boolean(),
  state: z.enum(["present", "archived", "merged"]),
});

const staffAnswerSchema = z.discriminatedUnion("outcome", [
  addedSchema,
  z.strictObject({ outcome: z.literal("erased") }),
  z.strictObject({
    outcome: z.literal("refused"),
    code: z.enum(["value_not_accepted", "email_taken", "identity_used"]),
  }),
]);

const importAnswerSchema = z.discriminatedUnion("outcome", [
  addedSchema.extend({ leftOut: z.tuple([z.literal("email")]).optional() }),
  z.strictObject({
    outcome: z.literal("refused"),
    code: z.enum(["value_not_accepted", "email_taken", "changed_since_check"]),
  }),
  z.strictObject({
    outcome: z.enum([
      "authority_lost",
      "import_not_running",
      "row_not_open",
      "unknown_anchor",
    ]),
  }),
]);

export type CreatePersonAnswer = z.infer<typeof staffAnswerSchema>;

export type CreateImportedPersonAnswer = z.infer<typeof importAnswerSchema>;

const NOT_ACCEPTED = {
  outcome: "refused",
  code: "value_not_accepted",
} as const;

export interface CreateCrmPersonOptions {
  readonly actor: ActorContext;
  readonly client: RpcClient;
  readonly operationId: string;
  readonly person: NewPerson;
}

export interface CreateImportedPersonOptions {
  readonly client: RpcClient;
  readonly fence: ImportWrite["fence"];
  readonly actingProfileId: string;
  readonly importId: string;
  readonly row: number;
  readonly values: readonly ImportedPersonValue[];
  readonly separateFrom: readonly string[];
}

function readAnswer<Answer>(
  schema: z.ZodType<Answer>,
  { data, error }: Pick<RpcResponse<"create_crm_person">, "data" | "error">,
): Answer {
  if (error) {
    throw error;
  }

  return schema.parse(data);
}

const valuesOf = ({
  firstName,
  lastName,
  email,
  phone,
  address = {},
}: NewPerson) => {
  const given: Record<PersonField, string | undefined> = {
    first_name: firstName,
    last_name: lastName,
    email,
    phone,
    address_street: address.street,
    address_street2: address.street2,
    address_city: address.city,
    address_state: address.state,
    address_zip: address.zip,
    address_country: address.country,
  };

  return PERSON_FIELDS.flatMap((field) => {
    const value = given[field];

    return value === undefined ? [] : [{ field, value }];
  });
};

export async function createCrmPerson({
  actor,
  client,
  operationId,
  person,
}: CreateCrmPersonOptions): Promise<CreatePersonAnswer> {
  assertCrmTenantAccess(actor);

  const parsed = newPersonSchema.safeParse(person);

  if (!parsed.success) {
    return NOT_ACCEPTED;
  }

  const { data, error } = await client.rpc(
    "create_crm_person",
    rpcArgs("create_crm_person", {
      p_tenant_id: actor.tenantId,
      p_operation_id: z.guid().parse(operationId),
      p_values: valuesOf(parsed.data),
    }),
  );

  if (error?.code === "42501") {
    throw (
      staffRefusalError(error) ??
      new ApiHttpError(403, "Forbidden: this assignment cannot create people.")
    );
  }

  return readAnswer(staffAnswerSchema, { data, error });
}

export async function createImportedPerson({
  client,
  fence,
  actingProfileId,
  importId,
  row,
  values,
  separateFrom,
}: CreateImportedPersonOptions): Promise<CreateImportedPersonAnswer> {
  const parsed = importedValuesSchema.safeParse(values);

  if (!parsed.success) {
    return NOT_ACCEPTED;
  }

  return readAnswer(
    importAnswerSchema,
    await client.rpc(
      "write_imported_person",
      rpcArgs("write_imported_person", {
        p_dispatch_request_id: fence.dispatchRequestId,
        p_fencing_token: fence.fencingToken,
        p_import_id: importId,
        p_plan_revision: fence.planRevision,
        p_row_number: row,
        p_acting_profile_id: actingProfileId,
        p_values: parsed.data,
        p_separate_from: [...separateFrom],
      }),
    ),
  );
}
