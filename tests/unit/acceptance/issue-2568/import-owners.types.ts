import { expectTypeOf } from "vitest";

import type {
  AboutPerson,
  Before,
  ClearAnswer,
  EffectKind,
  FieldToClear,
  FoundWrite,
  HouseholdMember,
  ImportedPerson,
  ImportOwners,
  OptInEvidence,
  PersonAddition,
  PersonEffect,
  PersonFilledIn,
  PersonRestricted,
  PersonToRestore,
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
  | "restorableAmong"
  | "restorePerson"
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

expectTypeOf<keyof PersonToRestore>().toEqualTypeOf<
  Write | "personId" | "revision"
>();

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

type AnswerOf<Port extends keyof ImportOwners> = ImportOwners[Port] extends (
  ...asked: never[]
) => Promise<infer Answer>
  ? Answer
  : never;

type WithReceipt<Answer> = Answer extends {
  readonly outcome: infer Outcome;
  readonly effects: readonly PersonEffect[];
}
  ? Outcome
  : never;

type WithoutReceipt<Answer> = Answer extends { readonly effects: unknown }
  ? never
  : Answer extends { readonly outcome: infer Outcome }
    ? Outcome
    : never;

type WritePort =
  | "addPerson"
  | "addToHousehold"
  | "clearPersonField"
  | "fillInPerson"
  | "keepOptInEvidence"
  | "replacePersonFields"
  | "restorePerson"
  | "restrictPerson";

type NothingWritten = "authority_lost" | "refused";

expectTypeOf<{
  [Port in WritePort]: WithReceipt<AnswerOf<Port>>;
}>().toEqualTypeOf<{
  addPerson: "added";
  addToHousehold: "added";
  clearPersonField: "cleared";
  fillInPerson: "answered";
  keepOptInEvidence: "added";
  replacePersonFields: "answered";
  restorePerson: "added";
  restrictPerson: "added";
}>();

expectTypeOf<{
  [Port in WritePort]: WithoutReceipt<AnswerOf<Port>>;
}>().toEqualTypeOf<{
  addPerson: NothingWritten;
  addToHousehold: NothingWritten | "already_there" | "kept";
  clearPersonField: NothingWritten | "kept";
  fillInPerson: NothingWritten;
  keepOptInEvidence: NothingWritten | "already_there";
  replacePersonFields: NothingWritten;
  restorePerson: NothingWritten | "already_there";
  restrictPerson: NothingWritten | "already_there";
}>();

expectTypeOf<WithReceipt<FoundWrite>>().toEqualTypeOf<"written">();

expectTypeOf<WithoutReceipt<FoundWrite>>().toEqualTypeOf<
  "not_written" | "unknown"
>();

expectTypeOf<keyof PersonEffect>().toEqualTypeOf<
  "before" | "field" | "itemId" | "kind" | "parentId" | "personId" | "write"
>();

expectTypeOf<EffectKind>().toEqualTypeOf<
  | "address_added"
  | "address_ended"
  | "contact_added"
  | "contact_made_main"
  | "evidence_kept"
  | "field_cleared"
  | "field_filled"
  | "field_replaced"
  | "household_created"
  | "household_linked"
  | "list_joined"
  | "mailbox_shared"
  | "person_created"
  | "person_unarchived"
  | "restriction_added"
  | "tags_changed"
>();

expectTypeOf<keyof Extract<Before, { state: "value" }>>().toEqualTypeOf<
  "state" | "type" | "value" | "write"
>();

expectTypeOf<keyof Exclude<Before, { state: "value" }>>().toEqualTypeOf<
  "state" | "write"
>();
