import { randomUUID } from "node:crypto";

import type { Json } from "@asym/database/types";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  createCrmPerson,
  createImportedPerson,
} from "../../../../../../packages/api/src/admin/crm/commands/create-person";
import type {
  ImportedPersonValue,
  NewPerson,
} from "../../../../../../packages/api/src/admin/crm/commands/create-person";
import { createCrmPeopleOwner } from "../../../../../../packages/api/src/admin/crm/import-people";
import { identifier } from "../../../../../../packages/api/src/admin/imports-migration/telemetry";
import type { ActorContext } from "../../../../../../packages/api/src/crm/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";

const tenantId = randomUUID();
const personId = randomUUID();

const ADDED = { outcome: "added", personId, repeated: false, state: "present" };

const actor: ActorContext = {
  action: "crm.person.create",
  authTenantId: tenantId,
  isTenantAdministrator: false,
  profileId: randomUUID(),
  role: "staff",
  tenantId,
  userId: randomUUID(),
};

interface Sent {
  readonly name: string;
  readonly args: Record<string, Json>;
}

const answering = (answer: Json, status = 200) => {
  const sent: Sent[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    sent.push({
      name: postgrestRequestUrl(input).pathname.split("/").at(-1) ?? "",
      args: await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
    });

    return Response.json(answer, { status });
  });

  return { client, sent };
};

const fence = {
  dispatchRequestId: randomUUID(),
  fencingToken: 3,
  planRevision: 4,
};

const imported = {
  fence,
  actingProfileId: randomUUID(),
  importId: randomUUID(),
  row: 2,
  values: [{ field: "first_name", value: "Ana" }] as const,
  separateFrom: [randomUUID()],
};

describe("createCrmPerson", () => {
  const operationId = randomUUID();

  it("sends every given field once, by its stored name", async () => {
    const { client, sent } = answering(ADDED);

    await expect(
      createCrmPerson({
        actor,
        client,
        operationId,
        person: {
          firstName: "1",
          lastName: "2",
          email: "3",
          phone: "4",
          address: {
            street: "5",
            street2: "6",
            city: "7",
            state: "8",
            zip: "9",
            country: "10",
          },
        },
      }),
    ).resolves.toEqual(ADDED);
    expect(sent).toEqual([
      {
        name: "create_crm_person",
        args: {
          p_tenant_id: tenantId,
          p_operation_id: operationId,
          p_values: [
            { field: "first_name", value: "1" },
            { field: "last_name", value: "2" },
            { field: "email", value: "3" },
            { field: "phone", value: "4" },
            { field: "address_street", value: "5" },
            { field: "address_street2", value: "6" },
            { field: "address_city", value: "7" },
            { field: "address_state", value: "8" },
            { field: "address_zip", value: "9" },
            { field: "address_country", value: "10" },
          ],
        },
      },
    ]);
  });

  it("sends an empty text and leaves out what was not given", async () => {
    const { client, sent } = answering(ADDED);
    await createCrmPerson({
      actor,
      client,
      operationId,
      person: { firstName: "Ana", phone: "" },
    });

    expect(sent[0]?.args.p_values).toEqual([
      { field: "first_name", value: "Ana" },
      { field: "phone", value: "" },
    ]);
  });

  it.each([
    ["a restriction", { doNotEmail: true }],
    ["a tag", { tags: ["Friend"] }],
    ["a household", { householdId: "4" }],
    [
      "a further part of the address",
      { address: { street: "1 Main St", county: "Kent" } },
    ],
  ])("refuses %s before it asks the database", async (_, more) => {
    const { client, sent } = answering(ADDED);
    const person: NewPerson = { firstName: "Ana", ...more };

    await expect(
      createCrmPerson({ actor, client, operationId, person }),
    ).resolves.toEqual({ outcome: "refused", code: "value_not_accepted" });
    expect(sent).toEqual([]);
  });

  it.each([
    { ...ADDED, repeated: true, state: "merged" },
    { outcome: "erased" },
    { outcome: "refused", code: "email_taken" },
    { outcome: "refused", code: "identity_used" },
  ])("gives the answer $outcome $code $state back", async (answer) => {
    await expect(
      createCrmPerson({
        actor,
        client: answering(answer).client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).resolves.toEqual(answer);
  });

  it("answers 403 to an assignment without the right", async () => {
    const { client } = answering({ code: "42501", message: "no" }, 403);

    await expect(
      createCrmPerson({
        actor,
        client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("says that the session has expired", async () => {
    const { client } = answering(
      { code: "42501", message: "no", hint: "SESSION_EXPIRED" },
      403,
    );

    await expect(
      createCrmPerson({
        actor,
        client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).rejects.toMatchObject({ status: 401, message: "Sign in again." });
  });

  it("gives another error of the database as it is", async () => {
    const { client } = answering({ code: "57014", message: "canceled" }, 500);

    await expect(
      createCrmPerson({
        actor,
        client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).rejects.toMatchObject({ code: "57014" });
  });

  it("asks nothing for another organization or without an operation id", async () => {
    const { client, sent } = answering(ADDED);
    const person = { firstName: "Ana" };

    await expect(
      createCrmPerson({
        actor: { ...actor, authTenantId: randomUUID() },
        client,
        operationId,
        person,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      createCrmPerson({ actor, client, operationId: "", person }),
    ).rejects.toThrow(z.ZodError);
    expect(sent).toEqual([]);
  });

  it("trusts no answer it does not know", async () => {
    await expect(
      createCrmPerson({
        actor,
        client: answering({ outcome: "erased", personId }).client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).rejects.toThrow(z.ZodError);
  });

  it("never learns from an answer that somebody else has the address", async () => {
    await expect(
      createCrmPerson({
        actor,
        client: answering({ ...ADDED, leftOut: ["email"] }).client,
        operationId,
        person: { firstName: "Ana" },
      }),
    ).rejects.toThrow(z.ZodError);
  });
});

describe("createImportedPerson", () => {
  it("names the batch in hand, the import, its row, the acting person and the people to leave out", async () => {
    const { client, sent } = answering(ADDED);

    await expect(
      createImportedPerson({ ...imported, client }),
    ).resolves.toEqual(ADDED);
    expect(sent).toEqual([
      {
        name: "write_imported_person",
        args: {
          p_dispatch_request_id: fence.dispatchRequestId,
          p_fencing_token: 3,
          p_import_id: imported.importId,
          p_plan_revision: 4,
          p_row_number: 2,
          p_acting_profile_id: imported.actingProfileId,
          p_values: [...imported.values],
          p_separate_from: imported.separateFrom,
        },
      },
    ]);
  });

  it("sends the country of a phone number", async () => {
    const { client, sent } = answering(ADDED);

    const values: ImportedPersonValue[] = [
      { field: "first_name", value: "Ana" },
      { field: "phone", value: "(555) 123-4567", country: "US" },
      { field: "address_city", value: "Bangkok" },
    ];

    await expect(
      createImportedPerson({ ...imported, client, values }),
    ).resolves.toEqual(ADDED);
    expect(sent[0]?.args.p_values).toEqual(values);
  });

  it.each([
    ["a further key", { field: "phone", value: "5", extension: "7" }],
    ["a date", { field: "phone", value: "5", date: "2026-01-01" }],
    ["a small country", { field: "phone", value: "5", country: "us" }],
    ["a country elsewhere", { field: "email", value: "5", country: "US" }],
  ] as const)("refuses %s before it asks", async (_, value) => {
    const { client, sent } = answering(ADDED);
    const values: ImportedPersonValue[] = [value];

    await expect(
      createImportedPerson({ ...imported, client, values }),
    ).resolves.toEqual({ outcome: "refused", code: "value_not_accepted" });
    expect(sent).toEqual([]);
  });

  it.each([
    { outcome: "authority_lost" },
    { outcome: "import_not_running" },
    { outcome: "row_not_open" },
    { outcome: "unknown_anchor" },
    { outcome: "refused", code: "changed_since_check" },
    { ...ADDED, leftOut: ["email"] },
  ])("gives the answer $outcome $code back", async (answer) => {
    await expect(
      createImportedPerson({ ...imported, client: answering(answer).client }),
    ).resolves.toEqual(answer);
  });

  it.each([[[]], [["phone"]], [["email", "email"]]])(
    "trusts no answer that leaves out %j",
    async (leftOut) => {
      await expect(
        createImportedPerson({
          ...imported,
          client: answering({ ...ADDED, leftOut }).client,
        }),
      ).rejects.toThrow(z.ZodError);
    },
  );

  it("fails when the database fails", async () => {
    const { client } = answering({ code: "57014", message: "canceled" }, 500);

    await expect(
      createImportedPerson({ ...imported, client }),
    ).rejects.toMatchObject({ code: "57014" });
  });
});

test("sends the version of every known person, and the mailbox evidence only for rows that supply it", async () => {
  const { client, sent } = answering({
    outcome: "answered",
    tenant_id: tenantId,
    people: [0, 1, 2].map((index) => ({
      row_number: index,
      refused: [],
      changes: [],
    })),
  });

  const record = { id: personId, revision: "latest" };

  await createCrmPeopleOwner(client).validate({
    actingPerson: {
      tenantId: identifier(tenantId),
      personId: identifier(imported.actingProfileId),
    },
    importId: imported.importId,
    people: [
      { row: 2, values: [], record },
      { row: 3, values: [], separateFrom: [] },
      {
        row: 4,
        values: [],
        record,
        emailMatch: { ids: [personId], marked: false },
      },
    ],
  });
  expect(sent[0]?.args.p_rows).toEqual([
    {
      row_number: 0,
      record_id: personId,
      record_revision: "latest",
      given: [],
    },
    { row_number: 1, record_id: null, given: [], separate_from: [] },
    {
      row_number: 2,
      record_id: personId,
      given: [],
      email_candidates: [personId],
      marked: false,
      record_revision: "latest",
    },
  ]);
});
