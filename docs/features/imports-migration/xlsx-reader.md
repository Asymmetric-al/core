# XLSX reader

`@asym/lib/import/xlsx` reads an XLSX workbook for imports (issue #2087, Phase 30
decision 45). It gives rows in the same way as the
[shared text reader](import-text-reader.md), with the same codes where they mean
the same. It is pure: it has no storage, database, network, clock or log, it names
no profile, and it writes nothing to disk. How it was chosen and proved is in the
[qualification record](parser-qualification.md).

Nothing in the product calls it yet. The page is #2564. `checkImportFile` still
answers `format_not_readable` for an XLSX file.

## Functions

| Function                                            | Result                                                                           |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| `readWorkbookSheets(source, profile)`               | The sheets, and the kinds of content that are ignored. Reads no cell             |
| `readFirstWorkbookRows(source, { sheet }, profile)` | The first ten rows of a sheet that hold something, to choose the header row      |
| `readWorkbookInParts(source, options, profile)`     | The rows below `headerRow` of `sheet` in groups, then the columns and the counts |

`source` has `bytes`, or `parts` of any size. `sheet` is the number of the sheet,
from 1, in the order of the workbook.

A sheet has `ordinal`, `name`, `visibility` (`visible`, `hidden` or `very_hidden`)
and `selectable`. A chart sheet is not selectable. A sheet name is a value from the
file: never put it in a log, an error or an event.

`readWorkbookInParts` yields `{ kind: "rows", rows }` groups and then, once, `{ kind:
"end", text }`. A refusal is the last thing it yields. **Rows are valid only after
`end`:** a fault further on in the chosen sheet, or in another sheet, comes after
rows that were already given.

- A row has `ordinal`, Excel's own row number, `cells` and `marks`. A cell that the
  file leaves out is an empty string, so every value keeps its column.
- `text` has the same facts as a text file has, without an encoding and a separator,
  and adds `sheet` and `formulaCells`: the number of formula cells in
  the chosen sheet, the rows above the header included.

## What a cell means

A value is text, exactly as the file has it. Nothing is trimmed, rounded or
calculated.

| In the file                | Value                                                    | Mark                                                      |
| -------------------------- | -------------------------------------------------------- | --------------------------------------------------------- |
| Shared or inline text      | The text. Rich text is joined, phonetic text is left out |                                                           |
| Number                     | The characters in the file, such as `1.23E+17`           |                                                           |
| Number with a date format  | ISO text: `2024-01-31` or `2024-01-31T18:00:00`          | `date`, with the `stored` number and `read: true`         |
| A date that does not exist | The stored number                                        | `date`, with `read: false`                                |
| Time or duration           | The stored number                                        | `date`, with `read: false`                                |
| Boolean                    | `TRUE` or `FALSE`                                        |                                                           |
| Error                      | The error, such as `#N/A`                                | `error`                                                   |
| Formula                    | `=` and the text of the formula. Never calculated        | `formula`, with the saved `value` and what it is: `saved` |
| Covered by a merged cell   | Empty. Only the first cell of the range keeps its value  |                                                           |

- Dates follow the workbook's 1900 or 1904 system. In the 1900 system, day 60
  (29 February 1900) never existed.
- `saved` is `value`, `error` or `missing`. A saved date is ISO text too. A cell that
  shares the formula of another cell can have only `=` as its text, because the file
  stores the formula once.
- `_xHHHH_` escapes are read back to their character.

## Ignored content

These parts are named in `ignored` and never opened: ActiveX controls (`active_x`),
data connections (`connections`), embedded files (`embedded_objects`), links to other
workbooks (`external_links`), pictures and drawings (`pictures`), pivot tables
(`pivot_tables`) and query tables (`query_tables`). No link is ever followed. Hidden
sheets are listed as hidden and can be chosen. Hidden rows and columns are read like
any other, and nothing says that they were hidden.

## Limits

Every limit comes from the caller's profile. Without `workbook`, or with a limit
that is not a positive whole number, the reader throws a `TypeError`.

| Limit                                      | What counts                                                                        | Code                 |
| ------------------------------------------ | ---------------------------------------------------------------------------------- | -------------------- |
| `workbook.maxFileBytes`                    | The bytes of the file, while they arrive                                           | `file_too_large`     |
| `workbook.maxMembers`                      | The files in the archive                                                           | `members_exceeded`   |
| `workbook.maxExpandedBytes`                | The bytes that really come out, over all members                                   | `expansion_exceeded` |
| `workbook.maxExpansionRatio`               | Those bytes divided by the size of the file                                        | `ratio_exceeded`     |
| `workbook.maxHeldBytes`                    | What stays in memory: shared strings, styles, merged ranges and the lists of parts | `tables_exceeded`    |
| `workbook.maxRowBytes`                     | The text of one row, with repeated shared strings counted each time                | `row_exceeded`       |
| `workbook.maxXmlDepth`, `maxXmlAttributes` | Elements inside each other, attributes of one element                              | `xml_unsafe`         |
| `maxRows`                                  | Nonblank rows below the header row                                                 | `rows_exceeded`      |
| `maxSlots`                                 | Every cell that the file writes, **in all worksheets**, also an empty one          | `slots_exceeded`     |
| `maxCellBytes`                             | One cell, shared string or formula in UTF-8 bytes                                  | `cell_exceeded`      |
| `maxColumns`                               | The column number of a cell                                                        | `columns_exceeded`   |

The shared strings are one table in memory. When it does not fit in `maxHeldBytes`,
the file is refused. It is never cut and never goes to disk.

No profile has these workbook limits yet. #2564 registers them for `staff-import`.

## Refusals

The whole archive is checked before any XML is read: its layout, every size and
checksum, and the limits. Where #2087 does not ask for a refusal, we refuse because
Excel does not write such a file, and two programs could read it differently.

| Case                                                                          | Code                        | #2087 asks for it |
| ----------------------------------------------------------------------------- | --------------------------- | ----------------- |
| Text, another archive, a document of another program                          | `not_a_workbook`            | Yes               |
| XLS, or a workbook with a password                                            | `workbook_old_or_encrypted` | Yes               |
| XLSB                                                                          | `workbook_binary`           | Yes               |
| XLSM, a macro sheet, or a hidden `vbaProject.bin`                             | `workbook_macros`           | Yes               |
| Strict Open XML                                                               | `workbook_strict`           | Yes               |
| Encrypted member, ZIP64, several disks, a method other than stored or deflate | `archive_unsupported`       | Yes               |
| Two names that are equal without regard to case or Unicode form               | `archive_unsafe`            | Yes               |
| A name with `..`, a leading `/`, a backslash or a drive letter                | `archive_unsafe`            | Yes               |
| A name with `.`, an empty segment, a control character, or not UTF-8          | `archive_unsafe`            | Our choice        |
| Members that overlap                                                          | `archive_unsafe`            | Our choice        |
| A symbolic link or a device                                                   | `archive_unsafe`            | Our choice        |
| A wrong size or checksum, in a header or in a data descriptor                 | `archive_damaged`           | Yes               |
| A local header that differs from the directory                                | `archive_damaged`           | Our choice        |
| Foreign bytes before, between or after members, a second directory, a comment | `archive_damaged`           | Our choice        |
| A file that is cut off                                                        | `archive_damaged`           | Our choice        |
| A DTD, and with it every entity of the file's own                             | `xml_unsafe`                | Yes               |
| An entity outside the five of XML                                             | `workbook_damaged`          | Yes               |
| XML that is not well formed                                                   | `workbook_damaged`          | Our choice        |
| Text other than UTF-8 or UTF-16, or that differs from what the XML declares   | `encoding_unknown`          | Our choice        |
| `_x0000_` or half of a surrogate pair                                         | `encoding_unknown`          | Our choice        |
| A sheet outside the archive                                                   | `workbook_damaged`          | Yes               |
| A part that is missing, or two sheets that are one part                       | `workbook_damaged`          | Our choice        |
| Cells or rows twice or out of order, an unknown type or style                 | `workbook_damaged`          | Our choice        |
| Merged ranges that overlap                                                    | `workbook_damaged`          | Our choice        |
| A sheet number that the workbook does not have, or a chart sheet              | `sheet_unknown`             | Yes               |
| A header row that is missing or blank                                         | `columns_unresolved`        | Same as text      |

An archive inside the archive is **not** refused. Excel stores an embedded workbook
that way. It is named as `embedded_objects` and never opened, but its bytes count
towards the limits.

An error holds only its code: no name, no value and no place in the file.

## Memory

- The compressed file is held whole, up to `maxFileBytes`. The directory of a ZIP file
  is at its end, and custody gives the bytes only from the start.
- No expanded member and no sheet is ever held. The reader expands and parses blocks,
  and holds the rows of one group.
- The tables above are held, up to `maxHeldBytes`.

Measured figures are in the [qualification record](parser-qualification.md#xlsx-reader).

The reader asks for the next block only when the caller asks for more. A caller stops
it by leaving the `for await` loop. A source that fails passes its own error on.

## Left to the caller

- Custody and the File safety check, before the reader.
- The words for each code, and telling the person about ignored content, hidden sheets,
  formulas and dates that could not be read.
- A plan. `planInParts` takes only a text reading today.
- An `AbortSignal`, and running outside a request (R13-b).
