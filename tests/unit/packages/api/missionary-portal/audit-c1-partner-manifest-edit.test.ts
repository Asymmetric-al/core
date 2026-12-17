import type { JsonObject } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  buildEditDonorPatch,
  createInitialEditDonorFormValues,
  editDonorSchema,
} from "../../../../../apps/missionary/app/donors/edit-donor-form-model";
import { updateMissionaryDonor } from "../../../../../packages/api/src/missionary-portal/donor";

const ROOT = path.resolve(import.meta.dirname, "../../../../..");

const TARGET = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  assignmentId: "22222222-2222-4222-8222-222222222222",
  donorId: "33333333-3333-4333-8333-333333333333",
};

const MISSIONARY_EDITABLE = [
  "name",
  "phone",
  "mobile",
  "work_phone",
  "preferred_contact",
  "location",
  "website",
  "organization",
  "spouse",
  "birthday",
  "anniversary",
];

const NOT_MISSIONARY_EDITABLE = [
  "type",
  "status",
  "frequency",
  "title",
  "notes",
  "address",
  "tags",
];

function stubClient() {
  const patches: JsonObject[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    expect(postgrestRequestUrl(input).pathname).toBe(
      "/rest/v1/rpc/update_missionary_partner",
    );

    const args = await parsePostgrestJsonBody(
      init,
      z.object({ p_patch: z.record(z.string(), z.json()) }),
    );

    patches.push(args.p_patch);

    return Response.json(TARGET.donorId);
  });

  return { client, patches };
}

function sentPatch({ patches }: ReturnType<typeof stubClient>) {
  const patch = patches[0];
  assert.isDefined(patch);

  return patch;
}

describe("Audit C1 F1 (D-16): a missionary edits only the partner fields the field-policy manifest lets a missionary edit", () => {
  it("the manifest gives the missionary surface e on the eleven fields and on none of the seven", () => {
    const manifest = z
      .object({
        record_types: z.object({
          donors: z.record(
            z.string(),
            z.object({ missionary: z.string().optional() }),
          ),
        }),
      })
      .parse(
        JSON.parse(
          readFileSync(
            path.join(ROOT, "docs/security/field-policies/manifest.json"),
            "utf-8",
          ),
        ),
      );

    const donors = manifest.record_types.donors;

    for (const field of MISSIONARY_EDITABLE) {
      expect(donors[field]?.missionary?.[1], field).toBe("e");
    }

    for (const field of NOT_MISSIONARY_EDITABLE) {
      expect(donors[field]?.missionary ?? "", field).toMatch(/^[v-][e-][x-]$/);
      expect(donors[field]?.missionary?.[1], field).not.toBe("e");
    }
  });

  it("the edit form holds exactly the eleven editable fields", () => {
    expect(Object.keys(editDonorSchema.shape).sort()).toEqual(
      [...MISSIONARY_EDITABLE].sort(),
    );
    expect(Object.keys(createInitialEditDonorFormValues()).sort()).toEqual(
      [...MISSIONARY_EDITABLE].sort(),
    );
  });

  it("a phone-only edit sends the phone alone", async () => {
    const initial = createInitialEditDonorFormValues({
      name: "Maple Leaf Supporters",
      phone: "+1-416-555-0100",
      location: "Toronto, ON",
    });

    const formPatch = buildEditDonorPatch(initial, {
      ...initial,
      phone: "+1-416-555-0199",
    });

    expect(formPatch).toEqual({ phone: "+1-416-555-0199" });

    const fixture = stubClient();
    await updateMissionaryDonor({
      sessionClient: fixture.client,
      ...TARGET,
      patch: formPatch,
    });
    expect(sentPatch(fixture)).toEqual({ phone: "+1-416-555-0199" });
  });

  it("an older body that still carries the seven other fields forwards only the editable ones to update_missionary_partner", async () => {
    const fixture = stubClient();

    const legacyPatch: Parameters<typeof updateMissionaryDonor>[0]["patch"] = {
      phone: "555-0199",
      type: "Church",
      status: "At Risk",
      frequency: "Quarterly",
      title: "Pastor",
      notes: "Staff note",
      street: "100 King St W",
      street2: "Suite 400",
      city: "Toronto",
      state: "ON",
      zip: "M5X 1A9",
    };

    await updateMissionaryDonor({
      sessionClient: fixture.client,
      ...TARGET,
      patch: legacyPatch,
    });
    const patch = sentPatch(fixture);
    expect(patch).toEqual({ phone: "555-0199" });

    for (const field of NOT_MISSIONARY_EDITABLE) {
      expect(Object.hasOwn(patch, field), field).toBe(false);
    }
  });
});
