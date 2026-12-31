import { describe, expect, it } from "vitest";

import { normalizesToNothing } from "../../../../packages/api/src/admin/workers/safety-text";
import {
  createInitialPartnerFormValues,
  partnerIntent,
  partnerSchema,
  toPartnerCommandBody,
} from "../../../../packages/missionary/components/add-partner-form-model";

const VALUES = {
  name: "Alice Johnson",
  phone: "",
  type: "Church",
  frequency: "Annually",
  location: "Denver, CO",
} as const;

describe("packages/missionary/components/add-partner-form-model", () => {
  it("creates stable empty defaults for new partner forms, with no e-mail (fix round F1)", () => {
    expect(createInitialPartnerFormValues()).toEqual({
      name: "",
      phone: "",
      type: null,
      frequency: null,
      location: "",
    });
    expect(Object.keys(partnerSchema.shape)).not.toContain("email");
  });

  it("requires a deliberate answer about the partner and keeps it in the submission key", () => {
    expect(partnerSchema.safeParse({ ...VALUES, type: null }).success).toBe(
      false,
    );

    const answers = ["Individual", "Person", "Church", "Organization"].map(
      (type) => partnerSchema.parse({ ...VALUES, type }),
    );

    expect(new Set(answers.map(partnerIntent)).size).toBe(4);
  });

  it("asks for the expected frequency instead of filling one in: unset is refused with its reason, and each value the command takes is accepted (FR-99)", () => {
    const unset = partnerSchema.safeParse({ ...VALUES, frequency: null });
    expect(unset.success).toBe(false);
    expect(unset.error?.issues).toMatchObject([
      {
        path: ["frequency"],
        message: "Choose how often you expect this partner to give",
      },
    ]);

    for (const frequency of ["Monthly", "One-Time", "Annually", "Irregular"]) {
      expect(partnerSchema.safeParse({ ...VALUES, frequency }).success).toBe(
        true,
      );
    }
  });

  it("builds the Add Partner command body from the form alone: no e-mail, owner, tenant, status or score, a blank phone no phone (AL-2678 WP5 rest; fix round F1)", () => {
    expect(
      toPartnerCommandBody({
        ...VALUES,
        name: " Alice Johnson ",
        location: " Denver, CO ",
      }),
    ).toEqual({
      name: "Alice Johnson",
      phone: null,
      type: "Church",
      frequency: "Annually",
      location: "Denver, CO",
    });
  });

  it("names one intent for the same partner typed again: whitespace runs, a blank phone and the invisible characters the database strips do not change it; another field does (rule 13; fix round, the review's small point)", () => {
    const intent = partnerIntent(VALUES);
    expect(
      partnerIntent({
        ...VALUES,
        name: "Alice\u00A0 Johnson\u200B ",
        phone: " \u2060",
        location: "Denver,\u3000 CO\uFEFF",
      }),
    ).toBe(intent);

    for (const changed of [
      { name: "Alice Jonson" },
      { phone: "555 0100" },
      { type: "Individual" as const },
      { frequency: "Monthly" as const },
      { location: "Boulder, CO" },
    ]) {
      expect([changed, partnerIntent({ ...VALUES, ...changed })]).not.toEqual([
        changed,
        intent,
      ]);
    }
  });

  it("leaves a name blank exactly when the database's safety normalization leaves nothing, for every code point alone", () => {
    const wrong: string[] = [];

    for (let c = 0x00_01; c <= 0x10_ff_ff; c++) {
      if (c >= 0xd8_00 && c <= 0xdf_ff) {
        continue;
      }

      const text = String.fromCodePoint(c);
      const blank = partnerIntent({ ...VALUES, name: text }).startsWith('["",');

      if (blank !== normalizesToNothing(text)) {
        wrong.push(c.toString(16));
      }
    }

    expect(wrong).toEqual([]);
  });
});
