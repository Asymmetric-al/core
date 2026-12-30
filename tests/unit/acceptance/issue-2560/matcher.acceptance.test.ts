import { describe, expect, it } from "vitest";

import { CRM_PEOPLE_FIELDS } from "../../../../packages/api/src/admin/crm/import-people";
import { COMMON_HEADERS } from "../../../../packages/api/src/admin/imports-migration/common-headers";
import { matchHeaders } from "../../../../packages/api/src/admin/imports-migration/column-matcher";
import type { MatchedField } from "../../../../packages/api/src/admin/imports-migration/column-matcher";

const FIELDS = [
  { key: "first_name", label: "First name", kind: "text" },
  { key: "last_name", label: "Last name", kind: "text" },
  { key: "email", label: "Email address", kind: "email" },
  { key: "phone", label: "Phone", kind: "phone" },
  { key: "cf_blood", label: "Blood type", kind: "text" },
  { key: "tshirt", label: "T-shirt size", kind: "text" },
] as const;

const matched = (
  headers: readonly string[],
  fields: Parameters<typeof matchHeaders>[1] = FIELDS,
): readonly (MatchedField | undefined)[] => matchHeaders(headers, fields);

const same = (field: string) => ({ field, as: "same_name" });
const suggested = (field: string) => ({ field, as: "suggested" });

describe("#2560 matching a header to a field", () => {
  it("resolves each common header for which the CRM catalog has a field", () => {
    const missing = COMMON_HEADERS.flatMap(({ headers, means }) => {
      const target = CRM_PEOPLE_FIELDS.find(({ key, kind }) =>
        "key" in means ? key === means.key : kind === means.kind,
      );

      if (target === undefined) {
        return [means];
      }

      for (const header of headers) {
        expect(matched([header], CRM_PEOPLE_FIELDS)[0]?.field, header).toBe(
          target.key,
        );
      }

      return [];
    });

    expect(missing).toEqual([
      { key: "middle_name" },
      { key: "preferred_name" },
      { key: "birth_date" },
      { kind: "source_id" },
    ]);
  });

  it("matches Turkish dotted and dotless i in field names", () => {
    expect(
      matched(["EMAİL", "FİRST NAME", "FıRST NAME"], CRM_PEOPLE_FIELDS),
    ).toEqual([same("email"), same("first_name"), same("first_name")]);
  });

  it("knows the exact key of a template", () => {
    expect(matched(["first_name", "cf_blood", "CF_BLOOD"])).toEqual([
      same("first_name"),
      same("cf_blood"),
      undefined,
    ]);
  });

  it("knows a field's own name without regard to case, spaces and punctuation", () => {
    expect(
      matched(["  FIRST   Name ", "last-name", "T shirt-size:", "Phone"]),
    ).toEqual([
      same("first_name"),
      same("last_name"),
      same("tshirt"),
      same("phone"),
    ]);
  });

  it("only suggests what the Common-header list knows", () => {
    expect(
      matched(["Given Name", "Surname", "E-mail", "Mobile Phone"]),
    ).toEqual([
      suggested("first_name"),
      suggested("last_name"),
      suggested("email"),
      suggested("phone"),
    ]);
  });

  it("only suggests a similar name", () => {
    expect(matched(["Fist name", "Bloodtypes"])).toEqual([
      suggested("first_name"),
      suggested("cf_blood"),
    ]);
  });

  it("suggests nothing for another name, an empty one or signs only", () => {
    expect(
      matched(["Shoe size", "Spouse First Name", "", " -- ", "Name"]),
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("suggests nothing when two fields are equally similar", () => {
    const text = "text";

    const twins = [
      { key: "a", label: "Church role 1", kind: text },
      { key: "b", label: "Church role 2", kind: text },
    ] as const;

    expect(matched(["Church role"], twins)).toEqual([undefined]);
    expect(matched(["Church role"], twins.slice(0, 1))).toEqual([
      suggested("a"),
    ]);
  });

  it("suggests nothing when two fields could hold what a common header means", () => {
    expect(
      matched(
        ["E-mail"],
        [
          { key: "home", label: "Home address", kind: "email" },
          { key: "work", label: "Work address", kind: "email" },
        ],
      ),
    ).toEqual([undefined]);
  });

  it("gives a field to the column that bears its name, not to a similar one", () => {
    expect(
      matched(["E-mail", "Email address", "First name", "Fist name"]),
    ).toEqual([undefined, same("email"), same("first_name"), undefined]);
  });

  it("lets a person choose when two columns fit equally well", () => {
    expect(matched(["Phone", "phone"])).toEqual([same("phone"), same("phone")]);
    expect(matched(["Home Phone", "Mobile Phone Number"])).toEqual([
      suggested("phone"),
      suggested("phone"),
    ]);
  });

  it("says how it matched, never how well", () => {
    for (const match of matched(["First name", "Surname", "Bloodtypes"])) {
      expect(Object.keys(match ?? {}).sort()).toEqual(["as", "field"]);
    }
  });
});
