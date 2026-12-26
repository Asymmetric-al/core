# XLSX reader

`@asym/lib/import/xlsx` reads an XLSX workbook for imports (issue #2087, Phase 30
decision 45). It gives rows in the same way as the
[shared text reader](import-text-reader.md), with the same codes where they mean
the same. It is pure: it has no storage, database, network, clock or log, it names
no profile, and it writes nothing to disk. A static check and a test that watches `fs` and
network connections guard this; the static check does not find a name that is put together
while the code runs. How it was chosen and proved is in the
[qualification record](parser-qualification.md).

The People import calls it for an Excel file (#2564), in the job that reads the file
and in the job that checks the rows. Both reach it through one dynamic `import()` in
`packages/api/src/admin/imports-migration/import-workbook.ts`, so a CSV, TSV or text file
never loads it. No request opens an Excel file.

## Functions

| Function                                            | Result                                                                           |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| `readWorkbookSheets(source, profile)`               | The sheets, and the kinds of content that are ignored. Reads no cell             |
| `readFirstWorkbookRows(source, { sheet }, profile)` | The first ten rows of a sheet that hold something, to choose the header row      |
| `readWorkbookInParts(source, options, profile)`     | The rows below `headerRow` of `sheet` in groups, then the columns and the counts |

`source` has `bytes`, or `parts` of any size. `sheet` is the number of the sheet,
from 1, in the order of the workbook. An optional `source.checkpoint` can stop the read
by rejecting between input parts, archive chunks, XML blocks or row groups. This also
applies when the reader checks the sheets outside the selection.

A sheet has `ordinal`, `name`, `visibility` (`visible`, `hidden` or `very_hidden`)
and `selectable`. A chart sheet is not selectable. A sheet name is a value from the
file: never put it in a log, an error or an event.

`readWorkbookInParts` yields `{ kind: "rows", rows }` groups and then, once, `{ kind:
"end", text }`. A refusal is the last thing it yields. **Rows are valid only after
`end`:** a fault further on in the chosen sheet, or in another sheet, comes after
rows that were already given.

- A row has `ordinal`, Excel's own row number, `cells` and `marks`. A cell that the
  file leaves out is an empty string, so every value keeps its column. A row ends at its
  own last cell that is not empty, so it can be shorter than the header, as in a text
  file.
- `text` has the same facts as a text file has, without an encoding and a separator,
  and adds `sheet` and `formulaCells`: the number of formula cells in
  the chosen sheet, the rows above the header included.

## What a cell means

A value is text. Except for a date and a formula it is exactly what the file has.
Nothing is trimmed, rounded or calculated.

| In the file                                 | Value                                                                                                                                                        | Mark                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Shared or inline text                       | The text. Rich text is joined, phonetic text is left out. An inline cell with a plain value too gives its inline text; with only a plain value it gives that |                                                                                                   |
| Number                                      | The characters in the file, such as `1.23E+17`                                                                                                               |                                                                                                   |
| Number with more digits than a person typed | The characters in the file, such as `19.989999999999998`                                                                                                     | `precision`, with the `short` text `19.99`, see below                                             |
| Number with a date format                   | ISO text: `2024-01-31` or `2024-01-31T18:00:00`                                                                                                              | `date`, with the `stored` number, `read: true` and `partial`, see below                           |
| Date as text (type `d`)                     | The text in the file, such as `2024-01-31T07:00:00.000Z`                                                                                                     |                                                                                                   |
| A date that does not exist                  | The stored number                                                                                                                                            | `date`, with `read: false`                                                                        |
| Time or duration                            | The stored number                                                                                                                                            | `date`, with `read: false` and `partial: true`                                                    |
| Number whose format changes its digits      | The characters in the file                                                                                                                                   | `digits`, see below                                                                               |
| Boolean                                     | `TRUE` or `FALSE`                                                                                                                                            |                                                                                                   |
| Error                                       | The error, such as `#N/A`                                                                                                                                    | `error`                                                                                           |
| Formula                                     | `=` and the text of the formula. Never calculated                                                                                                            | `formula`, with the saved `value` and what it is: `saved`. A saved number also gets its own marks |
| Calculated by the formula of another cell   | `=`. The file has no formula text for it                                                                                                                     | `formula`, as above                                                                               |
| Covered by a merged cell                    | Empty. Only the first cell of the range keeps its value                                                                                                      |                                                                                                   |

- Dates follow the workbook's 1900 or 1904 system. In the 1900 system, day 60
  (29 February 1900) never existed.
- `saved` is `value`, `error` or `missing`. A saved date is ISO text too, and its `date`
  mark has the stored number. A cell that shares the formula of another cell can have only
  `=` as its text, because the file stores the formula once.
- An array formula or a data table is stored in one cell and fills an area. **Every
  cell of that area that the file writes is marked as a formula**, also an empty one, and
  counts in `formulaCells`. An area without a valid range, or one that does not hold its
  own cell, is refused.
- `_xHHHH_` escapes are read back to their character, in each text element by itself. When
  `_x00` ends one run of rich text and `41_` starts the next, they stay as they are.
- Where a file offers a choice of forms (`mc:AlternateContent`), the reader takes the form
  for programs that know no extension (`mc:Fallback`) and leaves the others out.

### Dates that show only a part

`partial` is `true` when the number format does not show a day, a month and a year. With
`mmm yyyy` a person sees "Mar 2024", and the value is `2024-03-01`, because the file has a
whole day. **A partial date is never made into a whole one** (#2559), so whoever uses the
value must look at `partial`.

A format can have sections for different values. If one of them shows a part of a date, only
a time, or a number, the mark is partial: `hh:mm:ss;yyyy-mm-dd` and `0;yyyy-mm-dd`. A section
that shows only text or nothing does not count, so `yyyy-mm-dd;@` is a whole date.

The built-in formats 27 to 36 and 50 to 58 belong to East Asian Excel, and 71 to 81 to Thai
Excel. What some of them show depends on the language of the program, and the file does not
name it. So every date among them is called partial, except 30, 31, 71, 72, 77 and 81, which
show a whole date everywhere. A format of only the Japanese `aaaa` or `[$-411]e` gives a
plain number without a mark.

### Numbers with more digits than a person typed

A program that writes `19.989999999999998` holds the same number as for `19.99`. The value
stays as it is in the file. The cell gets the mark `precision` when the file has more than
15 significant digits and a text of at most 15 is exactly the same number to a computer.
`short` is that text. `12345678901234567890.10` gets no mark, because no shorter text is the
same number: its last digits are already uncertain in the file.

### Digits that a person sees otherwise

Excel shows the stored `2134` as `02134` when the cell has the format `00000`. The value
stays `2134`, as the file has it. The cell gets the mark `digits`, so that the page can
say that the person saw something else. A formula cell gets it for its saved value.

The row also lists `paddedColumns` when the applicable positive or zero section
requires more integer zeros than the stored number has digits. This narrower check
covers nonnegative whole numbers. A condition comparing safe integers selects
the width for that value. For example, `[<=99999]00000;00000-0000` requires five
digits through 99999 and nine above it. The reader detects lost zeros on
`1234` and `100000`, but accepts `12345`. When a comparison is uncertain,
the reader checks every section that could still apply. For example, `1234`
cannot reach the first section of `[>=10000]0;[>1.5]00000;00000`. Both
remaining sections require five digits, so the reader reports the lost zero.
Percentages, fractions, scaling, scientific formats, formulas and text cells are
excluded. The shared cell rules refuse an ID with detected padding and warn
about a postal code. The reader counts the list of comparisons and each rule
against the workbook's memory limit. It keeps no copy of the format string.

A cell is marked when its number format has one of these:

- More zeros before the decimal point than the number has digits: `00000` on `2134`,
  not on `12345`. A single zero, as in `0.00`, never counts.
- Other characters between the digits, such as `000-00-0000`, or a fraction, `# ?/?` or
  `# ?/4`. A comma, a point, a space and an apostrophe group digits and do not count. A
  comma that is written as text (`\,`) groups only when exactly three digit places follow
  the last one, as in the Indian `##\,##\,##0`.
- A percent sign: `0.5` is shown as `50%`.

`#,##0.00`, `0.00`, currency and accounting formats give no mark.

The broader `digits` mark looks at every section, including the one for negative numbers. So
`[<=99999]00000;00000-0000` marks a five-digit code that looks the same. It does **not**
find:

- Rounding: `0` shows `5.7` as `6`, and `0.00E+00` shows `123456` as `1.23E+05`.
- Scaling by a comma at the end: `0,` shows `1234` as `1`.
- Text around the digits, such as `"+44 "0`, or a format that hides the number.
- Separators that the format leaves out, or a column that is too narrow.
- Formats that only a Thai Excel numbers itself, except percent and fractions.

## Ignored content

These parts are named in `ignored` and never opened:

| Kind               | What is left out                                                        |
| ------------------ | ----------------------------------------------------------------------- |
| `active_x`         | ActiveX and form controls                                               |
| `charts`           | Charts                                                                  |
| `connections`      | Data connections                                                        |
| `embedded_objects` | Embedded files, also an embedded workbook with macros or in binary form |
| `external_links`   | Links to other workbooks                                                |
| `notes`            | Notes and comments on cells                                             |
| `pictures`         | Pictures. Only an image file counts, not an empty drawing or a shape    |
| `pivot_tables`     | Pivot tables                                                            |
| `query_tables`     | Query tables                                                            |

Shapes and text boxes are left out too, and nothing names them. No link is ever followed.
Hidden sheets are listed as hidden and can be chosen. Hidden rows and columns are read like
any other, and nothing says that they were hidden.

## Limits

Every limit comes from the caller's profile. Without `workbook`, or with a limit
that is not a positive whole number, the reader throws a `TypeError`.

| Limit                                      | What counts                                                                                                                                                  | Code                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `workbook.maxFileBytes`                    | The bytes of the file, while they arrive                                                                                                                     | `file_too_large`     |
| `workbook.maxMembers`                      | The files in the archive                                                                                                                                     | `members_exceeded`   |
| `workbook.maxExpandedBytes`                | The bytes that really come out, over all members                                                                                                             | `expansion_exceeded` |
| `workbook.maxExpansionRatio`               | Those bytes divided by the size of the file                                                                                                                  | `ratio_exceeded`     |
| `workbook.maxHeldBytes`                    | What stays in memory: shared strings, styles, merged ranges and the lists of parts                                                                           | `tables_exceeded`    |
| `workbook.maxRowBytes`                     | The text of one row, with repeated shared strings counted each time. The text in its marks counts too, such as the stored number of a date                   | `row_exceeded`       |
| `workbook.maxXmlDepth`, `maxXmlAttributes` | Elements inside each other, attributes of one element                                                                                                        | `xml_unsafe`         |
| `workbook.maxXmlPrefixes`                  | Namespace prefixes that are known at one place                                                                                                               | `xml_unsafe`         |
| `workbook.maxNameLength`                   | The length of a content type, a relationship, the name of a part, an attribute or a namespace. A longer name of a file in the archive gives `archive_unsafe` | `xml_unsafe`         |
| `workbook.maxFormatLength`                 | The length of a number format                                                                                                                                | `xml_unsafe`         |
| `workbook.maxMergedAreas`                  | Merged ranges of the chosen sheet                                                                                                                            | `tables_exceeded`    |
| `workbook.maxFormulaAreas`                 | Areas of array formulas and data tables of more than one cell, in all worksheets                                                                             | `tables_exceeded`    |
| `workbook.maxFilledSlots`                  | Empty cells that the reader adds in the gaps before the last cell of a row                                                                                   | `slots_exceeded`     |
| `workbook.maxTextBytes`                    | All text of the chosen sheet and of its marks, with repeated shared strings counted each time, also in blank rows                                            | `text_exceeded`      |
| `maxRows`                                  | Nonblank rows below the header row                                                                                                                           | `rows_exceeded`      |
| `maxSlots`                                 | Every cell that the file writes, **in all worksheets**, also an empty one                                                                                    | `slots_exceeded`     |
| `maxCellBytes`                             | One cell, shared string or formula in UTF-8 bytes                                                                                                            | `cell_exceeded`      |
| `maxColumns`                               | The column number of a cell                                                                                                                                  | `columns_exceeded`   |

- Excel allows 255 characters in a number format. Set `maxFormatLength` to at least 255.
  The length here is counted after XML entities are read.
- Set `maxNameLength` to about 255. Real names, types and namespaces are shorter.
- `maxFilledSlots` is apart from `maxSlots`, because #2087 counts only the cells that the
  file writes. **It is a limit that #2087 does not name.** Too low, it refuses ordinary wide
  sheets with gaps: make it at least `maxRows` times the widest header that you want to
  admit. Too high, it costs time: about 0.1 seconds of processor time for a million cells.
- All attributes of one element together, and a comment or another piece of XML that holds
  no value, may be eight times `maxCellBytes` long. Longer gives `xml_unsafe`.
- A row of blanks is dropped. The other rows keep Excel's numbers.

The shared strings are one table in memory. When it does not fit in `maxHeldBytes`,
the file is refused. It is never cut and never goes to disk.

Version 3 of [`staff-import`](import-profiles.md) has these limits, with the reason for
each.

## Refusals

The whole archive is checked before any XML is read: its layout, every size and
checksum, and the limits. Where #2087 does not ask for a refusal, we refuse because
Excel does not write such a file, and two programs could read it differently.

| Case                                                                                                                                                       | Code                        | #2087 asks for it |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------- |
| Text, another archive, a document of another program, also a Word document with macros                                                                     | `not_a_workbook`            | Yes               |
| XLS, or a workbook with a password                                                                                                                         | `workbook_old_or_encrypted` | Yes               |
| XLSB                                                                                                                                                       | `workbook_binary`           | Yes               |
| XLSM, a macro sheet, or a hidden `vbaProject.bin`                                                                                                          | `workbook_macros`           | Yes               |
| Strict Open XML                                                                                                                                            | `workbook_strict`           | Yes               |
| Encrypted member, ZIP64, several disks, a method other than stored or deflate. A ZIP64 field that holds only zeros, as Apple Numbers writes it, is allowed | `archive_unsupported`       | Yes               |
| Two names that are equal without regard to case or Unicode form                                                                                            | `archive_unsafe`            | Yes               |
| A name with `..`, a leading `/`, a backslash or a drive letter                                                                                             | `archive_unsafe`            | Yes               |
| A name with `.`, an empty segment, a control character, or not UTF-8                                                                                       | `archive_unsafe`            | Our choice        |
| Members that overlap                                                                                                                                       | `archive_unsafe`            | Our choice        |
| A symbolic link or a device                                                                                                                                | `archive_unsafe`            | Our choice        |
| A wrong size or checksum, in a header or in a data descriptor                                                                                              | `archive_damaged`           | Yes               |
| A local header that differs from the directory                                                                                                             | `archive_damaged`           | Our choice        |
| Foreign bytes before, between or after members, a second directory, a comment                                                                              | `archive_damaged`           | Our choice        |
| A file that is cut off                                                                                                                                     | `archive_damaged`           | Our choice        |
| A DTD, and with it every entity of the file's own                                                                                                          | `xml_unsafe`                | Yes               |
| An entity outside the five of XML                                                                                                                          | `workbook_damaged`          | Yes               |
| XML that is not well formed                                                                                                                                | `workbook_damaged`          | Our choice        |
| Text other than UTF-8 or UTF-16, or that differs from what the XML declares                                                                                | `encoding_unknown`          | Our choice        |
| `_x0000_` or half of a surrogate pair                                                                                                                      | `encoding_unknown`          | Our choice        |
| A sheet outside the archive. A link that nothing uses never refuses a file                                                                                 | `workbook_damaged`          | Yes               |
| A part that is missing, or two sheets that are one part                                                                                                    | `workbook_damaged`          | Our choice        |
| Cells or rows twice or out of order, an unknown type or style                                                                                              | `workbook_damaged`          | Our choice        |
| A space around a number, or around the number of a shared text                                                                                             | `workbook_damaged`          | Our choice        |
| An element inside a value or a text, or a second `sheetData`                                                                                               | `workbook_damaged`          | Our choice        |
| A ZIP field that gives a member a second, other name                                                                                                       | `archive_unsafe`            | Our choice        |
| Areas of formulas that overlap or have no valid range                                                                                                      | `workbook_damaged`          | Our choice        |
| Merged ranges that overlap                                                                                                                                 | `workbook_damaged`          | Our choice        |
| A sheet number that the workbook does not have, or a chart sheet                                                                                           | `sheet_unknown`             | Yes               |
| A header row that is missing or blank                                                                                                                      | `columns_unresolved`        | Same as text      |

What a file is follows from the files that are really in the archive. A type that
`[Content_Types].xml` only announces counts nothing: SheetJS announces XLSB in every XLSX
file.

An archive inside the archive is **not** refused. Excel stores an embedded workbook
that way. It is named as `embedded_objects` and never opened, but its bytes count
towards the limits.

An error holds only its code: no name, no value and no place in the file.

## Memory

- The compressed file is held whole, up to `maxFileBytes`. The directory of a ZIP file
  is at its end, and custody gives the bytes only from the start.
- The reader expands and parses blocks, and holds the rows of one group. It holds no sheet
  whole.
- The tables above are held, up to `maxHeldBytes`. Every text in them, and every value and
  formula, is a copy: a piece of a block would keep the whole block of 64 KB in memory.
- An open element keeps no attributes.

Measured figures are in the [qualification record](parser-qualification.md#xlsx-reader).

After every 64 KB of XML, and after every group of rows, the reader gives other work in
the process a turn, for stored and compressed members alike. One block still takes
processor time that nothing can interrupt.

The reader asks for the next block only when the caller asks for more. A caller stops
it by leaving the `for await` loop. A source that fails passes its own error on.

## Left to the caller

What the People import does with it (#2564):

- It gives the reader the bytes only after a clean verdict of the File safety check, and
  only when their size and digest are the recorded ones. See
  [file custody](import-file-custody.md).
- It lists the sheets first. When there is more than one, or when the only one is hidden,
  it asks which one to read, and reads no cell before the answer.
- It has the words for each code, and says how many cells hold a formula.
- It fills a row that ends early with empty cells up to the width of the header row,
  before the shared rules see it. So a missing last cell is no shift in a protected
  column. A row with more cells than the header row is still refused there. A row of a text
  file is never filled.
- The plan takes the rows of either reader. `parserVersion` names which one read them.

Not shown to the person yet: ignored content, and the marks `digits` and `precision`.

There is no `AbortSignal`. A caller stops the reader by leaving its loop.
