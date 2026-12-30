import type {
  ImportTargetProfile,
  ImportTextBounds,
  ImportTextFileType,
  ImportWorkbookBounds,
} from "../text";

export type ImportFileType = ImportTextFileType | "xlsx";

export type ImportWorkbookLimits = Omit<ImportWorkbookBounds, "maxFileBytes">;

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
    readonly workbook?: Readonly<Record<keyof ImportWorkbookLimits, string>>;
  };
  readonly changedValues?: readonly ImportProfileChangedValue[];
}

interface SharedSettings extends Omit<
  ImportTargetProfile,
  "fields" | "workbook"
> {
  readonly workbook?: ImportWorkbookLimits;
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

export type ImportFileCheck<Type extends ImportFileType = ImportFileType> =
  | ImportFileAccepted<Type>
  | ImportFileTooLarge
  | ImportFormatNotReadable;
