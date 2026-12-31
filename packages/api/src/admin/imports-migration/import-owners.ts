import type { ImportTargetField } from "@asym/lib/import/text";

import type { AccessSubject, Identifier } from "./access-subject";
import type {
  SourceNamespace,
  UntargetedBinding,
} from "./source-binding-ports";

export interface HeldFile {
  readonly tenantId: string;
  readonly fileId: string;
}

export interface FilePart extends HeldFile {
  readonly importId: string;
  readonly from: number;
  readonly byteLength: number;
}

export type FilePlace =
  | { readonly state: "open"; readonly address: string }
  | { readonly state: "arrived" }
  | { readonly state: "closed" };

export interface SealedFile {
  readonly sizeBytes: number;
  readonly digest: string;
  readonly generation: string;
}

export type CustodyVerdict =
  | { readonly state: "checking" }
  | { readonly state: "refused" }
  | { readonly state: "infected" }
  | ({ readonly state: "clean" } & SealedFile);

export const PEOPLE_FIELD_KINDS = [
  "text",
  "date",
  "option",
  "yes_no",
  "source_id",
  "email",
  "phone",
  "address",
  "postal_code",
  "makes_primary",
  "makes_current",
  "tag",
  "list",
  "household_id",
  "household_person",
  "restriction",
  "opt_in_date",
] as const;

export type PeopleFieldKind = (typeof PEOPLE_FIELD_KINDS)[number];

export interface PeopleField extends ImportTargetField {
  readonly kind: PeopleFieldKind;
  readonly label: string;
  readonly required: boolean;
  readonly options?: {
    readonly allowsOpenValues: boolean;
    readonly choices: readonly {
      readonly id: string;
      readonly label: string;
    }[];
  };
  readonly partOf?: string | undefined;
}

export interface PeopleFieldCatalog {
  readonly catalogRevision: string;
  readonly policyRevision: string;
  readonly fields: readonly PeopleField[];
}

export const PERSON_REFUSALS = [
  "value_not_accepted",
  "changed_since_check",
  "email_taken",
  "restriction_not_saved",
  "owner_refused",
] as const;

export type PersonRefusal = (typeof PERSON_REFUSALS)[number];

export const ROW_REASONS = [
  ...PERSON_REFUSALS,
  "restriction_partly_saved",
  "row_unfinished",
  "nothing_written",
  "same_person_in_file",
  "fields_not_editable",
] as const;

export type RowReason = (typeof ROW_REASONS)[number];

export interface ImportWrite {
  readonly reviewedHeldRow?: true;
  readonly fence: {
    readonly dispatchRequestId: string;
    readonly fencingToken: number;
    readonly planRevision: number;
  };
  readonly actingPerson: AccessSubject;
  readonly identity: string;
  readonly origin: {
    readonly kind: "import";
    readonly importId: string;
    readonly row: number;
  };
}

export interface SharedAddress {
  readonly keeps: boolean;
  readonly holder: {
    readonly row: number;
    readonly identity: string;
    readonly sourceId?: string;
    readonly recordId?: string;
  };
}

export interface ImportedPerson extends ImportWrite {
  readonly sharedAddress?: SharedAddress | undefined;
  readonly values: readonly PersonValue[];
  readonly restrictions: readonly string[];
  readonly binding: UntargetedBinding | undefined;
  readonly separateFrom: readonly string[];
}

export const EFFECT_KINDS = [
  "person_created",
  "person_unarchived",
  "restriction_added",
  "evidence_kept",
  "household_created",
  "household_linked",
  "field_filled",
  "field_replaced",
  "field_cleared",
  "tags_changed",
  "mailbox_shared",
  "contact_added",
  "contact_made_main",
  "address_added",
  "address_ended",
  "list_joined",
] as const;

export type EffectKind = (typeof EFFECT_KINDS)[number];

export type Before =
  | { readonly state: "absent"; readonly write?: string | undefined }
  | { readonly state: "null" | "empty"; readonly write: string }
  | {
      readonly state: "value";
      readonly type: string;
      readonly value: string;
      readonly write: string;
    };

export interface PersonEffect {
  readonly kind: EffectKind;
  readonly personId: string;
  readonly write: string;
  readonly field?: string | undefined;
  readonly itemId?: string | undefined;
  readonly parentId?: string | undefined;
  readonly before?: Before | undefined;
}

export type EffectPart =
  | "person"
  | "restriction"
  | "fill_in"
  | "opt_in"
  | "household";

export type RowEffect = PersonEffect & { readonly part: EffectPart };

interface Receipts {
  readonly effects: readonly PersonEffect[];
}

export type PersonAnswer =
  | (Receipts & {
      readonly outcome: "added";
      readonly personId: string;
      readonly leftOut?: readonly string[] | undefined;
    })
  | { readonly outcome: "refused"; readonly code: PersonRefusal }
  | { readonly outcome: "authority_lost" };

export interface PersonValue {
  readonly field: string;
  readonly value: string;
  readonly date?: string | undefined;
  readonly country?: string | undefined;
}

export interface RecordVersion {
  readonly id: string;
  readonly revision: string;
}

export type PersonAddition =
  | {
      readonly add: "empty_field";
      readonly field: string;
      readonly value: PersonValue;
    }
  | {
      readonly add: "contact";
      readonly field: string;
      readonly value: PersonValue;
      readonly primary: boolean;
    }
  | {
      readonly add: "address";
      readonly field: string;
      readonly parts: readonly PersonValue[];
      readonly previousEndsOn?: string | undefined;
    }
  | {
      readonly add: "tag" | "list";
      readonly field: string;
      readonly value: PersonValue;
    };

export interface BoundWrite extends ImportWrite {
  readonly binding: UntargetedBinding | undefined;
  readonly chosen: boolean;
}

export interface PersonFilledIn extends BoundWrite {
  readonly sharedAddress?: SharedAddress | undefined;
  readonly record: RecordVersion;
  readonly additions: readonly PersonAddition[];
}

export interface PersonWithReplacements extends PersonFilledIn {
  readonly replacements: readonly [PersonValue, ...PersonValue[]];
}

export const ADDITION_RESULTS = [
  "shares_address",
  "added",
  "added_not_main",
  "added_not_current",
  "already_there",
  "kept",
] as const;

export type AdditionResult = (typeof ADDITION_RESULTS)[number];

export const FIELD_RESULTS = [
  ...ADDITION_RESULTS,
  "replaced",
  "cleared",
] as const;

export type FieldResult = (typeof FIELD_RESULTS)[number];

export type ReplaceResult = Exclude<FieldResult, "cleared">;

export type FillInAnswer<Result extends ReplaceResult = AdditionResult> =
  | (Receipts & {
      readonly outcome: "answered";
      readonly bindingSaved: boolean;
      readonly fields: readonly {
        readonly field: string;
        readonly did: Result | PersonRefusal;
      }[];
    })
  | { readonly outcome: "refused"; readonly code: PersonRefusal }
  | { readonly outcome: "authority_lost" };

export interface AboutPerson extends ImportWrite {
  readonly personId: string;
}

export interface PersonRestricted extends AboutPerson, BoundWrite {
  readonly restriction: string;
}

export interface PersonToRestore extends AboutPerson {
  readonly revision: string;
}

export interface OptInEvidence extends AboutPerson {
  readonly given: PersonValue;
}

export type HouseholdNamed =
  | {
      readonly sourceId: string;
      readonly secondPerson?: string | undefined;
    }
  | { readonly secondPerson: string };

export interface HouseholdMember extends AboutPerson {
  readonly revision: string | undefined;
  readonly household: HouseholdNamed;
}

export interface FieldToClear extends AboutPerson {
  readonly revision: string;
  readonly field: string;
  readonly confirmation: {
    readonly operationId: string;
    readonly values: number;
  };
}

export type AdditionAnswer =
  | (Receipts & { readonly outcome: "added" })
  | { readonly outcome: "refused"; readonly code: PersonRefusal }
  | { readonly outcome: "authority_lost" };

export type RestoreAnswer =
  | AdditionAnswer
  | { readonly outcome: "already_there" };

export type HouseholdAnswer =
  | AdditionAnswer
  | { readonly outcome: "already_there" }
  | { readonly outcome: "kept" };

export type ClearAnswer =
  | (Receipts & { readonly outcome: "cleared" })
  | { readonly outcome: "kept" }
  | { readonly outcome: "refused"; readonly code: PersonRefusal }
  | { readonly outcome: "authority_lost" };

export const FIRST_NAMES = ["agrees", "differs"] as const;

type FirstName = (typeof FIRST_NAMES)[number];

export interface FoundRecord extends RecordVersion {
  readonly firstName: FirstName;
}

export interface PersonToMatch {
  readonly row: number;
  readonly sourceId: string | undefined;
  readonly values: readonly PersonValue[];
}

export const MATCH_REASONS = [
  "first_name_differs",
  "shared_mailbox",
  "email_in_use",
  "uncertain_match",
  "address_from_service",
  "archived_by_import",
] as const;

export type MatchReason = (typeof MATCH_REASONS)[number];

export type MatchAnswer =
  | { readonly match: "none" }
  | {
      readonly match: "matched";
      readonly by: "source_id" | "owner_rule";
      readonly record: RecordVersion;
    }
  | {
      readonly match: "uncertain";
      readonly reason: MatchReason;
      readonly by?: "source_id" | undefined;
      readonly record?: RecordVersion | undefined;
      readonly fitted?: readonly RecordVersion[] | undefined;
    }
  | { readonly match: "archived"; readonly record: RecordVersion }
  | { readonly match: "left_out" };

export type PersonToFind = Omit<PersonToMatch, "sourceId">;

export type PersonFound =
  | { readonly found: "nobody" }
  | {
      readonly found: "one_person";
      readonly record: FoundRecord;
    }
  | {
      readonly found: "several_people" | "shared_mailbox";
      readonly records: readonly FoundRecord[];
    };

export interface PersonToValidate {
  readonly emailMatch?:
    | {
        readonly ids: readonly string[];
        readonly marked: boolean;
      }
    | undefined;
  readonly row: number;
  readonly values: readonly PersonValue[];
  readonly record?: RecordVersion | undefined;
  readonly restores?: true | undefined;
  readonly replace?: readonly string[] | undefined;
  readonly clear?: readonly string[] | undefined;
  readonly separateFrom?: readonly string[] | undefined;
}

export type FieldChange =
  | {
      readonly field: string;
      readonly kept: true;
      readonly alreadyRestricted?: true | undefined;
    }
  | {
      readonly field: string;
      readonly kept: false;
      readonly replaces?: true | undefined;
      readonly clears?: true | undefined;
      readonly result: string;
    };

export type ValidationAnswer =
  | {
      readonly outcome: "accepted";
      readonly changes: readonly FieldChange[];
      readonly existingRestrictions?: readonly string[] | undefined;
      readonly leftOut?: readonly string[] | undefined;
    }
  | { readonly outcome: "refused"; readonly fields: readonly string[] };

export type RecordSight =
  | {
      readonly sight: "seen";
      readonly label: string;
      readonly now: readonly PersonValue[];
      readonly doNotContact?: boolean | undefined;
      readonly restricted?: boolean | undefined;
    }
  | { readonly sight: "alias"; readonly alias: string }
  | { readonly sight: "hidden" };

export interface PlanQuestion<Item> {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly people: readonly Item[];
}

export interface RecordQuestion {
  readonly tenantId: string;
  readonly recordIds: readonly string[];
}

export interface RestrictedMatch {
  readonly identity: string;
  readonly tenantId: Identifier;
  readonly actorId: Identifier;
  readonly importId: Identifier;
  readonly fileId: Identifier;
  readonly mappingVersion: number;
  readonly row: number;
  readonly recordId: Identifier;
}

export const DUPLICATE_KINDS = [
  "possible_duplicate",
  "likely_spouses",
] as const;

export type DuplicateReason = MatchReason | "same_in_file";

export type DuplicateKind = (typeof DUPLICATE_KINDS)[number];

export interface AddedPerson {
  readonly identity: string;
  readonly row: number;
  readonly personId: string;
  readonly matchedId: string | undefined;
  readonly reason: DuplicateReason;
}

export interface DuplicateQuestion {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly people: readonly AddedPerson[];
}

export type DuplicateAnswer =
  | {
      readonly outcome: "filed";
      readonly duplicateId: string;
      readonly kind: DuplicateKind;
      readonly otherId: string;
    }
  | { readonly outcome: "nothing_to_file" };

export type SeenLink =
  | { readonly sight: "seen"; readonly path: string }
  | { readonly sight: "hidden" };

export interface FieldQuestion {
  readonly actingPerson: AccessSubject;
  readonly fields: readonly string[];
}

export interface WriteQuestion {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly identities: readonly string[];
}

export type FoundWrite =
  | (Receipts & {
      readonly outcome: "written";
      readonly personId: string;
      readonly leftOut?: readonly string[] | undefined;
      readonly bindingSaved?: boolean | undefined;
      readonly requested: number;
      readonly fieldKeys?: readonly string[] | undefined;
      readonly did: readonly (FieldResult | PersonRefusal)[];
    })
  | { readonly outcome: "not_written" }
  | { readonly outcome: "unknown" };

export const ADDRESS_CLAIMS = [
  "source",
  "legacy_payer",
  "source_primary",
] as const;

export type AddressClaim = (typeof ADDRESS_CLAIMS)[number];

export interface ImportOwners {
  readonly addressClaims?: (
    question: PlanQuestion<{
      readonly row: number;
      readonly sourceId: string;
    }> & { readonly namespace: SourceNamespace },
  ) => Promise<
    readonly {
      readonly row: number;
      readonly claims: readonly AddressClaim[];
    }[]
  >;
  readonly custody: {
    readonly take: (file: HeldFile) => Promise<{
      readonly receivedBytes: number;
    }>;
    readonly place: (part: FilePart) => Promise<FilePlace>;
    readonly finish: (file: HeldFile) => Promise<SealedFile>;
    readonly verdict: (file: HeldFile) => Promise<CustodyVerdict>;
    readonly read: (file: HeldFile) => AsyncIterable<Uint8Array>;
  };
  readonly peopleFields: (
    subject: AccessSubject,
  ) => Promise<PeopleFieldCatalog>;
  readonly mayEditFields: (
    question: FieldQuestion,
  ) => Promise<readonly boolean[]>;
  readonly ministryCountry?: (
    subject: AccessSubject,
  ) => Promise<string | undefined>;
  readonly findPeople: (
    question: PlanQuestion<PersonToFind>,
  ) => Promise<readonly PersonFound[]>;
  readonly revisionsOf: (
    question: RecordQuestion,
  ) => Promise<readonly (string | null)[]>;
  readonly restorableAmong: (
    question: PlanQuestion<string>,
  ) => Promise<readonly (string | null)[]>;
  readonly validate: (
    question: PlanQuestion<PersonToValidate>,
  ) => Promise<readonly ValidationAnswer[]>;
  readonly sightOf: (
    viewer: AccessSubject,
    recordIds: readonly string[],
  ) => Promise<readonly RecordSight[]>;
  readonly staffAmong: (
    question: RecordQuestion,
  ) => Promise<readonly boolean[]>;
  readonly deceasedAmong: (
    question: RecordQuestion,
  ) => Promise<readonly boolean[]>;
  readonly auditRestrictedMatches: (
    matches: readonly RestrictedMatch[],
  ) => Promise<readonly ("already_counted" | "counted")[]>;
  readonly addPerson: (person: ImportedPerson) => Promise<PersonAnswer>;
  readonly replacePersonFields: (
    person: PersonWithReplacements,
  ) => Promise<FillInAnswer<ReplaceResult>>;
  readonly fillInPerson: (person: PersonFilledIn) => Promise<FillInAnswer>;
  readonly clearPersonField: (field: FieldToClear) => Promise<ClearAnswer>;
  readonly restrictPerson: (
    person: PersonRestricted,
  ) => Promise<AdditionAnswer>;
  readonly restorePerson: (person: PersonToRestore) => Promise<RestoreAnswer>;
  readonly addToHousehold: (
    person: HouseholdMember,
  ) => Promise<HouseholdAnswer>;
  readonly keepOptInEvidence: (
    evidence: OptInEvidence,
  ) => Promise<AdditionAnswer>;
  readonly writesOf: (
    question: WriteQuestion,
  ) => Promise<readonly FoundWrite[]>;
  readonly fileDuplicates: (
    question: DuplicateQuestion,
  ) => Promise<readonly DuplicateAnswer[]>;
  readonly duplicateLinks: (
    viewer: AccessSubject,
    duplicateIds: readonly string[],
  ) => Promise<readonly SeenLink[]>;
  readonly peopleOf?: (
    viewer: AccessSubject,
    importId: string,
  ) => Promise<SeenLink>;
  readonly personLinks?: (
    viewer: AccessSubject,
    personIds: readonly string[],
  ) => Promise<readonly SeenLink[]>;
}

export const LIVE_IMPORT_OWNERS: ImportOwners | undefined = undefined;
