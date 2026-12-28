# XLSX writer

`@asym/lib/xlsx` writes a workbook as a stream of bytes (issue #2550, Phase 30
decisions 22 and 23). It is the one writer for Import templates and spreadsheet
downloads. It runs only on the server. It has no storage, network, clock or log,
and it never opens a file. How it was chosen and proved is in the
[qualification record](parser-qualification.md).

## Use

```ts
const body = writeWorkbook([
  {
    name: "People",
    columns: [{ header: "Source ID", width: 14 }, { header: "Date" }],
    rows,
  },
]);
```

`rows` is an `AsyncIterable` or `Iterable` of string arrays. A template passes
`[]`. The result is a `ReadableStream` that a `Response` can take as its body.
Sheets are written one after the other. A column without a `width` is 20
characters wide. There is no option for a cell type, a number format or the
formula protection.

- An empty string, or a row shorter than the header row, leaves the cell blank. A
  blank row keeps its row number.
- Every other value, headers included, is a text cell with the text format (`@`).
- Every column has the text format for its whole length, so a value that someone
  types into an empty row stays text. In Google Sheets this is reported not to hold
  for a value that begins with `=` or `+`: people there have to type an apostrophe
  first. No column style changes that.
- When `startsFormula` from `@asym/lib/csv` says that a value can start a formula,
  its cell gets the `quotePrefix` style. The value itself does not change.
- The workbook states one window and the first sheet is the open one. Microsoft
  documents that Excel cannot print a workbook without `bookViews`.
- The document properties are empty and every ZIP entry has the time 1 January
  1980, so equal input gives equal bytes.

## Exact values

Nothing is trimmed or normalized.

| Character                                                           | In the package                                                  |
| ------------------------------------------------------------------- | --------------------------------------------------------------- |
| `&`, `<`, `>`, `"`                                                  | `&amp;`, `&lt;`, `&gt;`, `&quot;`                               |
| Line feed, tab                                                      | As they are                                                     |
| Carriage return                                                     | `_x000D_`, because an XML reader would turn it into a line feed |
| Other characters XML cannot hold (U+0000 to U+001F, U+FFFE, U+FFFF) | `_xHHHH_`                                                       |
| Text that looks like `_xHHHH_`                                      | `_x005F_xHHHH_`                                                 |
| Half of a surrogate pair                                            | Refused: `text_not_storable`                                    |

The writer does not turn on text wrapping. A spreadsheet can show a value with a
line break on one line until the person wraps the cell. The line break is still
in the value. Excel is documented to show at most 253 line feeds in one cell. The
writer keeps every one and does not refuse more.

## Limits

A value is never cut. The writer throws a `WorkbookWriteError` with a `code` and,
where they apply, the numbers of the `sheet`, `row` and `column`. They start at 1, and the
header row is row 1. The error never holds a value, a header or a sheet name.

| Code                  | Meaning                                                                                                   |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| `cell_too_long`       | More than 32,767 UTF-16 units in one cell                                                                 |
| `text_not_storable`   | Half of a surrogate pair                                                                                  |
| `rows_exceeded`       | More than 1,048,576 rows with the header row                                                              |
| `columns_exceeded`    | More than 16,384 columns, or a row that is wider than the header row                                      |
| `sheet_name_refused`  | Blank, over 31 characters, "History", an apostrophe at either end, or one of `/ \ ? * : [ ]` or a control |
| `sheet_name_repeated` | Two sheets with one name, whatever the case                                                               |
| `workbook_too_large`  | More than plain ZIP can state: over 4,294,967,294 bytes in the file or in one part, or over 65,527 sheets |

`writeWorkbook` checks the sheet names, the columns and the headers before it
returns, so a caller can still answer with an error. No sheets, no columns, or a
width that is not above 0 and at most 255 is a fault in the caller and throws a
`TypeError`. A fault in a row ends the stream with the error. The bytes sent until
then have no ZIP directory, so they are not a valid workbook.

The 1,000,000-row limit for downloads belongs to the caller.

## Streaming

The writer asks for a row only when the reader asks for bytes. It holds about
128 Ki characters of one sheet, or one cell if that is longer. When the reader
stops, the writer ends the source with `return()`. If the source is still working
on a row, it ends after that row, and cancelling waits for it. A source that fails ends the stream with its
own error. A later sheet's source is not touched when an earlier sheet fails.
