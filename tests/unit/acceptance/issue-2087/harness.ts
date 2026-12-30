import {
  readFirstWorkbookRows,
  readWorkbookInParts,
  readWorkbookSheets,
} from "@asym/lib/import/xlsx";
import type {
  ImportWorkbookErrorCode,
  ImportWorkbookGroup,
  ImportWorkbookRow,
  ImportWorkbookSummary,
} from "@asym/lib/import/xlsx";
import type {
  ImportTargetProfile,
  ImportTextBounds,
  ImportWorkbookBounds,
} from "@asym/lib/import/text";

import { zip } from "./zip-fixture";
import type { Lies, Member } from "./zip-fixture";

export const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

export const OFFICE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

const SPREADSHEET =
  "application/vnd.openxmlformats-officedocument.spreadsheetml";

export const MEBIBYTE = 1_048_576;

export const bounds: ImportTextBounds = {
  maxRows: 10_000,
  maxSlots: 500_000,
  maxCellBytes: 32_768,
  maxColumns: 16_384,
};

export const workbookBounds: ImportWorkbookBounds = {
  maxFileBytes: 10 * MEBIBYTE,
  maxMembers: 4096,
  maxExpandedBytes: 128 * MEBIBYTE,
  maxExpansionRatio: 1_000_000,
  maxHeldBytes: 64 * MEBIBYTE,
  maxRowBytes: MEBIBYTE,
  maxXmlDepth: 32,
  maxXmlAttributes: 64,
  maxXmlPrefixes: 64,
  maxNameLength: 1024,
  maxFormatLength: 1024,
  maxMergedAreas: 10_000,
  maxFormulaAreas: 10_000,
  maxFilledSlots: 500_000,
  maxTextBytes: 128 * MEBIBYTE,
};

export function profileWith(
  changes: Partial<ImportTextBounds> = {},
  workbookChanges: Partial<ImportWorkbookBounds> = {},
): ImportTargetProfile {
  return {
    id: "fixture-self-import",
    version: "1",
    purpose: "fixture",
    fields: [],
    bounds: { ...bounds, ...changes },
    workbook: { ...workbookBounds, ...workbookChanges },
  };
}

export interface FixtureSheet {
  readonly name?: string;
  readonly state?: string;
  readonly rows?: string;
  readonly before?: string;
  readonly after?: string;
  readonly xml?: string | Uint8Array;
  readonly kind?: string;
}

export interface Fixture {
  readonly sheets?: readonly FixtureSheet[];
  readonly strings?: string;
  readonly styles?: string;
  readonly properties?: string;
  readonly types?: string;
  readonly relations?: string;
  readonly replaced?: Readonly<Record<string, string | Uint8Array | null>>;
  readonly added?: readonly Member[];
}

export const sheetXml = ({
  rows = "",
  before = "",
  after = "",
}: FixtureSheet) =>
  `<worksheet xmlns="${MAIN}">${before}<sheetData>${rows}</sheetData>${after}</worksheet>`;

export function membersOf({
  sheets = [{}],
  strings,
  styles,
  properties = "",
  types = "",
  relations = "",
  replaced = {},
  added = [],
}: Fixture = {}): Member[] {
  const parts: [string, string | Uint8Array][] = [
    [
      "[Content_Types].xml",
      `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SPREADSHEET}.sheet.main+xml"/>${types}</Types>`,
    ],
    [
      "_rels/.rels",
      `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}">${properties}<sheets>${sheets
        .map(
          ({ name = `Sheet${sheets.length}`, state }, index) =>
            `<sheet name="${name}" sheetId="${index + 1}"${state === undefined ? "" : ` state="${state}"`} r:id="s${index + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<Relationships xmlns="${PACKAGE}/relationships">${sheets
        .map(
          ({ kind = "worksheet" }, index) =>
            `<Relationship Id="s${index + 1}" Type="${OFFICE}/${kind}" Target="worksheets/sheet${index + 1}.xml"/>`,
        )
        .join(
          "",
        )}${strings === undefined ? "" : `<Relationship Id="strings" Type="${OFFICE}/sharedStrings" Target="sharedStrings.xml"/>`}${styles === undefined ? "" : `<Relationship Id="styles" Type="${OFFICE}/styles" Target="/xl/styles.xml"/>`}${relations}</Relationships>`,
    ],
    ...sheets.map((sheet, index): [string, string | Uint8Array] => [
      `xl/worksheets/sheet${index + 1}.xml`,
      sheet.xml ?? sheetXml(sheet),
    ]),
  ];

  if (strings !== undefined) {
    parts.push([
      "xl/sharedStrings.xml",
      `<sst xmlns="${MAIN}">${strings}</sst>`,
    ]);
  }

  if (styles !== undefined) {
    parts.push([
      "xl/styles.xml",
      `<styleSheet xmlns="${MAIN}">${styles}</styleSheet>`,
    ]);
  }

  return [
    ...parts.flatMap(([path, content]) => {
      const other = replaced[path];

      return other === null ? [] : [{ path, content: other ?? content }];
    }),
    ...added,
  ];
}

export const workbook = (fixture?: Fixture, lies?: Lies, member?: number) =>
  zip(membersOf(fixture), lies, member);

export async function* inPieces(
  bytes: Uint8Array,
  size = 65_536,
): AsyncGenerator<Uint8Array, void> {
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

export type Reading =
  | { readonly code: ImportWorkbookErrorCode; readonly rowsBefore: number }
  | {
      readonly code: "read";
      readonly rows: readonly ImportWorkbookRow[];
      readonly text: ImportWorkbookSummary;
      readonly groups: readonly number[];
    };

export const groupsOf = (
  bytes: Uint8Array,
  profile = profileWith(),
  {
    sheet = 1,
    headerRow = 1,
    findingHeader,
    size = 65_536,
  }: {
    readonly sheet?: number;
    readonly headerRow?: number;
    readonly findingHeader?: boolean;
    readonly size?: number;
  } = {},
) =>
  readWorkbookInParts(
    { sourceRef: "ref", sourceDigest: "digest", parts: inPieces(bytes, size) },
    { sheet, headerRow, findingHeader },
    profile,
  );

export async function read(
  ...given: Parameters<typeof groupsOf>
): Promise<Reading> {
  const rows: ImportWorkbookRow[] = [];
  const groups: number[] = [];
  let end: Extract<ImportWorkbookGroup, { kind: "end" }> | undefined;

  for await (const group of groupsOf(...given)) {
    if (end !== undefined) {
      throw new Error("The reader went on after the end");
    }

    if (!group.ok) {
      return { code: group.code, rowsBefore: rows.length };
    }

    if (group.value.kind === "rows") {
      rows.push(...group.value.rows);
      groups.push(group.value.rows.length);
    } else {
      end = group.value;
    }
  }

  if (end === undefined) {
    throw new Error("The reader stopped without an end or a refusal");
  }

  return { code: "read", rows, text: end.text, groups };
}

export async function codeOf(...given: Parameters<typeof read>) {
  const { code } = await read(...given);

  return code;
}

export async function rowsOf(...given: Parameters<typeof read>) {
  const reading = await read(...given);

  if (reading.code !== "read") {
    throw new Error(`The workbook was refused: ${reading.code}`);
  }

  return reading.rows;
}

export const sheetsOf = (bytes: Uint8Array, profile = profileWith()) =>
  readWorkbookSheets({ parts: inPieces(bytes) }, profile);

export const firstRowsOf = (
  bytes: Uint8Array,
  profile = profileWith(),
  sheet = 1,
) => readFirstWorkbookRows({ parts: inPieces(bytes) }, { sheet }, profile);

export const text = (reference: string, value: string) =>
  `<c r="${reference}" t="inlineStr"><is><t>${value}</t></is></c>`;

export const row = (ordinal: number, ...cells: readonly string[]) =>
  `<row r="${ordinal}">${cells.join("")}</row>`;

export const simpleRows =
  row(1, text("A1", "Name"), text("B1", "Email")) +
  row(2, text("A2", "Ada"), text("B2", "ada@example.org"));

export const oneCell = (cell: string, fixture: Fixture = {}) =>
  workbook({
    ...fixture,
    sheets: [
      { rows: `${row(1, text("A1", "Header"))}<row r="2">${cell}</row>` },
    ],
  });
