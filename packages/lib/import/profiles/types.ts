import type {
  ImportTargetProfile,
  ImportTextBounds,
  ImportTextFileType,
} from "../text";

export type ImportFileType = ImportTextFileType | "xlsx";

export type ImportLimitOperator =
  | `phase_${number}_owner`
  | `phase_${number}_product_owner`;

export type ImportValueWithReason =
  | keyof ImportTextBounds
  | "txtFileBytes"
  | "chunkRows"
  | "leaseSeconds"
  | "limitOperator";

export interface ImportProfileChangedValue {
  readonly setting: string;
  readonly from: unknown;
  readonly to: unknown;
}

export interface ImportProfileChange {
  readonly reason: string;
  readonly evidence: readonly string[];
  readonly valueReasons: Readonly<Record<ImportValueWithReason, string>>;
  readonly changedValues?: readonly ImportProfileChangedValue[];
}

interface SharedSettings extends Omit<ImportTargetProfile, "fields"> {
  readonly maxFileBytes: Readonly<Record<ImportFileType, number>>;
  readonly chunkRows: number;
  readonly leaseSeconds: number;
  readonly limitOperator: ImportLimitOperator;
  readonly change: ImportProfileChange;
}

export interface QueuedImportProfile extends SharedSettings {
  readonly secondHeavyJob: "waiting_to_start";
}

export interface SelfImportProfile extends SharedSettings {
  readonly secondHeavyJob: "refused";
  readonly holdReviewDays: number;
  readonly cleanUp: "hourly";
  readonly backupWindow: "production_retention";
}

export type ImportProfile = QueuedImportProfile | SelfImportProfile;

export interface ImportProfileEntry {
  readonly id: string;
  readonly versions: readonly [ImportProfile, ...ImportProfile[]];
}

export interface ImportProfiles {
  readonly versions: readonly ImportProfile[];
  readonly current: (id: string) => ImportProfile;
  readonly exact: (id: string, version: string) => ImportProfile;
}

export interface ImportFileFacts {
  readonly type: ImportFileType;
  readonly sizeBytes: number;
}

interface ImportFileCheckFacts extends ImportFileFacts {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly limitBytes: number;
}

export interface ImportFileAccepted extends ImportFileCheckFacts {
  readonly ok: true;
  readonly target: ImportTargetProfile;
}

export interface ImportFileTooLarge extends ImportFileCheckFacts {
  readonly ok: false;
  readonly code: "file_too_large";
}

export interface ImportFormatNotReadable extends ImportFileCheckFacts {
  readonly ok: false;
  readonly code: "format_not_readable";
}

export type ImportFileCheck =
  | ImportFileAccepted
  | ImportFileTooLarge
  | ImportFormatNotReadable;
