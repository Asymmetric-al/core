import type { PeopleFieldKind } from "./import-owners";

export type CommonMeaning =
  | { readonly key: string }
  | { readonly kind: PeopleFieldKind };

export interface CommonHeader {
  readonly headers: readonly string[];
  readonly means: CommonMeaning;
}

export const COMMON_HEADERS: readonly CommonHeader[] = [
  {
    means: { key: "first_name" },
    headers: ["Given Name"],
  },
  { means: { key: "middle_name" }, headers: ["Middle Name", "MidName"] },
  {
    means: { key: "last_name" },
    headers: ["Surname", "Family Name"],
  },
  { means: { key: "preferred_name" }, headers: ["Nickname"] },
  {
    means: { kind: "email" },
    headers: [
      "Email",
      "Email Address",
      "E-mail",
      "E-mail Address",
      "Primary Email",
      "Home Email",
    ],
  },
  {
    means: { kind: "phone" },
    headers: [
      "Phone",
      "Phone Number",
      "Primary Phone",
      "Home Phone",
      "Home Phone Number",
      "Mobile",
      "Mobile Phone",
      "Mobile Phone Number",
    ],
  },
  {
    means: { key: "address_street" },
    headers: [
      "Address",
      "Address 1",
      "Address Line 1",
      "Street",
      "Street Address",
      "Home Street",
      "Home Address Street Line 1",
    ],
  },
  {
    means: { key: "address_city" },
    headers: ["City", "Home City", "Home Address City"],
  },
  {
    means: { key: "address_state" },
    headers: [
      "State",
      "Province",
      "State/Province",
      "Home State",
      "Home Address State",
    ],
  },
  {
    means: { kind: "postal_code" },
    headers: [
      "Postal Code",
      "Postcode",
      "Zip",
      "Zip Code",
      "ZIP/Postal Code",
      "Home Postal Code",
      "Home Address Zip Code",
    ],
  },
  {
    means: { key: "address_country" },
    headers: ["Country", "Country/Region", "Home Country"],
  },
  {
    means: { key: "birth_date" },
    headers: ["Birth Date", "Birthday", "Birthdate", "Date of Birth"],
  },
  {
    means: { kind: "source_id" },
    headers: ["Constituent ID", "Contact ID", "Donor ID", "Member ID"],
  },
];
