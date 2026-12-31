import type {
  CellProblem,
  ColumnRules,
  OptionColumn,
  RefusedColumn,
} from "../cells";

export interface ImportTextSource {
  readonly sourceRef: string;
  readonly sourceDigest: string;
  readonly bytes: Uint8Array;
}

export interface ImportTextPartsSource extends Omit<ImportTextSource, "bytes"> {
  readonly parts: AsyncIterable<Uint8Array>;
}

export interface ImportTextBounds {
  readonly maxRows: number;
  readonly maxSlots: number;
  readonly maxCellBytes: number;
  readonly maxColumns: number;
  readonly maxRowBytes?: number;
}

export interface ImportWorkbookBounds {
  readonly maxFileBytes: number;
  readonly maxMembers: number;
  readonly maxExpandedBytes: number;
  readonly maxExpansionRatio: number;
  readonly maxHeldBytes: number;
  readonly maxRowBytes: number;
  readonly maxXmlDepth: number;
  readonly maxXmlAttributes: number;
  readonly maxXmlPrefixes: number;
  readonly maxNameLength: number;
  readonly maxFormatLength: number;
  readonly maxMergedAreas: number;
  readonly maxFormulaAreas: number;
  readonly maxFilledSlots: number;
  readonly maxTextBytes: number;
}

export interface ImportArchiveEntryBounds {
  readonly csv: number;
  readonly tsv: number;
  readonly txt: number;
  readonly xlsx: number;
}

export interface ImportArchiveBounds {
  readonly maxFileBytes: number;
  readonly maxMembers: number;
  readonly maxNameLength: number;
  readonly maxExpandedBytes: number;
  readonly maxExpansionRatio: number;
  readonly entryMaxBytes: ImportArchiveEntryBounds;
}

export interface ImportTargetField {
  readonly key: string;
  readonly cardinality: "single" | "multiple";
  readonly kind: string;
}

export interface ImportTargetProfile {
  readonly id: string;
  readonly version: string;
  readonly purpose: string;
  readonly fields: readonly ImportTargetField[];
  readonly bounds: ImportTextBounds;
  readonly workbook?: ImportWorkbookBounds | undefined;
  readonly archive?: ImportArchiveBounds | undefined;
}

export interface PlanRevisions {
  readonly catalog: string;
  readonly policy: string;
}

export type ImportTextSeparator = "," | ";" | "\t";

export type ImportTextEncoding =
  | "utf-8"
  | "utf-16le"
  | "utf-16be"
  | "windows-1252";

export type ImportTextFileType = "csv" | "tsv" | "txt";

export type ImportTextErrorCode =
  | "rows_exceeded"
  | "slots_exceeded"
  | "cell_exceeded"
  | "columns_exceeded"
  | "row_exceeded"
  | "encoding_unknown"
  | "columns_unresolved"
  | "review_stale";

export interface ImportTextFailure {
  readonly ok: false;
  readonly code: ImportTextErrorCode;
}

export type ImportTextResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | ImportTextFailure;

export interface ImportTextOptions {
  readonly separator: ImportTextSeparator;
  readonly headerRow: number;
  readonly encoding?: "windows-1252" | undefined;
}

export interface ImportTextPartOptions extends ImportTextOptions {
  readonly findingHeader?: boolean | undefined;
}

export interface ImportTextColumn {
  readonly ordinal: number;
  readonly header: string;
  readonly empty: boolean;
  readonly refused?: RefusedColumn | undefined;
}

interface CorrectionSource {
  readonly key: string;
  readonly applied?: readonly {
    readonly row: number;
    readonly column: number;
    readonly revision: number;
  }[];
  readonly excluded?: boolean;
}

export interface ImportTextRow {
  readonly correction?: CorrectionSource;
  readonly ordinal: number;
  readonly cells: readonly string[];
  readonly malformedColumns: readonly number[];
  readonly paddedColumns?: readonly number[] | undefined;
  readonly partialDates?: readonly number[] | undefined;
  readonly errorColumns?: readonly number[] | undefined;
}

export interface ImportText {
  readonly parserVersion: string;
  readonly sourceRef: string;
  readonly sourceDigest: string;
  readonly encoding: ImportTextEncoding;
  readonly separator: ImportTextSeparator;
  readonly headerRow: number;
  readonly target: ImportTargetProfile;
  readonly columns: readonly ImportTextColumn[];
  readonly rows: readonly ImportTextRow[];
}

export interface ImportTextSummary extends Omit<ImportText, "rows"> {
  readonly rowCount: number;
}

export interface ImportSheet {
  readonly ordinal: number;
  readonly name: string;
}

export interface ImportSheetSummary extends Omit<
  ImportTextSummary,
  "encoding" | "separator"
> {
  readonly format: "xlsx";
  readonly sheet: ImportSheet;
  readonly formulaCells: number;
}

export type ImportTextGroup =
  | { readonly kind: "rows"; readonly rows: readonly ImportTextRow[] }
  | { readonly kind: "end"; readonly text: ImportTextSummary };

export type ImportRowGroup =
  | { readonly kind: "rows"; readonly rows: readonly ImportTextRow[] }
  | {
      readonly kind: "end";
      readonly text: ImportTextSummary | ImportSheetSummary;
    };

export interface ImportColumnDecision {
  readonly column: number;
  readonly field: string | null;
  readonly rules?: ColumnRules | undefined;
}

export interface ImportPlanMapping {
  readonly version: string;
  readonly columns: readonly ImportColumnDecision[];
}

export interface ImportPlanReview {
  readonly mapping: ImportPlanMapping;
  readonly excludedRows: readonly number[];
  readonly revisions: PlanRevisions;
}

export type ImportPlanFormat =
  | {
      readonly encoding: ImportTextEncoding;
      readonly separator: ImportTextSeparator;
      readonly sheet?: undefined;
    }
  | {
      readonly encoding?: undefined;
      readonly separator?: undefined;
      readonly sheet: ImportSheet;
    };

export type ImportPlanInputs = ImportPlanReview &
  ImportPlanFormat & {
    readonly sourceDigest: string;
    readonly headerRow: number;
    readonly target: ImportTargetProfile;
  };

export interface ImportPlanEffect {
  readonly field: string;
  readonly column: number;
  readonly value: string;
  readonly date?: string;
  readonly country?: string;
}

export interface ImportPlanProblem {
  readonly code:
    | CellProblem
    | "conflicting_value"
    | "extra_cell"
    | "malformed_quote"
    | "merged_cell"
    | "missing_value"
    | "number_for_word"
    | "shifted_row"
    | "spreadsheet_error"
    | "totals_row"
    | "unknown_option";
  readonly column: number;
  readonly field: string | null;
  readonly value: string;
  readonly cells?: { readonly found: number; readonly named: number };
}

export interface ImportPlanWarning {
  readonly code:
    | "decimal_whole_number"
    | "scientific_notation"
    | "shorter_than_column";
  readonly column: number;
  readonly field: string;
  readonly value: string;
}

export interface ImportPlanCell {
  readonly field: string | null;
  readonly column: number;
  readonly value: string;
}

export interface ImportPlanRow {
  readonly correction?: CorrectionSource;
  readonly ordinal: number;
  readonly disposition: "proposed" | "needs_correction";
  readonly effects: readonly ImportPlanEffect[];
  readonly problems: readonly ImportPlanProblem[];
  readonly warnings: readonly ImportPlanWarning[];
  readonly file_cells?: readonly ImportPlanCell[];
  readonly cells?: readonly ImportPlanCell[];
}

export type ImportPlan = ImportPlanInputs & {
  readonly schemaVersion: 1;
  readonly parserVersion: string;
  readonly sourceRef: string;
  readonly rows: readonly ImportPlanRow[];
};

export interface ImportStagedPlanReview extends Omit<
  ImportPlanReview,
  "excludedRows"
> {
  readonly optionColumns?: readonly OptionColumn[];
  readonly includeFileCells?: boolean;
  readonly requiredFields: readonly string[];
}

export type ImportStagedPlan = ImportPlanInputs & {
  readonly schemaVersion: 2;
  readonly parserVersion: string;
  readonly sourceRef: string;
  readonly requiredFields: readonly string[];
  readonly rowCount: number;
};

export interface ImportProtectedColumns extends ImportTextFailure {
  readonly code: "columns_unresolved";
  readonly isProtected: true;
}

export interface ImportPlanInParts<Code extends string = ImportTextErrorCode> {
  readonly plan: ImportStagedPlan;
  readonly rows: () => AsyncGenerator<
    | { readonly ok: true; readonly value: readonly ImportPlanRow[] }
    | { readonly ok: false; readonly code: Code | ImportTextErrorCode },
    void
  >;
}
