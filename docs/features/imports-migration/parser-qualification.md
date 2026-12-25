# File code qualification

The code that reads and writes import and download files inside Asym (Q11, OpenSpec
task 4.3). None of it sends file content to a service or to an AI. A new reader,
writer or library gets its own section here.

| Code                    | Use                                     | Choice   | State                                      |
| ----------------------- | --------------------------------------- | -------- | ------------------------------------------ |
| `@asym/lib/import/text` | Reads CSV, TSV and TXT                  | Own code | In use                                     |
| `@asym/lib/xlsx`        | Writes XLSX for templates and downloads | Own code | Two programs still to check, no caller yet |

There is no XLSX reader and no ZIP reader yet (#2087, #2564, #2574).

## Text reader

In-repo code without a parsing library. The [reader document](import-text-reader.md)
has its rules and limits. Its suites are `tests/unit/acceptance/issue-2083`,
`issue-2551` and `issue-3649`.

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

### Still open

- Open both sample files in current **Microsoft Excel** and **Google Sheets**: no
  repair prompt, leading zeros intact, a leading "=" shown as text, and still text
  after an edit. Neither program was available. Make the files with
  `node tests/unit/acceptance/issue-2550/write-samples.mts <folder>`.
- Microsoft lists at most 253 line feeds in one cell. The writer does not refuse
  more, because we could not check what Excel does with them.
