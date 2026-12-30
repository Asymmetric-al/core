import { expectTypeOf } from "vitest";

import type {
  AboutPerson,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  OptInEvidence,
  PersonAddition,
  PersonFilledIn,
  PersonRestricted,
  PersonWithReplacements,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";

expectTypeOf<keyof ImportOwners>().toEqualTypeOf<
  | "addressClaims"
  | "addPerson"
  | "addToHousehold"
  | "auditRestrictedMatches"
  | "custody"
  | "deceasedAmong"
  | "duplicateLinks"
  | "fileDuplicates"
  | "fillInPerson"
  | "findPeople"
  | "keepOptInEvidence"
  | "mayEditFields"
  | "ministryCountry"
  | "peopleFields"
  | "peopleOf"
  | "personLinks"
  | "replacePersonFields"
  | "restrictPerson"
  | "revisionsOf"
  | "sightOf"
  | "staffAmong"
  | "validate"
  | "writesOf"
>();

expectTypeOf<PersonAddition["add"]>().toEqualTypeOf<
  "address" | "contact" | "empty_field" | "list" | "tag"
>();

type Write = "actingPerson" | "fence" | "identity" | "origin";

expectTypeOf<keyof PersonFilledIn>().toEqualTypeOf<
  Write | "additions" | "binding" | "chosen" | "record" | "sharedAddress"
>();

expectTypeOf<keyof PersonWithReplacements>().toEqualTypeOf<
  keyof PersonFilledIn | "replacements"
>();

expectTypeOf<keyof AboutPerson>().toEqualTypeOf<Write | "personId">();

expectTypeOf<keyof PersonRestricted>().toEqualTypeOf<
  Write | "binding" | "chosen" | "personId" | "restriction"
>();

expectTypeOf<keyof OptInEvidence>().toEqualTypeOf<
  Write | "given" | "personId"
>();

expectTypeOf<keyof HouseholdMember>().toEqualTypeOf<
  Write | "household" | "personId" | "revision"
>();

expectTypeOf<keyof ImportedPerson>().toEqualTypeOf<
  | Write
  | "binding"
  | "restrictions"
  | "separateFrom"
  | "sharedAddress"
  | "values"
>();

expectTypeOf<
  keyof Extract<PersonAddition, { add: "empty_field" }>
>().toEqualTypeOf<"add" | "field" | "value">();

expectTypeOf<keyof Extract<PersonAddition, { add: "contact" }>>().toEqualTypeOf<
  "add" | "field" | "primary" | "value"
>();

expectTypeOf<keyof Extract<PersonAddition, { add: "address" }>>().toEqualTypeOf<
  "add" | "field" | "parts" | "previousEndsOn"
>();

expectTypeOf<
  keyof Extract<PersonAddition, { add: "list" | "tag" }>
>().toEqualTypeOf<"add" | "field" | "value">();
