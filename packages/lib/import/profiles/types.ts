import type {
  ImportArchiveBounds,
  ImportTargetProfile,
  ImportTextBounds,
  ImportTextFileType,
  ImportWorkbookBounds,
} from "../text";

export type ImportArchiveEntryType = ImportTextFileType | "xlsx";

export type ImportFileType = ImportArchiveEntryType | "zip";

export type ImportWorkbookLimits = Omit<ImportWorkbookBounds, "maxFileBytes">;

export type ImportArchiveLimits = Omit<
  ImportArchiveBounds,
  "maxFileBytes" | "entryMaxBytes"
>;

export interface ImportSwitchTotals {
  readonly maxTotalBytes: number;
  readonly maxTotalRows: number;
}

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
  readonly valueReasons: Readonly<
    Record<Exclude<ImportValueWithReason, "maxRowBytes">, string>
  > & {
    readonly maxRowBytes?: string;
    readonly zipFileBytes?: string;
    readonly workbook?: Readonly<Record<keyof ImportWorkbookLimits, string>>;
    readonly archive?: Readonly<Record<keyof ImportArchiveLimits, string>>;
    readonly switchTotals?: Readonly<Record<keyof ImportSwitchTotals, string>>;
  };
  readonly changedValues?: readonly ImportProfileChangedValue[];
}

interface SharedSettings extends Omit<
  ImportTargetProfile,
  "fields" | "workbook" | "archive"
> {
  readonly workbook?: ImportWorkbookLimits;
  readonly archive?: ImportArchiveLimits;
  readonly maxFileBytes: Readonly<Record<ImportArchiveEntryType, number>> & {
    readonly zip?: number;
  };
  readonly chunkRows: number;
  readonly leaseSeconds: number;
  readonly limitOperator: ImportLimitOperator;
  readonly change: ImportProfileChange;
}

export interface QueuedImportProfile extends SharedSettings {
  readonly secondHeavyJob: "waiting_to_start";
  readonly switchTotals?: ImportSwitchTotals;
}

export interface SelfImportProfile extends SharedSettings {
  readonly secondHeavyJob: "refused";
  readonly holdReviewDays: number;
  readonly cleanUp: "hourly";
  readonly backupWindow: "production_retention";
}

export type ImportProfile = QueuedImportProfile | SelfImportProfile;

export interface ImportProfiles {
  readonly versions: readonly ImportProfile[];
  readonly current: (id: string) => ImportProfile;
  readonly exact: (id: string, version: string) => ImportProfile;
}

export interface ImportFileFacts<Type extends ImportFileType = ImportFileType> {
  readonly type: Type;
  readonly sizeBytes: number;
}

interface ImportFileCheckFacts<
  Type extends ImportFileType = ImportFileType,
> extends ImportFileFacts<Type> {
  readonly profileId: string;
  readonly profileVersion: string;
  readonly limitBytes: number;
}

export interface ImportFileAccepted<
  Type extends ImportFileType = ImportFileType,
> extends ImportFileCheckFacts<Type> {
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

export interface ImportFileTypeNotAllowed<
  Type extends ImportFileType = ImportFileType,
> extends ImportFileFacts<Type> {
  readonly ok: false;
  readonly code: "file_type_not_allowed";
  readonly profileId: string;
  readonly profileVersion: string;
}

export type ImportFileCheck<Type extends ImportFileType = ImportFileType> =
  | ImportFileAccepted<Type>
  | ImportFileTooLarge
  | ImportFormatNotReadable
  | ImportFileTypeNotAllowed<Type>;

export interface ImportArchiveEntryFacts<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> {
  readonly type: Type;
  readonly compressedBytes: number;
  readonly uncompressedBytes: number;
}

export interface ImportArchiveEntryAccepted<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> extends ImportArchiveEntryFacts<Type> {
  readonly ok: true;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly limitBytes: number;
  readonly maxExpansionRatio: number;
  readonly target: ImportTargetProfile;
}

export interface ImportArchiveEntryTooLarge<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> extends ImportArchiveEntryFacts<Type> {
  readonly ok: false;
  readonly code: "entry_too_large";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly limitBytes: number;
}

export interface ImportArchiveEntryRatioExceeded<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> extends ImportArchiveEntryFacts<Type> {
  readonly ok: false;
  readonly code: "entry_ratio_exceeded";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly limitBytes: number;
  readonly maxExpansionRatio: number;
}

export interface ImportArchiveEntryTypeNotAllowed {
  readonly ok: false;
  readonly code: "entry_type_not_allowed";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly compressedBytes: number;
  readonly uncompressedBytes: number;
}

export interface ImportArchiveEntryNotReadable<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> extends ImportArchiveEntryFacts<Type> {
  readonly ok: false;
  readonly code: "format_not_readable";
  readonly profileId: string;
  readonly profileVersion: string;
}

export type ImportArchiveEntryCheck<
  Type extends ImportArchiveEntryType = ImportArchiveEntryType,
> =
  | ImportArchiveEntryAccepted<Type>
  | ImportArchiveEntryTooLarge<Type>
  | ImportArchiveEntryRatioExceeded<Type>
  | ImportArchiveEntryTypeNotAllowed
  | ImportArchiveEntryNotReadable<Type>;

export interface SwitchRunningTotals {
  readonly totalBytes: number;
  readonly totalRows: number;
}

export interface SwitchTotalsIncrement {
  readonly addedBytes?: number | undefined;
  readonly addedRows?: number | undefined;
}

export interface SwitchTotalsAccepted {
  readonly ok: true;
  readonly profileId: string;
  readonly profileVersion: string;
  readonly totals: SwitchRunningTotals;
  readonly limits: ImportSwitchTotals;
}

export interface SwitchBytesLimitExceeded {
  readonly ok: false;
  readonly code: "switch_bytes_limit_exceeded";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly totalBytes: number;
  readonly limitBytes: number;
  readonly guidance: "split_by_family_or_year";
}

export interface SwitchRowsLimitExceeded {
  readonly ok: false;
  readonly code: "switch_rows_limit_exceeded";
  readonly profileId: string;
  readonly profileVersion: string;
  readonly totalRows: number;
  readonly limitRows: number;
  readonly guidance: "split_by_family_or_year";
}

export type SwitchTotalsRefusal =
  | SwitchBytesLimitExceeded
  | SwitchRowsLimitExceeded;

export type SwitchTotalsCheck = SwitchTotalsAccepted | SwitchTotalsRefusal;
