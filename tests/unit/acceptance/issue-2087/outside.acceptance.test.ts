import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  codeOf,
  MAIN,
  OFFICE,
  oneCell,
  row,
  sheetsOf,
  simpleRows,
  text,
  workbook,
} from "./harness";

const OUTSIDE = "https://example.org/x";

const hostile: readonly (readonly [string, Uint8Array, string])[] = [
  [
    "an external entity",
    workbook({
      sheets: [
        {
          xml: `<!DOCTYPE a [<!ENTITY x SYSTEM "${OUTSIDE}">]><worksheet xmlns="${MAIN}"><sheetData/></worksheet>`,
        },
      ],
    }),
    "xml_unsafe",
  ],
  [
    "an entity that names a file",
    workbook({
      replaced: {
        "xl/workbook.xml": `<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><workbook xmlns="${MAIN}"/>`,
      },
    }),
    "xml_unsafe",
  ],
  [
    "an external sheet",
    workbook({
      replaced: {
        "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${OFFICE}/worksheet" Target="${OUTSIDE}" TargetMode="External"/></Relationships>`,
      },
    }),
    "workbook_damaged",
  ],
  [
    "an external link and a schema",
    workbook({
      sheets: [
        {
          rows: simpleRows,
          after: `<x xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${OUTSIDE} ${OUTSIDE}"/>`,
        },
      ],
      relations: `<Relationship Id="out" Type="${OFFICE}/externalLinkPath" Target="${OUTSIDE}" TargetMode="External"/>`,
    }),
    "read",
  ],
  [
    "formulas that fetch",
    oneCell(
      `<c r="A2" t="str"><f>WEBSERVICE("${OUTSIDE}")</f><v>x</v></c><c r="B2"><f>'[1]Sheet1'!A1</f><v>1</v></c>`,
    ),
    "read",
  ],
  [
    "a name outside the archive",
    workbook({ added: [{ path: "../../etc/passwd", content: "x" }] }),
    "archive_unsafe",
  ],
  [
    "an ordinary sheet",
    workbook({ sheets: [{ rows: row(1, text("A1", "H")) }] }),
    "read",
  ],
];

const restore: (() => void)[] = [];

function watch(): () => string[] {
  const called: string[] = [];

  const record = (holder: typeof fs | typeof fs.promises) => {
    for (const [name, original] of Object.entries(holder)) {
      if (!/^(?:[A-Z_].*|constants|promises)$/u.test(name)) {
        Reflect.set(holder, name, () => {
          called.push(name);
        });
        restore.push(() => {
          Reflect.set(holder, name, original);
        });
      }
    }
  };

  record(fs);
  record(fs.promises);
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function connect(
    this: net.Socket,
  ) {
    called.push("connect");

    return this;
  });
  syncBuiltinESMExports();

  return () => called;
}

function stopWatching(): void {
  for (const step of restore.splice(0)) {
    step();
  }

  vi.restoreAllMocks();
  syncBuiltinESMExports();
}

describe("#2087 A4 and A5 nothing outside the file is touched", () => {
  afterEach(stopWatching);

  it("notices a file and a connection", () => {
    const called = watch();

    fs.existsSync("x");
    net.connect(9);

    const seen = [...called()];

    stopWatching();

    expect(seen).toEqual(["existsSync", "connect"]);
  });

  it.each(hostile)("reads %s", async (_name, bytes, code) => {
    const called = watch();
    const found = await codeOf(bytes);

    await sheetsOf(bytes);

    const seen = [...called()];

    stopWatching();

    expect(seen).toEqual([]);
    expect(found).toBe(code);
  });
});
