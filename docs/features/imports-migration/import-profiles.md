# Import profiles

`@asym/lib/import/profiles` holds the limits and settings of each kind of import
(issue #2551, Phase 30 decisions 22 and 45), and checks the size of a file before
anything reads it. The [shared text reader](import-text-reader.md) has no limits
of its own. A caller must take the reader's profile from this check, because the
reader cannot tell whether the check has run. A static test in
`tests/unit/acceptance/issue-2551` holds callers to it.

The module is pure. It has no storage, database, network or clock. Four profiles
are registered: `staff-import`, for People imports and Gift files;
`switch-import`, for Switch exports and Switch totals; `bank-statement`, for a
bank statement imported in Accounting (#1086); and `opening-lines`, for opening
balances in Accounting (#3702).

## How a caller asks

1. Name the profile. `importProfiles.current(id)` gives the newest version, for a
   new file. `importProfiles.exact(id, version)` gives one version, for a file
   that was accepted earlier. There is no default and no fallback: an unknown id
   or version throws a `TypeError`.
2. Call `checkImportFile(profile, { type, sizeBytes }, fields)`. The caller
   supplies the target fields, because one profile serves several kinds of file.
3. For each entry inside a ZIP archive under `switch-import`, call
   `checkImportArchiveEntry(profile, { type, compressedBytes, uncompressedBytes }, fields)`
   to hold every entry to the limit for its own type and the archive expansion
   ratio before passing `target` to the text or workbook reader.
4. For Switch totals, call `checkSwitchTotals(profile, running, next)` with the
   Switch's running `{ totalBytes, totalRows }` as input. The check holds no
   state and returns `switch_bytes_limit_exceeded` or
   `switch_rows_limit_exceeded` with guidance to split by record family or year.
5. When a check accepts, pass `target` to `readText`, `readTextInParts`, or the
   workbook reader. Record `profileId` and `profileVersion` with the file, so
   that a later read uses the same version.

`sizeBytes` is the size that [custody](import-file-custody.md) measured, never the size that the browser
states. Run the check before a separator proposal too: that reads the start of
the file and takes no profile.

| Result                  | Meaning                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ok: true`              | The file is within its limit. `target` is the reader's profile                                             |
| `file_too_large`        | The file is over its limit. `importFileTooLargeText` gives the sentence for the person                     |
| `file_type_not_allowed` | A known file type such as `zip` that this profile does not accept                                          |
| `format_not_readable`   | An XLSX or ZIP file within its limit, under a profile version without the limits to read one, so no target |

A result holds only the profile id and version, the type, sizes, counts, limits
and safe codes, with the target when accepted. No check takes a file name,
header or cell. The caller maps a code to its own outcome.

The size check does not replace the File safety check, and no profile has a
setting that skips it.

## `staff-import`, version 1

| Setting          | Value                            | Source                                                                                    |
| ---------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| CSV and TSV file | 2,000,000,000 bytes each         | Q15 clause 13                                                                             |
| TXT file         | 2,000,000,000 bytes              | Same reader as CSV and TSV                                                                |
| XLSX file        | 50,000,000 bytes                 | Q15 clause 13                                                                             |
| `maxRows`        | 20,000,000                       | Starting value                                                                            |
| `maxSlots`       | 2,000,000,000                    | Starting value                                                                            |
| `maxCellBytes`   | 98,301                           | Excel: 32,767 characters                                                                  |
| `maxColumns`     | 16,384                           | Excel: columns in a sheet                                                                 |
| Chunk            | 100 rows                         | Starting value                                                                            |
| Lease            | 120 seconds                      | Starting value                                                                            |
| Second heavy job | Waits as Waiting to start        | Q15 clause 13 and Q21                                                                     |
| Limit operator   | `phase_30_product_owner`, a role | #2551 asks for a role. Our choice: story 459 gives the Size profile signals to this role. |

GB and MB are decimal, the tighter reading. The reason for each value that Q15
does not set is in the entry itself,
`packages/lib/import/profiles/staff-import.ts`.

**The first rows have a limit of their own.** To offer a choice of header row, the
background read stores what each of the first ten rows would give as headers, at most
4,000,000 bytes for a file (`MAX_HEADER_READS_BYTES`). Columns without a header and
without a value take no part. A sheet with 300 filled columns took about 770,000
bytes, so with ten filled rows the limit is reached at roughly 1,500 columns, well
below `maxColumns`. Such a file is refused with `first_rows_too_large` before anything
is stored. It is a starting value.

The rows, cells, cell size, columns, chunk and lease are not measured. The
specification leaves the chunk and lease to be measured against the Size profile.

## `staff-import`, version 2

| Setting       | Value           | Source         |
| ------------- | --------------- | -------------- |
| `maxRowBytes` | 1,048,576 bytes | Starting value |

The reader holds one whole row in memory. Version 1 limits the cells of a row but
not the row, so one row could take about 1.6 GB. Version 2 adds the limit of the
row, header row included, and changes nothing else (#2558). The limit of 1 MB
for one row is not measured yet. A People import takes and reads no file under
version 1, because that version doesn't limit the row.

## `staff-import`, version 3

Version 3 adds the limits for reading an Excel file (#2564), and changes no other value.

| Setting                              | Value               | Source                               |
| ------------------------------------ | ------------------- | ------------------------------------ |
| `maxExpandedBytes`                   | 1,000,000,000 bytes | Q15 clause 13                        |
| `maxExpansionRatio`                  | 100                 | Q15 clause 13                        |
| `maxMembers`                         | 4,096               | #2087                                |
| `maxHeldBytes`                       | 268,435,456 bytes   | Starting value                       |
| `maxRowBytes`                        | 1,048,576 bytes     | The same as for a text file          |
| `maxXmlDepth`                        | 32                  | Starting value                       |
| `maxXmlAttributes`, `maxXmlPrefixes` | 64 each             | Starting value                       |
| `maxNameLength`, `maxFormatLength`   | 255 each            | Excel: the length of a number format |
| `maxMergedAreas`, `maxFormulaAreas`  | 100,000 each        | Starting value                       |
| `maxFilledSlots`                     | 100,000,000         | Starting value                       |
| `maxTextBytes`                       | 2,000,000,000 bytes | The same as a text file              |

The reason for each value is in the entry itself. A file that was accepted under
version 2 is still read with it. An Excel file needs version 3.

## `switch-import`, version 1

Version 1 registers the Switch Size profile (#2551). Every limit not set by Q15
clause 13 or #2551 takes the value `staff-import` (version 3) uses, as recorded
in `packages/lib/import/profiles/switch-import.ts`.

| Setting                           | Value                            | Source                                       |
| --------------------------------- | -------------------------------- | -------------------------------------------- |
| CSV and TSV file                  | 2,000,000,000 bytes each         | Q15 clause 13 / #2551                        |
| TXT file                          | 2,000,000,000 bytes              | Takes the value `staff-import` uses          |
| XLSX file                         | 50,000,000 bytes                 | Q15 clause 13 / #2551                        |
| ZIP archive file                  | 10,000,000,000 bytes             | Q15 clause 13 / #2551 (per-Switch 10 GB cap) |
| XLSX uncompressed and ratio       | 1,000,000,000 bytes and 100:1    | Q15 clause 13 / #2551                        |
| Other workbook and text bounds    | Same as `staff-import` version 3 | Takes the value `staff-import` uses          |
| ZIP `maxExpandedBytes`            | 10,000,000,000 bytes             | Q15 clause 13 / #2551 (per-Switch 10 GB cap) |
| ZIP `maxExpansionRatio`           | 100                              | Q15 clause 13 / `staff-import` version 3     |
| ZIP `maxMembers`, `maxNameLength` | 4,096 and 255                    | Takes the value `staff-import` uses          |
| ZIP per-entry limits              | Each entry's own `maxFileBytes`  | Q15 clause 13 / #2551                        |
| Switch `maxTotalBytes`            | 10,000,000,000 bytes (10 GB)     | Q15 clause 13 / #2551                        |
| Switch `maxTotalRows`             | 20,000,000 rows                  | Q15 clause 13 / #2551                        |
| Chunk and lease                   | 100 rows and 120 seconds         | Takes the value `staff-import` uses          |
| Second heavy job                  | Waits as Waiting to start        | Q15 clause 13 and Q21                        |
| Limit operator                    | `phase_30_product_owner`, a role | Takes the value `staff-import` uses          |

## `bank-statement`, version 1

| Setting        | Value                            | Source                                      |
| -------------- | -------------------------------- | ------------------------------------------- |
| File           | 15 MiB                           | The private file store's limit              |
| `maxRows`      | 50,000                           | Measured: admitted in 7 to 10 seconds       |
| `maxSlots`     | 2,000,000                        | Forty columns in every row                  |
| `maxCellBytes` | 8,192                            | A description is a line or two              |
| `maxColumns`   | 120                              | Known bank exports have fewer than twenty   |
| Chunk          | 50,000 rows                      | One statement is written in one transaction |
| Limit operator | `phase_20_product_owner`, a role | Accounting is Phase 20                      |

A statement is admitted whole or not at all, inside the person's request. No
worker reads it, so its lease and its second-job setting are used by nothing.

## Changing a limit

Add a new version after the profile's other versions, with the reason, the
evidence and each changed value (`setting`, `from`, `to`). Never edit or remove
an old version: files that were accepted under it are read with it later. The
reviewed pull request records who made and who approved the change.

Each profile stands alone. A change to one never changes another.

## Not here yet

- **XLSX for the other profiles.** Only `staff-import` (version 3) and
  `switch-import` (version 1) have the `workbook` limits.
- **ZIP archive reading itself.** S04 (#2574) adds the shared entry accessor
  over the in-repo ZIP reader and reads Switch archives through `switch-import`.
- **The self-import profile.** #2369 registers its own values here.
