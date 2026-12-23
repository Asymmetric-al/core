# Import text reader

`@asym/lib/import/text` reads a CSV, TSV or TXT file and turns it into a reviewed
plan. It is the one shared text reader for imports (issue #2347, Phase 30
decision 45). It is pure: it has no storage, database, network or clock, and it
names no profile. The caller supplies the bytes, the profile and the revisions,
and stores the plan.

## Functions

| Function                                 | Result                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `proposeSeparator(source, options)`      | A comma, semicolon or tab, or `null` when the person must choose         |
| `readText(source, options, profile)`     | The columns and nonblank data rows, with the profile they were read with |
| `buildPlan(text, review)`                | A frozen plan, version 1                                                 |
| `assertPlanCurrent(plan, currentInputs)` | The plan, or `review_stale`                                              |

Each returns `{ ok: true, value }` or `{ ok: false, code }`. Callers map a code
to HTTP and to words.

- `sourceRef` and `sourceDigest` are opaque. The module stores them as given and
  never checks them. Only the digest decides whether a plan is current, so a
  second upload of the same bytes does not make a plan stale.
- `proposeSeparator` looks at the first 64 KiB. It never decides: `readText`
  needs the confirmed separator. A TXT file always gives `null`.
- Row and column numbers start at 1. A row number counts every record in the
  file, blank lines included; a quoted line break does not start a new record.

## Limits

Every limit is a field of the caller's profile: `maxRows`, `maxSlots`,
`maxCellBytes` and `maxColumns`. There is no default profile and no shared
limit. A limit that is not a positive whole number throws a `TypeError`, because
it is a fault in the caller and not in the file.

| Limit          | What counts                                                                                |
| -------------- | ------------------------------------------------------------------------------------------ |
| `maxRows`      | Nonblank rows below the header row, before exclusions                                      |
| `maxSlots`     | Every cell in the file, with the header row, rows above it and cells left explicitly empty |
| `maxCellBytes` | The decoded cell in UTF-8 bytes                                                            |
| `maxColumns`   | The cells in any one record                                                                |

The file's own size limit is part of the [import profile](import-profiles.md) and
is checked before the bytes reach the reader. It says what may be uploaded: 2 GB
for a staff import.

The reader cannot read every file of that size yet. It holds the whole file in
memory, and the decoded text must fit in one JavaScript string: about 536 million
characters on Node. A longer text throws instead of returning a code. Until the
reader takes a file in parts (#3649), a caller must not read a file above that,
although the profile accepts it.

## Codes

| Code                 | Meaning                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `encoding_unknown`   | Not UTF-8, not UTF-16 with a byte order mark, and not a valid Windows-1252 file that the person chose      |
| `rows_exceeded`      | More rows than the profile allows                                                                          |
| `slots_exceeded`     | More cells than the profile allows                                                                         |
| `cell_exceeded`      | A cell is larger than the profile allows                                                                   |
| `columns_exceeded`   | A record has more cells than the profile allows                                                            |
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

- `conflicting_value`: two columns give one single-value field different values.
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
A warning does not stop a row: `scientific_notation`, `decimal_whole_number`
(such as `94105.0`) and `shorter_than_column` (a digits-only phone or postal
value shorter than the longest value in its column, excluded rows included).

The reader gives a meaning to three field kinds: `email`, `phone` and
`postal_code`. Any other kind is plain text.

## Left to the caller

- Whether a row has enough to be useful, such as a name, an email or a phone.
- The age of a plan. The module has no clock.
- Custody and the File safety check. A plan holds values from the file, and a
  problem can hold text from a column that was left out, so a stored plan is as
  private as the file.
