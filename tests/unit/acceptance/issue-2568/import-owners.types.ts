import { expectTypeOf } from "vitest";

import type {
  AboutPerson,
  ClearAnswer,
  FieldToClear,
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
  | "clearPersonField"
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

type Write =
  | "actingPerson"
  | "fence"
  | "identity"
  | "origin"
  | "reviewedHeldRow";

expectTypeOf<keyof PersonFilledIn>().toEqualTypeOf<
  Write | "additions" | "binding" | "chosen" | "record" | "sharedAddress"
>();

expectTypeOf<keyof PersonWithReplacements>().toEqualTypeOf<
  keyof PersonFilledIn | "replacements"
>();

expectTypeOf<keyof AboutPerson>().toEqualTypeOf<Write | "personId">();

expectTypeOf<keyof FieldToClear>().toEqualTypeOf<
  Write | "confirmation" | "field" | "personId" | "revision"
>();

expectTypeOf<keyof FieldToClear["confirmation"]>().toEqualTypeOf<
  "operationId" | "values"
>();

expectTypeOf<ClearAnswer["outcome"]>().toEqualTypeOf<
  "authority_lost" | "cleared" | "kept" | "refused"
>();

type Did<Answer> =
  Extract<Answer, { outcome: "answered" }> extends {
    fields: readonly { did: infer Result }[];
  }
    ? Result
    : never;

expectTypeOf<
  Extract<Did<Awaited<ReturnType<ImportOwners["fillInPerson"]>>>, "cleared">
>().toBeNever();

expectTypeOf<
  Extract<
    Did<Awaited<ReturnType<ImportOwners["replacePersonFields"]>>>,
    "cleared"
  >
>().toBeNever();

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
