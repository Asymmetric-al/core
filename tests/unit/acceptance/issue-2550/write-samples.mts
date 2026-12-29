import { writeFile } from "node:fs/promises";
import path from "node:path";

import { writeWorkbook } from "./load-writer.mts";

const folder = process.argv[2];

if (folder === undefined) {
  throw new Error("Name the folder for the sample files");
}

const TEXT = [
  "00123",
  "12345678901234567890",
  "1.23E+05",
  "2027-03-01",
  "03/04/2019",
  "02134",
  "-25.00",
  "+1 555 0100",
  "=SUM(A1:A2)",
  "@home",
  " =x",
  "\u00A0=x",
  "\tindented",
  "\nfeed",
  "\rreturn",
  "'quoted",
  " leading and trailing ",
  "a\nb",
  "a\r\nb",
  "a\tb",
  "\u{1F54A}\u{20BB7}",
  "e\u0301",
  "\u05E9\u05DC\u05D5\u05DD",
  '<b>&amp;"</b>',
  "a\u0001b",
  "_x000D_",
  "_x005F_x000D_",
  "_x0041\r",
  "TRUE",
  "x".repeat(32_767),
  Array.from({ length: 300 }, (_line, index) => String(index + 1)).join("\n"),
  `${"x".repeat(32_766)}\r`,
];

const samples = {
  "template.xlsx": [
    {
      name: "People",
      columns: ["Source ID", "Date", "Postal code", "Phone"].map((header) => ({
        header,
      })),
      rows: [],
    },
  ],
  "download.xlsx": [
    {
      name: "Rows",
      columns: [
        { header: "Number", width: 10 },
        { header: "Value", width: 40 },
        { header: "Blank" },
      ],
      rows: TEXT.map((value, index) => [String(index + 1), value]),
    },
    { name: "Second", columns: [{ header: "=Header" }], rows: [["0007"]] },
  ],
};

for (const [name, sheets] of Object.entries(samples)) {
  await writeFile(
    path.join(folder, name),
    Buffer.from(await new Response(writeWorkbook(sheets)).arrayBuffer()),
  );
}

await writeFile(path.join(folder, "values.json"), JSON.stringify(TEXT));
