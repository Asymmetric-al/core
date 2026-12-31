import type { FileView } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import type { JobResult } from "../../../../packages/api/src/admin/imports-migration/import-job-request";

import { row, text, workbook } from "../issue-2087/harness";
import type { Fixture } from "../issue-2087/harness";
import {
  MATCHES,
  readSentFile,
  saved,
  sendFile,
  start,
  target,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";

const escaped = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

export const rowsOf = (
  lines: readonly (readonly (string | null)[])[],
  first = 1,
): string =>
  lines
    .map((cells, index) =>
      row(
        first + index,
        ...cells.flatMap((value, place) =>
          value === null
            ? []
            : [
                text(
                  `${String.fromCodePoint(65 + place)}${first + index}`,
                  escaped(value),
                ),
              ],
        ),
      ),
    )
    .join("");

export const NAMES = ["First name", "Last name", "Email"];

export const personLine = (number: number): readonly string[] => [
  `Ana${number}`,
  "Reyes 😀",
  `ana${number}@example.org`,
];

export const people = (count: number) =>
  Array.from({ length: count }, (_value, index) => personLine(index + 1));

export const ONE_SHEET: Fixture = {
  sheets: [{ name: "People", rows: rowsOf([NAMES, ...people(250)]) }],
};

export const longWorkbook = () => workbook(ONE_SHEET);

export const THREE_SHEETS: Fixture = {
  sheets: [
    { name: "Read me", rows: rowsOf([["Nothing to import here"]]) },
    { name: "Old list", state: "hidden", rows: rowsOf([NAMES, ["Old"]]) },
    {
      name: "Members 😀 2027",
      rows:
        rowsOf([["Members of the mission"]]) +
        rowsOf(
          [
            NAMES,
            ...people(100).map((line, index) =>
              index === 10 || index === 50 ? [null, null, null] : line,
            ),
          ],
          3,
        ),
    },
  ],
};

export const LISTED = [
  { ordinal: 1, name: "Read me", hidden: false },
  { ordinal: 2, name: "Old list", hidden: true },
  { ordinal: 3, name: "Members 😀 2027", hidden: false },
];

export const THREE_COLUMNS = MATCHES.slice(0, 3);

export const uploadWorkbook = async (
  s: Stage,
  content: Fixture | Uint8Array,
  { fileName = "people of may.xlsx", fileType = "xlsx" } = {},
) => {
  const sent = await sendFile(
    s,
    { ...target(await start(s)), fileName, fileType },
    content instanceof Uint8Array ? content : workbook(content),
  );

  await readSentFile(s, sent);

  return saved(sent);
};

export async function fileOf(s: Stage, importId: string): Promise<FileView> {
  const view = await s.queries.readImport(s.caller(), importId);

  if (view.outcome === "refused" || view.prepared?.file === undefined) {
    throw new Error("The import has no file");
  }

  return view.prepared.file;
}

export const readSheet = async (
  s: Stage,
  record: ReturnType<typeof saved>,
  sheet: number,
): Promise<JobResult> => {
  const asked = await s.commands.readAgain(s.caller(), {
    ...target(record),
    readRevision: (await fileOf(s, record.id)).readRevision,
    uploadId: record.file?.id ?? "",
    sheet,
  });

  await readSentFile(s, asked);

  return asked;
};

export const nameSheetRow = async (
  s: Stage,
  record: ReturnType<typeof saved>,
  sheet: number,
  headerRow: number,
) =>
  await s.commands.confirmHeader(s.caller(), {
    ...target(record),
    headerRow,
    sheet,
  });
