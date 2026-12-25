import { describe, expect, it } from "vitest";

import {
  codeOf,
  membersOf,
  OFFICE,
  oneCell,
  row,
  rowsOf,
  sheetsOf,
  simpleRows,
  text,
  workbook,
} from "./harness";
import { zip } from "./zip-fixture";

const EXCEL = "application/vnd.ms-excel";
const WORD = "application/vnd.ms-word";

const COMPATIBILITY =
  "http://schemas.openxmlformats.org/markup-compatibility/2006";

const typed = (path: string, type: string) =>
  `<Override PartName="/${path}" ContentType="${type}"/>`;

describe("#2087 workbooks as other programs write them", () => {
  it("reads a workbook of SheetJS, which declares a binary type that no part has", async () => {
    await expect(
      codeOf(
        workbook({
          sheets: [{ rows: simpleRows }],
          types: `<Default Extension="bin" ContentType="${EXCEL}.sheet.binary.macroEnabled.main"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Default Extension="data" ContentType="application/vnd.openxmlformats-officedocument.model+data"/>`,
        }),
      ),
    ).resolves.toBe("read");
  });

  it.each([
    ["with macros", "xlsm", `${EXCEL}.sheet.macroEnabled.12`],
    ["in binary form", "xlsb", `${EXCEL}.sheet.binary.macroEnabled.12`],
  ])("names an embedded workbook %s and reads on", async (_name, end, type) => {
    const bytes = workbook({
      sheets: [{ rows: simpleRows }],
      types: `<Default Extension="${end}" ContentType="${type}"/>`,
      added: [{ path: `xl/embeddings/Book1.${end}`, content: "x" }],
    });

    await expect(codeOf(bytes)).resolves.toBe("read");
    await expect(sheetsOf(bytes)).resolves.toMatchObject({
      value: { ignored: ["embedded_objects"] },
    });
  });

  it("calls a Word document with macros no workbook", async () => {
    const [types, relations] = membersOf();

    const bytes = zip([
      {
        path: "[Content_Types].xml",
        content: String(types?.content).replace(
          /<Override.*\/>/u,
          typed("word/document.xml", `${WORD}.document.macroEnabled.main+xml`) +
            typed(
              "word/vbaProject.bin",
              "application/vnd.ms-office.vbaProject",
            ),
        ),
      },
      {
        path: "_rels/.rels",
        content: String(relations?.content).replace(
          "xl/workbook.xml",
          "word/document.xml",
        ),
      },
      { path: "word/document.xml", content: "<x/>" },
      { path: "word/vbaProject.bin", content: "x" },
    ]);

    await expect(codeOf(bytes)).resolves.toBe("not_a_workbook");
  });

  it("reads an export of Numbers, with an empty ZIP64 field in every local header", async () => {
    const extra = Buffer.concat([Buffer.from([1, 0, 16, 0]), Buffer.alloc(16)]);

    const bytes = zip(
      membersOf({ sheets: [{ rows: simpleRows }] }).map((member) => ({
        ...member,
        localExtra: extra,
      })),
    );

    await expect(rowsOf(bytes)).resolves.toHaveLength(1);
  });

  const targets = (target: string) =>
    workbook({
      sheets: [{ rows: simpleRows }],
      replaced: {
        "_rels/.rels": String(
          membersOf().find(({ path }) => path === "_rels/.rels")?.content,
        ).replace(
          "</Relationships>",
          `<Relationship Id="rId9" Type="${OFFICE}/customXml" Target="${target}"/></Relationships>`,
        ),
      },
    });

  it("reads a workbook of LibreOffice with an unused link outside the archive", async () => {
    await expect(codeOf(targets("customXml/item1.xml"))).resolves.toBe("read");
    await expect(codeOf(targets("../customXml/item1.xml"))).resolves.toBe(
      "read",
    );
  });

  it.each([
    ["", "read"],
    [' TargetMode="Internal"', "read"],
    [' TargetMode="External"', "workbook_damaged"],
  ])(
    "judges a sheet's link by its mode, not by a part of the same name:%s",
    async (mode, code) => {
      await expect(
        codeOf(
          workbook({
            sheets: [{ rows: simpleRows }],
            replaced: {
              "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"${mode}/></Relationships>`,
            },
          }),
        ),
      ).resolves.toBe(code);
    },
  );

  it.each(["worksheet", "styles", "sharedStrings"])(
    "refuses a link outside the archive that it follows: %s",
    async (kind) => {
      const relation = (id: string) =>
        `<Relationship Id="${id}" Type="${OFFICE}/${kind}" Target="../../x.xml"/>`;

      const listed =
        '<sheet name="More" sheetId="9" r:id="more"/></sheets></workbook>';

      const plain = membersOf({ sheets: [{ rows: simpleRows }] }).find(
        ({ path }) => path === "xl/workbook.xml",
      );

      await expect(
        codeOf(
          workbook({
            sheets: [{ rows: simpleRows }],
            relations: relation("more"),
            replaced:
              kind === "worksheet"
                ? {
                    "xl/workbook.xml": String(plain?.content).replace(
                      "</sheets></workbook>",
                      listed,
                    ),
                  }
                : {},
          }),
        ),
      ).resolves.toBe("workbook_damaged");
    },
  );

  it("counts the styles that Hancom Office puts in the fallback of an alternative", async () => {
    const styles = `<cellXfs><xf numFmtId="0"/><mc:AlternateContent xmlns:mc="${COMPATIBILITY}"><mc:Choice Requires="hs"><xf numFmtId="14"/><xf numFmtId="14"/></mc:Choice><xf numFmtId="14"/><mc:Fallback><xf numFmtId="0"/></mc:Fallback></mc:AlternateContent><xf numFmtId="14"/></cellXfs>`;

    const rows = await rowsOf(
      oneCell(
        '<c r="A2" s="1"><v>45322</v></c><c r="B2" s="2"><v>45322</v></c>',
        { styles },
      ),
    );

    expect(rows[0]?.cells).toEqual(["45322", "2024-01-31"]);
    expect(rows[0]?.marks).toMatchObject([{ kind: "date", column: 2 }]);
  });

  it("reads an inline string beside a value, and a value in place of one", async () => {
    const rows = await rowsOf(
      oneCell(
        '<c r="A2" t="inlineStr"><v>1.0</v><is><t>1.</t></is></c><c r="B2" t="inlineStr"><f>A1</f><v>calculated</v></c>',
      ),
    );

    expect(rows[0]).toMatchObject({
      cells: ["1.", "=A1"],
      marks: [{ kind: "formula", value: "calculated" }],
    });
  });

  it("names pictures only for pictures, and names notes and charts", async () => {
    const sheet = "application/vnd.openxmlformats-officedocument";

    const ignoredIn = async (parts: readonly (readonly [string, string])[]) => {
      const result = await sheetsOf(
        workbook({
          sheets: [{ rows: row(1, text("A1", "H")) }],
          types: parts.map(([path, type]) => typed(path, type)).join(""),
          added: parts.map(([path]) => ({ path, content: "x" })),
        }),
      );

      return result.ok ? result.value.ignored : result.code;
    };

    await expect(
      ignoredIn([["xl/drawings/drawing1.xml", `${sheet}.drawing+xml`]]),
    ).resolves.toEqual([]);
    await expect(
      ignoredIn([
        ["xl/drawings/vmlDrawing1.vml", `${sheet}.vmlDrawing`],
        ["xl/comments1.xml", `${sheet}.spreadsheetml.comments+xml`],
      ]),
    ).resolves.toEqual(["notes"]);
    await expect(
      ignoredIn([
        ["xl/threaded1.xml", `${EXCEL}.threadedcomments+xml`],
        ["xl/charts/chart1.xml", `${sheet}.drawingml.chart+xml`],
        ["xl/media/image1.png", "image/png"],
      ]),
    ).resolves.toEqual(["charts", "notes", "pictures"]);
  });
});
