# File code qualification

The code that reads and writes import and download files inside Asym (Q11, OpenSpec
task 4.3). None of it sends file content to a service or to an AI. A new reader,
writer or library gets its own section here.

| Code                    | Use                                     | Choice                              | State                                      |
| ----------------------- | --------------------------------------- | ----------------------------------- | ------------------------------------------ |
| `@asym/lib/import/text` | Reads CSV, TSV and TXT                  | Own code                            | In use                                     |
| `@asym/lib/import/xlsx` | Reads XLSX                              | Own ZIP code, `saxes` 6.0.0 for XML | The People import (#2564)                  |
| `@asym/lib/xlsx`        | Writes XLSX for templates and downloads | Own code                            | Two programs still to check, no caller yet |

`packages/lib/import/xlsx` is the one place that may expand an archive or parse XML. A
static check in `tests/unit/acceptance/issue-2087` refuses a second one. Reading a ZIP
file with several exports (#2574) comes later and uses the same code.

## Text reader

In-repo code without a parsing library. The [reader document](import-text-reader.md)
has its rules and limits. Its suites are `tests/unit/acceptance/issue-2083`,
`issue-2551` and `issue-3649`.

## XLSX reader

In-repo code ([document](xlsx-reader.md)) over Node's `zlib`, with one library for the
XML. #2087 approved this choice, and its amendment of 5 November 2026 records it as an
engineering choice under Q11.

| Dependency       | Licence | Use                                    | Why this one                                                           |
| ---------------- | ------- | -------------------------------------- | ---------------------------------------------------------------------- |
| `saxes` 6.0.0    | ISC     | XML events, one block at a time        | Strict, streams, no network code, and already in the lockfile by jsdom |
| `xmlchars` 2.2.0 | MIT     | The character classes that saxes needs | Comes with saxes                                                       |
| Node 24 `zlib`   | Node    | `createInflateRaw` and `crc32`         | No new dependency                                                      |

`saxes` is pinned to exactly 6.0.0, in `packages/lib` only. A full XLSX library was not
taken: its formula, link and entity code would all need a check of its own.

**saxes gets no more fixes.** Its repository is archived on GitHub, and 6.0.0 is from 7
November 2021. On 25 December 2026 neither GitHub's advisory database nor OSV had an
advisory for it or for `xmlchars`. If a fault is found, we carry the fix ourselves or change the
parser. Only `packages/lib/import/xlsx/xml.ts` imports it.

### What we changed around saxes

- **Entities.** The parser looks a name up in a plain object, so `&constructor;` and
  `&toString;` found a function of JavaScript instead of an error. The reader gives it a
  table without a prototype that holds only the five names of XML.
- **DTD.** saxes reads over a DTD. The reader refuses the file at the first one.
- **Namespaces.** The reader resolves prefixes itself. With the parser's own option the
  same 100 MB took 17.3 seconds instead of 7.6.
- **Long tokens.** saxes collects a comment, a name or an attribute without a limit. The
  reader stops when too much text comes without an event, and limits the length of an
  attribute's name and of all attributes of one element.
- **Memory.** saxes gives pieces of its block, and a piece keeps the whole block alive. It
  also keeps the attributes of every open element. The reader copies what it keeps and drops
  the attributes once the element is open.

### Proof

- `tests/unit/acceptance/issue-2087`: archives with a lie in each field, every limit at the
  limit and one above, the meaning of cells, parts of 1, 7 and 65,536 bytes, and 6,000
  damaged files. A damaged archive gave the rows of the whole one or a refusal, never
  other rows.
- Every value that `@asym/lib/xlsx` writes comes back, character for character.
- **Files as other programs write them.** On 25 December 2026 the reader read 15 workbooks
  that SheetJS 0.18.5, ExcelJS 4.4.0, openpyxl 3.1.5 and XlsxWriter 3.3.7 wrote for this
  check: text, numbers, dates of both systems, formulas, merged cells, notes, charts and
  hidden sheets, compressed or not, written whole or as a stream. The values were as each
  program wrote them. XLSB, XLSM, XLS and ODS files of SheetJS got the right refusals. The
  files are not in the repository. `programs.acceptance.test.ts` builds the parts that
  differ, also those of Apple Numbers, Hancom and LibreOffice, from descriptions of such
  files.
- **Real files in an independent review**, on an earlier commit: about 497,000 cells in about
  480 workbooks agreed with openpyxl. That review also found that every file of SheetJS and
  Numbers was refused. Both are repaired.
- **Hostile files.** 5,000 sheet names spread over 312 MB of XML stopped Node before; now
  they are listed with an old heap of 80 MB. `held.acceptance.test.ts` reads six such files
  in a process with 64 MB.
- **Memory**, `measure-memory.mts` in that folder, six columns, Node 24.22.3, 25
  December 2026, on a busy shared machine (load about 135 on 22 threads). "Held" is after
  garbage collection and includes the file itself.

  | Workbook                             | File    | Held            | Peak of the process | Processor time |
  | ------------------------------------ | ------- | --------------- | ------------------- | -------------- |
  | 100,000 rows, text in the cells      | 3.1 MB  | 28.8 MB         | 231 MB              | 9 seconds      |
  | 1,000,000 rows, text in the cells    | 31.2 MB | 58.6 MB         | 327 MB              | 82 seconds     |
  | 100,000 rows, 600,000 shared strings | 2.5 MB  | 41.5 to 51.2 MB | 350 to 376 MB       | 8 seconds      |

  The 1,000,000 rows took 211 seconds on the clock. The shared strings of a workbook are
  held, so memory grows with them up to `maxHeldBytes`. The peak of the last line includes
  making the workbook.

### The read job of a People import

`tests/unit/acceptance/issue-2564/read-large-workbook.mts`, with the limits of
`staff-import` version 3, Node 24.22.3, 26 December 2026, on the same busy machine (load
about 200 on 22 threads). It covers the digest, the list of sheets and all rows. The check
of the rows reads the file twice more. The table counts the rows after the first
row of headings. The reader includes that first row in its count.

| Workbook                  | File    | Unpacked | Clock       | Processor time | Peak of the process | Longest gap between lease checks |
| ------------------------- | ------- | -------- | ----------- | -------------- | ------------------- | -------------------------------- |
| 100,000 rows × 20 columns | 9.6 MB  | 192 MB   | 84 seconds  | 40 seconds     | 275 MB              | 1.6 seconds                      |
| 233,893 rows × 20 columns | 13.8 MB | 995 MB   | 211 seconds | 102 seconds    | 277 MB              | 1.5 seconds                      |
| 235,066 rows × 20 columns | 13.9 MB | 1,000 MB | 237 seconds | 107 seconds    | 321 MB              | 1.5 seconds                      |

The 235,066-row workbook expands to exactly 1,000,000,000 bytes. When the expanded
size exceeded that limit by one byte, the reader refused the file in five seconds
before reading a cell.

The callback measures how often the job checks whether renewal is due. The production
keeper renews after 60 seconds of the 120-second lease. The first measurement showed a
136-second gap for the larger file, so the job now checks after each group of rows too. Nothing blocked
other work in the process for longer than 1.2 seconds. The reader stays in the thread of
the job and has no worker thread.

### Still open

- **Samples of the four programs.** We have not saved a workbook in Excel, Google Sheets,
  LibreOffice or Numbers ourselves and read it. #2087 asks for one small sample of each under
  `tests/fixtures/xlsx/`.
- **Capacity.** The figures come from one busy machine and one kind of file. #2352
  measures the worst admitted files, cancellation and other organizations' work before
  XLSX is switched on.

## XLSX writer

In-repo code ([document](xlsx-writer.md)), so its version is the commit. It adds no
file library to the manifest. Its workbook and ZIP code is used only to write. A
static check allows `constants`, `crc32` and `deflateRaw` from `node:zlib` and
refuses every other import from it.

### Why own code

A workbook needs only a few small parts. The two rules that matter most here,
`quotePrefix` and the `_xHHHH_` escape, are in our hands this way.

For the ZIP container we compared Node's `zlib` with open-source packages
(December 2026):

| Choice             | Result                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Node 24 `zlib`     | **Taken.** Raw deflate off the main thread, `crc32`, no new dependency. We write the headers and the directory ourselves |
| `fflate` 0.8.4     | MIT, streams, ZIP64. It also contains inflate and unzip code                                                             |
| `client-zip` 2.6.0 | MIT, streams, ZIP64. Meant for the browser                                                                               |
| `zip-stream` 7.0.5 | MIT, streams. Brings `compress-commons` with it                                                                          |

Each chunk is compressed by itself and ends with a sync flush, so no compressor
stays open when a reader stops. ZIP64 is left out: the writer refuses a file
before 4 GB instead.

### Proof

- `tests/unit/acceptance/issue-2550` inspects the package: cells, styles, columns,
  parts, relations, order of elements, limits, streaming and the source code.
- **Memory**, `measure-memory.mts` in that folder, six columns, Node 24.22.3, 25
  December 2026. Held after garbage collection: 26.7 MB at 100,000 rows and 27.0 MB
  at 1,000,000 rows. 1,000,000 rows also finish with the old heap limited to 32 MB.
- **Schemas.** All parts except `docProps/core.xml` were validated once against the
  ISO/IEC 29500-4 and package schemas. The only difference is `xml:space` on `t`,
  which the schema does not list; it was removed for the check. The schema for
  `core.xml` needs files from the network, so that part, an empty element, was not
  validated.
- **LibreOffice 25.8.7.3**, without a network, with the files of
  `write-samples.mts`. The template and the download opened. 29 of 30 values were
  the same, character for character, "00123" and "=SUM(A1:A2)" among them. The one
  difference: LibreOffice shows a carriage return followed by a line feed as a line
  feed. The package holds both. Entering "00123", "03/04/2019" and "=1+1" through its
  programming interface into empty template rows, down to row 1,048,576, gave text. In
  a column outside the template "00123" became the number 123. Entering
  "=SUM(A1:A2)" again gave text.
- **LibreOffice 26.2.7.3**, 28 December 2026, with the files of `write-samples.mts`.
  Both opened, with the same one difference, now in 32 values. A cell with 300 lines
  and a cell of 32,767 characters that ends in an escaped carriage return were the
  same, character for character. Values were entered with
  the program's own input command, as a person types them: "=SUM(A1:A2)", "=1+1",
  "00123" and "-25.00" in a cell with the formula protection, and "00123",
  "03/04/2019", "02134" and "=1+1" in empty template rows 2, 5,001 and 1,048,576. All
  stayed text. A copy saved by LibreOffice held no formula either. In that copy one
  more value differed: the text `_x005F_x000D_` had become `_x000D_`. LibreOffice
  loses the escape when it saves; the writer's own file holds it.
- **Compared with what Microsoft and Google document**, 28 December 2026. This is
  reading, not a test in the programs:
  - [MS-OI29500, 18.2.27](https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/7821b8f6-672a-4f05-bc0f-33b818210695):
    Excel fails to print a file without `bookViews`. The writer left it out and now
    writes it, with one `sheetView` for each sheet.
  - [Excel limits](https://support.microsoft.com/en-us/excel/excel-specifications-and-limits):
    253 line feeds in one cell. The writer does not refuse more, because it never
    leaves out a value.
  - [MS-OI29500, 18.4.12](https://learn.microsoft.com/en-us/openspecs/office_standards/ms-oi29500/82ad64a7-401b-4f34-9319-3600b16b2791):
    Excel allows 32,767 characters in `t`. It does not say if `_xHHHH_` counts as
    one character or as seven. The writer counts the value itself.
  - Users of Google Sheets
    [report](https://support.google.com/docs/thread/201011480/is-it-possible-to-format-cells-so-a-plus-sign-shows-as-plain-text-and-doesn-t-create-a-formula?hl=en)
    that a typed "+" or "=" starts a formula there in a plain text cell too.

### Still open

- **Nobody has opened these files in Microsoft Excel or Google Sheets.** Neither
  program was available. Make the files with
  `node tests/unit/acceptance/issue-2550/write-samples.mts <folder>` and look at:
  - no repair prompt, leading zeros intact, a leading "=" shown as text;
  - printing from Excel;
  - still text after an edit of a cell with the formula protection, and of a value
    that begins with an apostrophe;
  - still text for "00123", "03/04/2019" and "=1+1" typed into an empty row;
  - a cell with more than 253 line feeds, and a cell of 32,767 characters that needs
    `_xHHHH_`. The download file holds both, in its last two rows.
