import { escapeText } from "./text";
import type { WorkbookSheet } from "./types";
import type { ZipEntry } from "./zip";

export const XML_DECLARATION =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const SCHEMAS = "http://schemas.openxmlformats.org";
const RELATION = `${SCHEMAS}/officeDocument/2006/relationships`;
const OFFICE_TYPE = "application/vnd.openxmlformats-officedocument";
const PACKAGE_TYPE = "application/vnd.openxmlformats-package";

export const MAIN_NAMESPACE = `${SCHEMAS}/spreadsheetml/2006/main`;

export const STYLE = { text: 1, protectedText: 2 };

const sheetPath = (index: number) => `worksheets/sheet${index + 1}.xml`;

const part = (path: string, xml: string): ZipEntry => ({
  path,
  chunks: [XML_DECLARATION + xml],
});

const override = (path: string, type: string) =>
  `<Override PartName="/${path}" ContentType="${type}+xml"/>`;

const relationships = (relations: readonly (readonly [string, string])[]) =>
  `<Relationships xmlns="${SCHEMAS}/package/2006/relationships">${relations
    .map(
      ([type, target], index) =>
        `<Relationship Id="rId${index + 1}" Type="${type}" Target="${target}"/>`,
    )
    .join("")}</Relationships>`;

const TEXT_FORMAT =
  'numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"';

const STYLES = `<styleSheet xmlns="${MAIN_NAMESPACE}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf ${TEXT_FORMAT}/><xf ${TEXT_FORMAT} quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

export function fixedParts(sheets: readonly WorkbookSheet[]): ZipEntry[] {
  const sheetTypes = sheets.map((_sheet, index) =>
    override(
      `xl/${sheetPath(index)}`,
      `${OFFICE_TYPE}.spreadsheetml.worksheet`,
    ),
  );

  const listed = sheets.map(
    ({ name }, index) =>
      `<sheet name="${escapeText(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
  );

  return [
    part(
      "[Content_Types].xml",
      `<Types xmlns="${SCHEMAS}/package/2006/content-types"><Default Extension="rels" ContentType="${PACKAGE_TYPE}.relationships+xml"/>${override("docProps/core.xml", `${PACKAGE_TYPE}.core-properties`)}${override("docProps/app.xml", `${OFFICE_TYPE}.extended-properties`)}${override("xl/workbook.xml", `${OFFICE_TYPE}.spreadsheetml.sheet.main`)}${override("xl/styles.xml", `${OFFICE_TYPE}.spreadsheetml.styles`)}${sheetTypes.join("")}</Types>`,
    ),
    part(
      "_rels/.rels",
      relationships([
        [`${RELATION}/officeDocument`, "xl/workbook.xml"],
        [
          `${SCHEMAS}/package/2006/relationships/metadata/core-properties`,
          "docProps/core.xml",
        ],
        [`${RELATION}/extended-properties`, "docProps/app.xml"],
      ]),
    ),
    part(
      "docProps/core.xml",
      `<cp:coreProperties xmlns:cp="${SCHEMAS}/package/2006/metadata/core-properties"/>`,
    ),
    part(
      "docProps/app.xml",
      `<Properties xmlns="${SCHEMAS}/officeDocument/2006/extended-properties"/>`,
    ),
    part(
      "xl/workbook.xml",
      `<workbook xmlns="${MAIN_NAMESPACE}" xmlns:r="${RELATION}"><bookViews><workbookView/></bookViews><sheets>${listed.join("")}</sheets></workbook>`,
    ),
    part(
      "xl/_rels/workbook.xml.rels",
      relationships([
        ...sheets.map(
          (_sheet, index) =>
            [`${RELATION}/worksheet`, sheetPath(index)] as const,
        ),
        [`${RELATION}/styles`, "styles.xml"],
      ]),
    ),
    part("xl/styles.xml", STYLES),
  ];
}

export const sheetEntryPath = (index: number) => `xl/${sheetPath(index)}`;
