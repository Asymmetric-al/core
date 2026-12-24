import type { ImportTargetField } from "@asym/lib/import/text";

import type { AccessSubject } from "./data-tools-access";

export interface HeldFile {
  readonly tenantId: string;
  readonly fileId: string;
}

export interface FileUpload {
  readonly tenantId: string;
  readonly importId: string;
  readonly operationId: string;
  readonly body: AsyncIterable<Uint8Array>;
}

export type CustodyVerdict =
  | { readonly state: "checking" }
  | { readonly state: "refused" }
  | {
      readonly state: "clean";
      readonly sizeBytes: number;
      readonly digest: string;
    };

export interface PeopleField extends ImportTargetField {
  readonly label: string;
  readonly required: boolean;
}

export interface PeopleFieldCatalog {
  readonly catalogRevision: string;
  readonly policyRevision: string;
  readonly fields: readonly PeopleField[];
}

export const PERSON_REFUSALS = [
  "value_not_accepted",
  "person_exists",
  "owner_refused",
] as const;

export type PersonRefusal = (typeof PERSON_REFUSALS)[number];

export interface ImportedPerson {
  readonly actingPerson: AccessSubject;
  readonly identity: string;
  readonly origin: {
    readonly kind: "import";
    readonly importId: string;
    readonly row: number;
  };
  readonly values: readonly {
    readonly field: string;
    readonly value: string;
  }[];
}

export type PersonAnswer =
  | { readonly outcome: "added"; readonly personId: string }
  | { readonly outcome: "refused"; readonly code: PersonRefusal };

export interface ImportOwners {
  readonly custody: {
    readonly store: (upload: FileUpload) => Promise<{
      readonly fileId: string;
      readonly sizeBytes: number;
    }>;
    readonly verdict: (file: HeldFile) => Promise<CustodyVerdict>;
    readonly read: (file: HeldFile) => AsyncIterable<Uint8Array>;
  };
  readonly peopleFields: (
    subject: AccessSubject,
  ) => Promise<PeopleFieldCatalog>;
  readonly addPerson: (person: ImportedPerson) => Promise<PersonAnswer>;
}

export const LIVE_IMPORT_OWNERS: ImportOwners | undefined = undefined;
