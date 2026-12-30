# Import text reader

`@asym/lib/import/text` reads a CSV, TSV or TXT file and turns it into a reviewed
plan. It is the one shared text reader for imports (issue #2347, Phase 30
decision 45). It is pure: it has no storage, database, network or clock, and it
names no profile. The caller supplies the bytes, the profile and the revisions,
and stores the plan. The bytes come as one array, or in parts for a file too
large to hold in memory (#3649). One parser reads both. A workbook has its own
[XLSX reader](xlsx-reader.md), which gives rows in the same way.

## Functions

| Function                                    | Result                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| `proposeSeparator(source, options)`         | A comma, semicolon or tab, or `null` when the person must choose         |
| `proposeSeparatorInParts(source, options)`  | The same, from parts                                                     |
| `readFirstRows(source, options, profile)`   | The first 10 nonblank rows, so the person can choose the header row      |
| `readText(source, options, profile)`        | The columns and nonblank data rows, with the profile they were read with |
| `readTextInParts(source, options, profile)` | The same rows in small groups, then the columns and the row count        |
| `buildPlan(text, review)`                   | A frozen plan, version 1                                                 |
| `planInParts(read, review)`                 | A frozen plan, version 2, and its rows in groups                         |
| `assertPlanCurrent(plan, currentInputs)`    | The plan of either version, or `review_stale`                            |

Each returns `{ ok: true, value }` or `{ ok: false, code }`, and
`readTextInParts` yields them. Callers map a code to HTTP and to words.

- `sourceRef` and `sourceDigest` are opaque. The module stores them as given and
  never checks them. Only the digest decides whether a plan is current, so a
  second upload of the same bytes does not make a plan stale.
- The separator proposal looks at the first 64 KiB only. It never decides: `readText`
  needs the confirmed separator. A TXT file always gives `null`.
- `readFirstRows` keeps up to ten nonblank rows. It stops sooner when it
  reaches the requested header. Each row has its own byte limit. The decoded
  text kept for the ten rows together is bounded by ten times that limit, or
  ten times `maxColumns` times `maxCellBytes` when there is no row limit.
  The preview scans at most the sealed file size and discards blank records as
  they arrive. For an input stream without a known size it stops after a row's
  worth of decoded text without a complete nonblank row, plus one block. A
  stream without either limit keeps the original one-block preview.
- Row and column numbers start at 1. A row number counts every record in the
  file, blank lines included; a quoted line break does not start a new record.

## Reading in parts

`readTextInParts` takes `parts`, an `AsyncIterable<Uint8Array>`, in place of
`bytes`. A part may have any size and may end anywhere, also inside a quoted
cell, a line break, a character or a byte order mark. It yields:

1. `{ kind: "rows", rows }`: the next rows, in file order, each with its row
   number. A group is never empty. The groups are the same for every part size,
   but their size follows the text, so the caller makes its own batches.
2. `{ kind: "end", text }`, once, last: what `readText` returns, with `rowCount`
   in place of `rows`. Only now is it known which columns are empty.

A refusal is the last thing it yields, and earlier groups may have come before
it. So rows are complete only after `end`, and a caller must not use staged rows
before that.

The reader asks for the next part only when the caller asks for more. It stops
at the first fault. It closes the source when it stops, and when the caller
leaves the loop or throws. A source that fails passes its own error on. Read it
with `for await`. A caller that calls `next()` itself must call `return()` when
it stops, also after a refusal.

A file with more than one fault can get a different code from each function.
`readTextInParts` reads 64 KiB at a time and stops at the first block in which it
finds a fault. Within one block it gives `encoding_unknown` first, then a limit,
then `columns_unresolved`. `readText` uses the same order for the whole file.

`buildPlan` takes the whole text from `readText`. `planInParts` makes the plan of
a file that is read in parts: see "Plan, version 2".

## Limits

Every limit is a field of the caller's profile: `maxRows`, `maxSlots`,
`maxCellBytes`, `maxColumns` and, when the profile has it, `maxRowBytes`. There is no default profile and no shared
limit. A limit that is not a positive whole number throws a `TypeError`, because
it is a fault in the caller and not in the file.

| Limit          | What counts                                                                                |
| -------------- | ------------------------------------------------------------------------------------------ |
| `maxRows`      | Nonblank rows below the header row, before exclusions                                      |
| `maxSlots`     | Every cell in the file, with the header row, rows above it and cells left explicitly empty |
| `maxCellBytes` | The decoded cell in UTF-8 bytes                                                            |
| `maxColumns`   | The cells in any one record                                                                |
| `maxRowBytes`  | All decoded cells of any one record together in UTF-8 bytes, the header row included       |

Before staff choose a header, the first pass asks for `headerRow: "discover"`.
This allows up to ten extra nonblank rows, one for each possible header.
The summary counts all nonblank rows and retains the profile's original bounds.
With `headerRow: 0` there is no header, so every nonblank row counts toward the limit.
A header that leaves more than `maxRows` below it is refused. If this leaves
no usable header, the file is over the limit. The chosen header's stored count
then replaces the total, followed by the plan's count after the check. All byte,
cell, slot and column limits apply throughout.

Each limit applies while the text is still arriving, so a cell or a row that
never ends is refused and does not fill the memory. `readTextInParts` holds one
block of 64 KiB, the rows of that block and the row it is in. That row can be as
large as the profile allows: `maxRowBytes`, or without that limit `maxColumns`
cells of `maxCellBytes` each.

The file's own size limit is part of the [import profile](import-profiles.md) and
is checked before the bytes reach the reader: 2 GB for a staff import.
`readText` holds the whole file and all its rows in memory, so a caller reads a
large file with `readTextInParts`.

## Codes

| Code                 | Meaning                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `encoding_unknown`   | Not UTF-8, not UTF-16 with a byte order mark, and not a valid Windows-1252 file that the person chose      |
| `rows_exceeded`      | More rows than the profile allows                                                                          |
| `slots_exceeded`     | More cells than the profile allows                                                                         |
| `cell_exceeded`      | A cell is larger than the profile allows                                                                   |
| `columns_exceeded`   | A record has more cells than the profile allows                                                            |
| `row_exceeded`       | All cells of a record together are larger than the profile allows                                          |
| `columns_unresolved` | The header row is missing, blank or has a broken quote, or a column with data has no single valid decision |
| `review_stale`       | The plan no longer matches its inputs, or an exclusion names a row that is not in this reading             |

## Plan

The plan records `schemaVersion`, `parserVersion`, `sourceRef`, `sourceDigest`,
`encoding`, `separator`, `headerRow`, the whole target profile, the mapping and
its version, `excludedRows`, the catalog and policy revisions, and `rows`. The
rows are the selection. The same inputs always serialize to the same bytes.
Phase 30 owns the schema and extends it through `schemaVersion`.

A row is `proposed` with its effects, or `needs_correction` with its problems and
no effects:

- `conflicting_value`: two columns give one single-value field different values, or
  read the same text as different dates or with different countries.
- `extra_cell`: the row has data beyond the last header column.
- `merged_cell`: one email or phone cell holds more than one address or number.
  For a phone, that is two or more parts of at least seven digits, or one run of
  more than 19 digits. Two short numbers with only a space between them look like
  one number and are not caught. This is not about merged worksheet ranges.
- `malformed_quote`: a quote never closes, text follows a closing quote, or a
  space stands before the opening quote. When a quote never closes, the rest of
  the file is read as that one cell, and the problem's `value` holds it.

A row with fewer cells than the header is accepted, and its missing cells count
as blank.

Values are kept as typed. Nothing is trimmed, split, filled down or completed.
Version 2 adds the reading of a date beside the typed value: see "How a cell is
read".
A warning does not stop a row: `scientific_notation`, `decimal_whole_number`
(such as `94105.0`) and `shorter_than_column` (a digits-only phone or postal
value shorter than the longest value in its column, excluded rows included).

Version 1 gives a meaning to three field kinds: `email`, `phone` and
`postal_code`. Any other kind is plain text there.

## Plan, version 2

The staff People import uses version 2 (#2557). It has every field of version 1
except `rows`, and adds `requiredFields` and `rowCount`. The caller stores the
rows apart, because a large file has more rows than one plan can hold.
`excludedRows` is always empty until rows can be left out (#2567).

The rows can come from this reader or from the [XLSX reader](xlsx-reader.md) (#2564).
`parserVersion` names the one that read them. For a workbook the review also names the
`sheet`, by place and name. It is part of the inputs, so the plan is out of date when
another sheet is chosen.

`planInParts` takes a function that starts a reading, and calls it twice: first
to count the rows and to find the longest value of each column, then to plan the
rows. The plan is known after the first reading. `rows()` makes the second one
and gives groups of rows. When that reading ends with other columns or another
row count than the first, the last group is `review_stale`, and the caller must
not use the rows.

A row is planned as in version 1, with one more problem:

- `missing_value`: every column of a required field is blank. `column` is the
  first of those columns.

A required field that no column gives is `columns_unresolved`. So is a matched
column that still needs a date format or a country.

## How a cell is read

`@asym/lib/import/cells` decides how a cell becomes text, a blank, a date or
nothing (#2559). `planInParts` asks it for every cell. People import uses it, and
Gift files and Switch call it the same way. It is pure, and it is the only place
with such rules: `tests/unit/acceptance/issue-2559/static.acceptance.test.ts`
refuses a second one in any import module. The bank statement reader is a named
exception, because the money modules own its rules.

A decision for a column can hold `rules`. They are part of the plan's inputs, so a
plan is out of date when one of them changes. A plan without rules has the same
inputs as before. People import also stores `CELL_RULES_VERSION` with each plan. A
stored plan with another version, or with none, has to be checked again, and a
decision about a row with a date or a country is asked again. Raise the version
with every change of a rule: a test compares it with a digest of the files.

| Rule          | Kind of field | Effect                                                                                         |
| ------------- | ------------- | ---------------------------------------------------------------------------------------------- |
| `dateFormat`  | `date`        | Reads the cell as a date and adds it to the effect as `date`, next to the typed value          |
| `country`     | `phone`       | Is added to the effect of a number without `+`. The owner of phones uses it. The cell stays    |
| `blankTokens` | every kind    | A cell that is one of these, trimmed and without regard to case, is blank before anything else |
| `override`    | every kind    | The reason, person and time of whoever said that a doubtful column holds something else        |

**Dates.** The formats are year first, day first, month first and the month as a
word. The module proposes a format only when it reads every readable cell of the
column and no cell reads differently in another format. Otherwise the person
chooses, and until then the column is not planned. The example is a real cell that
differs between the formats, and each format says how many dates it can't read. A
two-digit year, a day that doesn't exist and a date without a day or a month are
never completed: they are `date_not_read` or `partial_date`. A time after the date
must be a real time. A date with a time zone is read as written when its time is
exactly midnight. At any other time the day depends on the place, so it is
`date_with_zone`.

**IDs.** A field of the kind `source_id`, or before the match a header from a short
list, is an ID column. `scientific_id` is an ID that a spreadsheet program wrote as
`1.23E+05`: it has a sign in its exponent or a decimal part, so `12E4` stays an ID.
`lost_zeros` is an ID shorter than the others of its column when the column proves
that its IDs have leading zeros and one length. An Excel number format that adds
leading zeros is evidence for that cell alone. The ID is refused even without
another example. A postal code keeps its stored value and gets a warning.
`decimal_id` is every ID of a column in which each one ends in `.0`; one other ID is
enough to leave them alone, because `1001.0` and `1001.1` can be household numbers.
`unusable_id` is an ID with more than 200 characters or with a control character. A
source record binding refuses the same IDs. A phone or a postal code in scientific
notation is `scientific_number`.
The report names up to five rows and the count.

**Refused columns.** `refusedColumns` judges the header row together with the rows
above it (at most `HEADER_ROWS_OFFERED`) and gives the refused kind of each column: a
Social Security number, a Social Insurance Number, a card number, a card security code,
a bank account or a passport number. The reader puts it on the column, and the plan and
the Columns step use that answer. A column is refused for one of three reasons:

- `name`: its own heading names such a number. A heading is read in full.
- `above`: such a name stands straight above it, in a row with two filled cells or more.
  With one filled cell the row is a title.
- `around`: its heading is bare, and a name stands in the header row or in a row above.
  Bare are a blank, `Number`, `#`, `last 4` and a heading with five digits or more: they
  take the kind of any refused name, or a bank account for a bank word. `Account number`
  and `RT #` take a bank account only. `CID`, `CVD`, `Card code` and `Verification code`
  take a card security code beside the name of a card, a brand or `Credit card`. Alone,
  each of these is free.

A refused column matches no field. Nobody can change that, also not with a reason. The
Columns step lists it with its reason and its next step, also when it holds nothing. A
blank heading without a value below it is not refused for what stands around it. A cell
above that is longer than 500 characters is not read as a name.

**Doubtful columns.** A cell that holds a card number (14 to 19 digits, an issuer's
prefix and length, a right check digit), also beside other digits or with other
separators, or a Social Security number puts its column in doubt. Such a number is
written 3-2-4 with dashes, single spaces or both, or as nine digits straight after `SSN`
or `Social Security`. Digits of every script count. One such cell is enough
(`VALUES_THAT_HOLD_A_COLUMN`): one real card number in a column of notes does the damage,
and a false match costs a person one sentence. Only a value puts a column in doubt.

The column is planned only after somebody gives a reason. The database writes the
person and the time of that reason, and a reason that is carried on keeps its first
author. Everybody who may open the plan sees that there is a reason, from whom and
when. The reason itself is only for people who may prepare the import, and not with
Hide values. Owners of a later step that changes a cell (#2567): check a changed
cell again, although its column has a reason.

A matched column that is refused or doubtful when the file is planned gives
`columns_unresolved` with `isProtected`: the rules changed after the columns were confirmed. The person
chooses the row of names again.

**Rows of a file with a protected column.** A refused column, or a doubtful one without a
reason, is protected. No value of it leaves the module: findings hold rows and counts,
and a row that needs fixing shows none of them. The other cells of such a file follow
these rules:

- A row has exactly as many cells as the header row, blank cells included. Any other row
  is `shifted_row` and shows no cell. A row of a workbook ends at its own last cell, so
  one that ends early is first filled with empty cells up to the header row. A row with
  more cells is still `shifted_row`.
- A number that stands in a field for words (`text`, `email`, `yes_no`) means that the
  cells moved: `number_for_word`, and the row shows no cell. A People import reads its
  address, tag, list and Person 2 fields as `text` (`READ_AS` in `column-use.ts`).
  A number is five digits or more without a letter. A date or a part of one, with separators, is not. Three digits
  are enough beside a card security code. Beside a passport number a text such as
  `AB7654321` counts too, and beside a bank account an IBAN does.
- In a row that needs fixing for another reason, such a number is shown only in a phone,
  a postal code or an ID. Household ID is an ID too.
- A row with a misplaced quotation mark shows no cell. No example of a date is shown for
  a file with such a row or with a row of another width.
- The next step of a moved row names the protected columns by heading: take a column out,
  or rename it when only the names around or above it refuse it. With Hide values on it
  gives their numbers.

**The first rows.** `hideLongNumbers` shows each digit of a cell with five digits or more
as a dot. Three digits are enough with a refused name or a bank word in one of these
rows, or with `CID`, `CVD`, `Card code` or `Verification code` beside the name of a card.
Beside the name of a passport a passport number is hidden whole, and beside a bank word
an IBAN is. Nothing else is withheld. A heading with that many digits is not kept: `keptHeadings` gives `null`,
and the column is called by its number. For Excel the read job keeps a digest of
the normalized heading scoped to this upload when the displayed heading could be
a placeholder. Confirmation compares it only to the current allowed field labels.
The digest stays out of the mapping. Worksheet previews keep at most 200 UTF-16
units before an ellipsis and stop before a character that would be split.

These cases stay open:

- a number that moved into a field for numbers (a phone, a postal code, an ID,
  Household ID included) in a row with the right number of cells. In an ID column it is then looked up like a source ID,
  and bound to the person when the row is added
- a moved passport number with letters in other places, or with a space
- a name split over two rows (`Sort` above `Code`)
- names below the chosen row, and a second table further down in the same file: both are
  read as data
- nine digits without separators in a text, unless they follow `SSN` or `Social Security`

One reading of the file collects the findings. The work per cell grows with the
length of that cell only, and the memory per column has a fixed limit.

## Left to the caller

- The size of a part. The reader takes parts of any size, but it holds the part
  that it is reading. A caller gives parts of about 1 MB, and never collects a
  whole file. The File step sends and stores a file in such parts (#2558).
- The release of the download. The reader closes the source when it stops. A
  source that holds a connection or a file handle must let it go in `finally`.
- Whether a row has enough to be useful, such as a name, an email or a phone.
- The age of a plan. The module has no clock.
- Custody and the File safety check. A plan holds values from the file, and a
  problem can hold text from a column that was left out, so a stored plan is as
  private as the file.
