import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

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
  return {
    rpc: vi.fn(async () => ({ data: TARGET.donorId, error: null })),
  };
}

function sentPatch(client: ReturnType<typeof stubClient>) {
  const [, args] = client.rpc.mock.calls[0] as unknown as [
    string,
    { p_patch: Record<string, unknown> },
  ];

  return args.p_patch;
}

describe("Audit C1 F1 (D-16): a missionary edits only the partner fields the field-policy manifest lets a missionary edit", () => {
  it("the manifest gives the missionary surface e on the eleven fields and on none of the seven", () => {
    const manifest = JSON.parse(
      readFileSync(
        path.join(ROOT, "docs/security/field-policies/manifest.json"),
        "utf-8",
      ),
    ) as {
      record_types: { donors: Record<string, { missionary?: string }> };
    };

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

    const client = stubClient();
    await updateMissionaryDonor({
      sessionClient: client as never,
      ...TARGET,
      patch: formPatch,
    });
    expect(sentPatch(client)).toEqual({ phone: "+1-416-555-0199" });
  });

  it("an older body that still carries the seven other fields forwards only the editable ones to update_missionary_partner", async () => {
    const client = stubClient();
    await updateMissionaryDonor({
      sessionClient: client as never,
      ...TARGET,
      patch: {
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
      } as never,
    });
    const patch = sentPatch(client);
    expect(patch).toEqual({ phone: "555-0199" });

    for (const field of NOT_MISSIONARY_EDITABLE) {
      expect(Object.hasOwn(patch, field), field).toBe(false);
    }
  });
});
