import { describe, expect, it } from "vitest";

import {
  buildEditDonorPatch,
  createInitialEditDonorFormValues,
  editDonorSchema,
} from "../../../../../../apps/missionary/app/donors/edit-donor-form-model";

describe("apps/missionary/app/donors/edit-donor-form-model", () => {
  it("creates empty defaults when no donor is selected, with no e-mail and no preferred channel (fix round F17 case 4: the edit has no e-mail field; fix round F2 of 2859: no preference)", () => {
    expect(createInitialEditDonorFormValues()).toEqual({
      name: "",
      phone: "",
      mobile: "",
      work_phone: "",
      preferred_contact: null,
      location: "",
      website: "",
      organization: "",
      spouse: "",
      birthday: "",
      anniversary: "",
    });
  });

  it("hydrates defaults from the selected donor, without its e-mail (fix round F17 case 4)", () => {
    const partnerRow = {
      name: "Alice Johnson",
      phone: "555-111-2222",
      mobile: "555-333-4444",
      work_phone: "555-888-9999",
      preferred_contact: "text" as const,
      type: "Organization",
      status: "At Risk",
      frequency: "Quarterly",
      location: "Denver, CO",
      website: "https://example.com",
      organization: "Example Org",
      title: "Director",
      spouse: "Bob",
      birthday: "1985-04-12",
      anniversary: "2010-06-01",
      notes: "Loves quarterly updates.",
      address: {
        street: "123 Main St",
        street2: "Suite 4",
        city: "Denver",
        state: "CO",
        zip: "80202",
      },
    };

    const values = createInitialEditDonorFormValues(partnerRow);

    expect(values).not.toHaveProperty("email");
    expect(values).toEqual({
      name: "Alice Johnson",
      phone: "555-111-2222",
      mobile: "555-333-4444",
      work_phone: "555-888-9999",
      preferred_contact: "text",
      location: "Denver, CO",
      website: "https://example.com",
      organization: "Example Org",
      spouse: "Bob",
      birthday: "1985-04-12",
      anniversary: "2010-06-01",
    });
  });

  it("accepts a partner with no e-mail whose name alone was typed (fix round F17 case 4; red: the required e-mail refuses it)", () => {
    expect(Object.keys(editDonorSchema.shape)).not.toContain("email");
    expect(
      editDonorSchema.safeParse(
        createInitialEditDonorFormValues({ name: "Hand Added" }),
      ).success,
    ).toBe(true);
  });

  it("keeps a partner's missing preferred channel missing, and saves none when the edit does not touch it (fix round F2 of 2859; red: email)", () => {
    const values = createInitialEditDonorFormValues({
      name: "No Phone",
      preferred_contact: null,
    });

    expect(values.preferred_contact).toBeNull();

    const parsed = editDonorSchema.safeParse({
      ...values,
      organization: "Met",
    });

    expect(parsed.success && parsed.data.preferred_contact).toBeNull();
    expect(
      createInitialEditDonorFormValues({
        name: "Phone",
        preferred_contact: "phone",
      }).preferred_contact,
    ).toBe("phone");
  });

  it("leaves an empty preferred channel out when the partner row gained one while the form was open, so the typed name is still saved (AL-3535; red: null is sent and the whole save is refused)", () => {
    const opened = createInitialEditDonorFormValues({ name: "Avery Stone" });

    const refreshed = createInitialEditDonorFormValues({
      name: "Avery Stone",
      preferred_contact: "phone",
    });

    expect(
      buildEditDonorPatch(refreshed, { ...opened, name: "Avery Stone-Lee" }),
    ).toEqual({ name: "Avery Stone-Lee" });
    expect(
      buildEditDonorPatch(refreshed, {
        ...refreshed,
        preferred_contact: "email",
      }),
    ).toEqual({ preferred_contact: "email" });
  });
});
