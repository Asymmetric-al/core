export interface WorkbookColumn {
  readonly header: string;
  readonly width?: number | undefined;
}

export type WorkbookRow = readonly string[];

export interface WorkbookSheet {
  readonly name: string;
  readonly columns: readonly WorkbookColumn[];
  readonly rows: AsyncIterable<WorkbookRow> | Iterable<WorkbookRow>;
}

export type WorkbookWriteErrorCode =
  | "cell_too_long"
  | "columns_exceeded"
  | "rows_exceeded"
  | "sheet_name_refused"
  | "sheet_name_repeated"
  | "text_not_storable"
  | "workbook_too_large";

export interface WorkbookPosition {
  readonly sheet?: number | undefined;
  readonly row?: number | undefined;
  readonly column?: number | undefined;
}

export class WorkbookWriteError extends Error {
  override readonly name = "WorkbookWriteError";
  readonly code: WorkbookWriteErrorCode;
  readonly sheet: number | undefined;
  readonly row: number | undefined;
  readonly column: number | undefined;

  constructor(
    code: WorkbookWriteErrorCode,
    { sheet, row, column }: WorkbookPosition = {},
  ) {
    const place = Object.entries({ sheet, row, column })
      .filter(([, number]) => number !== undefined)
      .map(([part, number]) => ` ${part} ${number}`)
      .join(",");

    super(place === "" ? code : `${code} at${place}`);
    this.code = code;
    this.sheet = sheet;
    this.row = row;
    this.column = column;
  }
}
