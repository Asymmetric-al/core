import type {
  ImportSheetSummary,
  ImportTextErrorCode,
  ImportTextPartsSource,
  ImportTextRow,
  ImportTextSource,
} from "../text";

export type ImportWorkbookErrorCode =
  | Exclude<ImportTextErrorCode, "review_stale">
  | "archive_damaged"
  | "archive_unsafe"
  | "archive_unsupported"
  | "expansion_exceeded"
  | "file_too_large"
  | "members_exceeded"
  | "not_a_workbook"
  | "ratio_exceeded"
  | "row_exceeded"
  | "sheet_unknown"
  | "tables_exceeded"
  | "text_exceeded"
  | "workbook_binary"
  | "workbook_damaged"
  | "workbook_macros"
  | "workbook_old_or_encrypted"
  | "workbook_strict"
  | "xml_unsafe";

export interface WorkbookControl {
  readonly checkpoint?: (() => Promise<void>) | undefined;
}

export type ImportWorkbookSource = WorkbookControl &
  (ImportTextSource | ImportTextPartsSource);

export type ImportWorkbookBytes = WorkbookControl &
  (Pick<ImportTextSource, "bytes"> | Pick<ImportTextPartsSource, "parts">);

export interface ImportWorkbookFailure {
  readonly ok: false;
  readonly code: ImportWorkbookErrorCode;
}

export type ImportWorkbookResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | ImportWorkbookFailure;

export interface ImportWorkbookSheet {
  readonly ordinal: number;
  readonly name: string;
  readonly visibility: "visible" | "hidden" | "very_hidden";
  readonly selectable: boolean;
}

export type ImportWorkbookIgnored =
  | "active_x"
  | "charts"
  | "connections"
  | "embedded_objects"
  | "external_links"
  | "notes"
  | "pictures"
  | "pivot_tables"
  | "query_tables";

export interface ImportWorkbookContents {
  readonly sheets: readonly ImportWorkbookSheet[];
  readonly ignored: readonly ImportWorkbookIgnored[];
}

export type ImportWorkbookMark =
  | {
      readonly kind: "formula";
      readonly column: number;
      readonly saved: "value" | "error" | "missing";
      readonly value: string;
    }
  | { readonly kind: "error"; readonly column: number }
  | { readonly kind: "digits"; readonly column: number }
  | {
      readonly kind: "precision";
      readonly column: number;
      readonly short: string;
    }
  | {
      readonly kind: "date";
      readonly column: number;
      readonly stored: string;
      readonly read: boolean;
      readonly partial: boolean;
    };

export interface ImportWorkbookRow extends ImportTextRow {
  readonly marks: readonly ImportWorkbookMark[];
}

export interface ImportWorkbookSelection {
  readonly sheet: number;
}

export interface ImportWorkbookOptions extends ImportWorkbookSelection {
  readonly headerRow: number;
  readonly findingHeader?: boolean | undefined;
}

export type ImportWorkbookSummary = ImportSheetSummary;

export type ImportWorkbookGroup =
  | { readonly kind: "rows"; readonly rows: readonly ImportWorkbookRow[] }
  | { readonly kind: "end"; readonly text: ImportWorkbookSummary };
