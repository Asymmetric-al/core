import "./load-reader.mts";

const {
  codeOf,
  membersOf,
  OFFICE,
  profileWith,
  MAIN,
  MEBIBYTE,
  row,
  sheetsOf,
  text,
} = await import("./harness.ts");

const { zip } = await import("./zip-fixture.ts");

const COUNT = 1000;
const BLOCK = 65_536;

const padding = Buffer.from(`<!--日${"x".repeat(BLOCK - 300)}-->`);

const spread = (
  start: string,
  element: (index: number) => string,
  end: string,
) =>
  Buffer.concat([
    Buffer.from(start),
    ...Array.from({ length: COUNT }, (_none, index) => [
      Buffer.from(element(index)),
      padding,
    ]).flat(),
    Buffer.from(end),
  ]);

const named = (index: number) => `a rather long name, number ${index}`;

const chart = `<Relationship Id="chart" Type="${OFFICE}/chartsheet" Target="chart.xml"/>`;

const partOf = (path: string) =>
  String(
    membersOf({ relations: chart }).find((part) => part.path === path)?.content,
  );

const spreadIn = (
  path: string,
  end: string,
  element: (index: number) => string,
) => {
  const whole = partOf(path);

  return zip(
    membersOf({
      relations: chart,
      replaced: {
        [path]: spread(whole.slice(0, whole.indexOf(end)), element, end),
      },
    }),
  );
};

const sheetWith = (cell: (index: number) => string) =>
  zip(
    membersOf({
      sheets: [
        {
          xml: spread(
            `<worksheet xmlns="${MAIN}"><sheetData>${row(1, text("A1", "H"))}`,
            (index) => row(index + 2, cell(index)),
            "</sheetData></worksheet>",
          ),
        },
      ],
    }),
  );

const listed = async (bytes: Uint8Array, maxCellBytes = 32_768) => {
  const result = await sheetsOf(
    bytes,
    profileWith({ maxCellBytes }, { maxHeldBytes: MEBIBYTE }),
  );

  return result.ok ? "read" : result.code;
};

const read = async (bytes: Uint8Array) =>
  await codeOf(bytes, profileWith({}, { maxHeldBytes: MEBIBYTE }));

const openElements = () => {
  const opened = Buffer.from(`<a b="日${"x".repeat(2_000_000)}">`);
  const whole = partOf("xl/workbook.xml");
  const end = "</workbook>";

  return zip(
    membersOf({
      replaced: {
        "xl/workbook.xml": Buffer.concat([
          Buffer.from(whole.slice(0, whole.indexOf(end))),
          ...Array.from({ length: 30 }, () => opened),
          Buffer.from("</a>".repeat(30) + end),
        ]),
      },
    }),
  );
};

const CASES = new Map<string, () => Promise<string>>([
  [
    "sheet names",
    async () =>
      await listed(
        zip(
          membersOf({
            relations: chart,
            replaced: {
              "xl/workbook.xml": spread(
                `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets>`,
                (index) => `<sheet name="${named(index)}" r:id="chart"/>`,
                "</sheets></workbook>",
              ),
            },
          }),
        ),
      ),
  ],
  [
    "content types",
    async () =>
      await listed(
        spreadIn(
          "[Content_Types].xml",
          "</Types>",
          (index) =>
            `<Default Extension="${named(index)}" ContentType="${named(index)}"/>`,
        ),
      ),
  ],
  [
    "relations",
    async () =>
      await listed(
        spreadIn(
          "xl/_rels/workbook.xml.rels",
          "</Relationships>",
          (index) =>
            `<Relationship Id="${named(index)}" Type="${named(index)}" Target="${named(index)}"/>`,
        ),
      ),
  ],
  [
    "formulas",
    async () =>
      await read(
        sheetWith((index) => `<c><f>"${named(index)}"</f><v>1</v></c>`),
      ),
  ],
  [
    "values",
    async () =>
      await read(sheetWith((index) => `<c t="str"><v>${named(index)}</v></c>`)),
  ],
  [
    "attributes of open elements",
    async () => await listed(openElements(), 262_144),
  ],
]);

const chosen = CASES.get(process.argv[2] ?? "");

if (chosen === undefined) {
  throw new Error("Name a case");
}

console.log(await chosen());
