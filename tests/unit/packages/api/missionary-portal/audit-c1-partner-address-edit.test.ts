import { describe, expect, it, vi } from "vitest";

import {
  buildEditDonorPatch,
  createInitialEditDonorFormValues,
} from "../../../../../apps/missionary/app/donors/edit-donor-form-model";
import { updateMissionaryDonor } from "../../../../../packages/api/src/missionary-portal/donor";

const TARGET = {
  tenantId: "11111111-1111-4111-8111-111111111111",
  assignmentId: "22222222-2222-4222-8222-222222222222",
  donorId: "33333333-3333-4333-8333-333333333333",
};

function stubClient() {
  return {
    rpc: vi.fn(async () => ({ data: TARGET.donorId, error: null })),
  };
}

describe("Audit 3 H2: partner international address preservation across form and API", () => {
  const canadianInitial = createInitialEditDonorFormValues({
    name: "Maple Leaf Supporters",
    phone: "+1-416-555-0100",
    mobile: "",
    work_phone: "",
    preferred_contact: "phone",
    type: "Individual",
    status: "Active",
    frequency: "Monthly",
    location: "Toronto, ON",
    website: "",
    organization: "",
    title: "",
    spouse: "",
    birthday: "",
    anniversary: "",
    notes: "",
    address: {
      street: "100 King St W",
      street2: "Suite 400",
      city: "Toronto",
      state: "ON",
      zip: "M5X 1A9",
    },
  });

  it("omits address completely when only phone changes in buildEditDonorPatch and updateMissionaryDonor", async () => {
    const formPatch = buildEditDonorPatch(canadianInitial, {
      ...canadianInitial,
      phone: "+1-416-555-0199",
    });

    expect(formPatch).toEqual({ phone: "+1-416-555-0199" });
    expect(Object.hasOwn(formPatch, "street")).toBe(false);
    expect(Object.hasOwn(formPatch, "city")).toBe(false);
    expect(Object.hasOwn(formPatch, "address")).toBe(false);

    const client = stubClient();
    await updateMissionaryDonor({
      sessionClient: client as never,
      ...TARGET,
      patch: formPatch,
    });

    const [, args] = client.rpc.mock.calls[0] as [
      string,
      { p_patch: Record<string, unknown> },
    ];
    expect(args.p_patch).toEqual({ phone: "+1-416-555-0199" });
    expect(Object.hasOwn(args.p_patch, "address")).toBe(false);
  });

  it("sends only the changed street key without hardcoding country USA on street-only edits", async () => {
    const formPatch = buildEditDonorPatch(canadianInitial, {
      ...canadianInitial,
      street: "200 Bay St",
    });

    expect(formPatch).toEqual({ street: "200 Bay St" });

    const client = stubClient();
    await updateMissionaryDonor({
      sessionClient: client as never,
      ...TARGET,
      patch: formPatch,
    });

    const [, args] = client.rpc.mock.calls[0] as [
      string,
      { p_patch: Record<string, unknown> },
    ];
    expect(args.p_patch).toEqual({
      address: {
        street: "200 Bay St",
      },
    });
    expect(
      Object.hasOwn(args.p_patch.address as Record<string, unknown>, "country"),
    ).toBe(false);
  });

  it("encodes explicitly cleared address subfields as null while leaving untouched subfields absent", async () => {
    const formPatch = buildEditDonorPatch(canadianInitial, {
      ...canadianInitial,
      street2: "",
    });

    expect(formPatch).toEqual({ street2: "" });

    const client = stubClient();
    await updateMissionaryDonor({
      sessionClient: client as never,
      ...TARGET,
      patch: formPatch,
    });

    const [, args] = client.rpc.mock.calls[0] as [
      string,
      { p_patch: Record<string, unknown> },
    ];
    expect(args.p_patch).toEqual({
      address: {
        street2: null,
      },
    });
  });
});
