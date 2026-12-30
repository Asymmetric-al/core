import { describe, expect, it } from "vitest";

import {
  codeOf,
  MAIN,
  MEBIBYTE,
  membersOf,
  profileWith,
  rowsOf,
  sheetsOf,
  simpleRows,
  workbook,
} from "./harness";
import { zip } from "./zip-fixture";
import type { Lies, Member } from "./zip-fixture";

const sheets = [{ rows: simpleRows }];
const good = { sheets };
const goodCells = [["Ada", "ada@example.org"]];

const cellsOf = async (bytes: Uint8Array) =>
  (await rowsOf(bytes)).map(({ cells }) => cells);

const withMember = (added: Member) => workbook({ ...good, added: [added] });

const directoryEnd = (bytes: Buffer) => bytes.length - 22;

describe("#2087 A1 what a file is", () => {
  it("knows a workbook by its bytes", async () => {
    await expect(cellsOf(workbook(good))).resolves.toEqual(goodCells);
  });

  it.each([
    [
      "an old or an encrypted file",
      Buffer.from("D0CF11E0A1B11AE1000000", "hex"),
      "workbook_old_or_encrypted",
    ],
    ["a text file", Buffer.from("Name,Email\nAda,a@b.org"), "not_a_workbook"],
    ["an empty file", Buffer.alloc(0), "not_a_workbook"],
    ["an empty archive", zip([]), "not_a_workbook"],
    [
      "another archive",
      zip([{ path: "a.txt", content: "a" }]),
      "not_a_workbook",
    ],
    [
      "a document of another program",
      workbook({
        replaced: {
          "[Content_Types].xml":
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        },
      }),
      "not_a_workbook",
    ],
    [
      "a workbook for macros",
      workbook({
        types:
          '<Override PartName="/xl/other.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/>',
        added: [{ path: "xl/other.xml", content: "x" }],
      }),
      "workbook_macros",
    ],
    [
      "a workbook with an old macro sheet",
      workbook({
        types:
          '<Override PartName="/xl/macrosheets/sheet1.xml" ContentType="application/vnd.ms-excel.macrosheet+xml"/>',
        added: [{ path: "xl/macrosheets/sheet1.xml", content: "x" }],
      }),
      "workbook_macros",
    ],
    [
      "a workbook that hides a macro part",
      withMember({ path: "xl/VBAProject.bin", content: "x" }),
      "workbook_macros",
    ],
    [
      "a binary workbook",
      workbook({
        types:
          '<Override PartName="/xl/workbook.bin" ContentType="application/vnd.ms-excel.sheet.binary.macroEnabled.main"/>',
        added: [{ path: "xl/workbook.bin", content: "x" }],
      }),
      "workbook_binary",
    ],
    [
      "a strict workbook, by its relations",
      workbook({
        replaced: {
          "_rels/.rels":
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        },
      }),
      "workbook_strict",
    ],
    [
      "a strict workbook, by its namespace",
      workbook({
        replaced: {
          "xl/workbook.xml":
            '<workbook xmlns="http://purl.oclc.org/ooxml/spreadsheetml/main"/>',
        },
      }),
      "workbook_strict",
    ],
  ])("refuses %s", async (_name, bytes, code) => {
    await expect(codeOf(bytes)).resolves.toBe(code);
    await expect(sheetsOf(bytes)).resolves.toEqual({ ok: false, code });
  });
});

describe("#2087 A2 what an archive really holds", () => {
  const padded = (size: number) =>
    workbook({
      ...good,
      added: [{ path: "xl/media/pad.bin", content: Buffer.alloc(size) }],
    });

  const expandedSize = membersOf(good).reduce(
    (sum, { content }) => sum + Buffer.from(content).length,
    0,
  );

  it("takes 128 MiB of expanded bytes and refuses one more", async () => {
    const most = 128 * MEBIBYTE - expandedSize;

    await expect(codeOf(padded(most))).resolves.toBe("read");
    await expect(codeOf(padded(most + 1))).resolves.toBe("expansion_exceeded");
  });

  it("counts the bytes it expands, not the size that the file states", async () => {
    const members = [
      ...membersOf(good),
      { path: "pad.bin", content: Buffer.alloc(5000) },
    ];

    const lies: Lies = {
      local: [[22, 4, 10]],
      directory: [[24, 4, 10]],
    };

    const bytes = zip(members, lies, members.length - 1);

    await expect(
      codeOf(bytes, profileWith({}, { maxExpandedBytes: 4999 })),
    ).resolves.toBe("expansion_exceeded");
    await expect(codeOf(bytes)).resolves.toBe("archive_damaged");
  });

  it("refuses more than the ratio of expanded to uploaded bytes", async () => {
    const bytes = padded(300_000);
    const total = expandedSize + 300_000;
    const ratio = Math.ceil(total / bytes.length);

    await expect(
      codeOf(bytes, profileWith({}, { maxExpansionRatio: ratio })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxExpansionRatio: ratio - 1 })),
    ).resolves.toBe("ratio_exceeded");
  });

  it("takes a ratio that is exactly the limit", async () => {
    const make = (length: number) =>
      workbook({
        ...good,
        added: [
          { path: "zeros.bin", content: Buffer.alloc(20_000) },
          { path: "p.bin", content: Buffer.alloc(length), stored: true },
        ],
      });

    const size = expandedSize + 20_000;
    const length = size - 2 * make(0).length;
    const profile = profileWith({}, { maxExpansionRatio: 2 });

    expect(size + length).toBe(2 * make(length).length);
    await expect(codeOf(make(length), profile)).resolves.toBe("read");
    await expect(codeOf(make(length - 1), profile)).resolves.toBe(
      "ratio_exceeded",
    );
  });

  it("takes 4,096 members and refuses one more, whatever the count says", async () => {
    const members = (count: number): Member[] => {
      const base = membersOf(good);

      return [
        ...base,
        ...Array.from({ length: count - base.length }, (_none, index) => ({
          path: `xl/extra/${index}.bin`,
          content: "",
          stored: true,
        })),
      ];
    };

    const one: Lies = {
      end: [
        [8, 2, 1],
        [10, 2, 1],
      ],
    };

    await expect(codeOf(zip(members(4096)))).resolves.toBe("read");
    await expect(codeOf(zip(members(4097)))).resolves.toBe("members_exceeded");
    await expect(codeOf(zip(members(4097), one))).resolves.toBe(
      "members_exceeded",
    );
    await expect(codeOf(zip(members(4096), one))).resolves.toBe(
      "archive_damaged",
    );
  });

  it("takes a file of the largest size and refuses one byte more", async () => {
    const bytes = workbook(good);

    await expect(
      codeOf(bytes, profileWith({}, { maxFileBytes: bytes.length })),
    ).resolves.toBe("read");
    await expect(
      codeOf(bytes, profileWith({}, { maxFileBytes: bytes.length - 1 })),
    ).resolves.toBe("file_too_large");
  });

  const largeField = Buffer.from("010008000100000000000000", "hex");

  const lied: [string, Lies, string][] = [
    [
      "a wrong size",
      { local: [[22, 4, 9]], directory: [[24, 4, 9]] },
      "archive_damaged",
    ],
    [
      "a wrong checksum",
      { local: [[14, 4, 9]], directory: [[16, 4, 9]] },
      "archive_damaged",
    ],
    [
      "another checksum in the local header",
      { local: [[14, 4, 9]] },
      "archive_damaged",
    ],
    [
      "another packed size in the local header",
      { local: [[18, 4, 9]] },
      "archive_damaged",
    ],
    [
      "another size in the local header",
      { local: [[22, 4, 9]] },
      "archive_damaged",
    ],
    [
      "another method in the local header",
      { local: [[8, 2, 0]] },
      "archive_damaged",
    ],
    [
      "another name length in the local header",
      { local: [[26, 2, 18]] },
      "archive_damaged",
    ],
    ["no local header", { local: [[0, 4, 9]] }, "archive_damaged"],
    [
      "another kind of record in the directory",
      { directory: [[0, 4, 9]] },
      "archive_damaged",
    ],
    [
      "a place beyond the file",
      { directory: [[42, 4, 0x7f_ff_ff_ff]] },
      "archive_damaged",
    ],
    [
      "the encryption flag",
      { local: [[6, 2, 1]], directory: [[8, 2, 1]] },
      "archive_unsupported",
    ],
    [
      "the encryption flag in the local header only",
      { local: [[6, 2, 1]] },
      "archive_unsupported",
    ],
    [
      "strong encryption",
      { local: [[6, 2, 64]], directory: [[8, 2, 64]] },
      "archive_unsupported",
    ],
    [
      "the method bzip2",
      { local: [[8, 2, 12]], directory: [[10, 2, 12]] },
      "archive_unsupported",
    ],
    ["another disk", { directory: [[34, 2, 1]] }, "archive_unsupported"],
    ["several disks", { end: [[4, 2, 1]] }, "archive_unsupported"],
    ["fewer members on this disk", { end: [[8, 2, 1]] }, "archive_unsupported"],
    [
      "a ZIP64 size",
      { directory: [[24, 4, 0xff_ff_ff_ff]] },
      "archive_unsupported",
    ],
    [
      "a ZIP64 place",
      { directory: [[42, 4, 0xff_ff_ff_ff]] },
      "archive_unsupported",
    ],
    [
      "a ZIP64 directory",
      { end: [[16, 4, 0xff_ff_ff_ff]] },
      "archive_unsupported",
    ],
    [
      "a ZIP64 field in the directory",
      { directoryExtra: largeField },
      "archive_unsupported",
    ],
    [
      "a ZIP64 field in the local header",
      { localExtra: largeField },
      "archive_unsupported",
    ],
    [
      "a cut-off extra field in the local header",
      { localExtra: Buffer.from([0x99, 0x99, 100, 0, 1, 2]) },
      "archive_damaged",
    ],
    [
      "a cut-off extra field in the directory",
      { directoryExtra: Buffer.from([0x99, 0x99, 100, 0, 1, 2]) },
      "archive_damaged",
    ],
    [
      "a cut-off extra field header in the local header",
      { localExtra: Buffer.from([0x99, 0x99]) },
      "archive_damaged",
    ],
    [
      "a cut-off extra field header in the directory",
      { directoryExtra: Buffer.from([0x99, 0x99]) },
      "archive_damaged",
    ],
    [
      "bytes after the packed data",
      { packedTail: Buffer.from("tail") },
      "archive_damaged",
    ],
    [
      "bytes between two members",
      { gap: Buffer.from("gap") },
      "archive_damaged",
    ],
    ["a comment", { end: [[20, 2, 1]] }, "archive_damaged"],
    [
      "a wrong place of the directory",
      { end: [[16, 4, 1]] },
      "archive_damaged",
    ],
  ];

  it.each(lied)("refuses %s", async (_name, lies, code) => {
    await expect(codeOf(workbook(good, lies, 1))).resolves.toBe(code);
  });

  it("refuses a ZIP64 field in a member with a long descriptor", async () => {
    const members = membersOf(good).map((member, index) =>
      index === 1 ? { ...member, descriptor: "signed" as const } : member,
    );

    await expect(
      codeOf(zip(members, { localExtra: largeField, gap: Buffer.alloc(8) }, 1)),
    ).resolves.toBe("archive_unsupported");
  });

  it("refuses the record that points to a ZIP64 directory", async () => {
    const bytes = workbook(good);
    const locator = Buffer.alloc(20);

    locator.writeUInt32LE(0x07_06_4b_50);

    const end = bytes.subarray(directoryEnd(bytes));

    await expect(
      codeOf(
        Buffer.concat([bytes.subarray(0, directoryEnd(bytes)), locator, end]),
      ),
    ).resolves.toBe("archive_unsupported");
  });

  it("refuses foreign bytes at either end, and a second directory", async () => {
    const bytes = workbook(good);

    await expect(
      codeOf(Buffer.concat([Buffer.from("MZ"), bytes])),
    ).resolves.toBe("not_a_workbook");
    await expect(
      codeOf(Buffer.concat([Buffer.from("PK\u0003\u0004"), bytes])),
    ).resolves.toBe("archive_damaged");
    await expect(
      codeOf(Buffer.concat([bytes, Buffer.from("x")])),
    ).resolves.toBe("archive_damaged");
    await expect(codeOf(Buffer.concat([bytes, workbook(good)]))).resolves.toBe(
      "archive_damaged",
    );
  });

  it("refuses every file that is cut off", async () => {
    const bytes = workbook(good);

    for (let length = 4; length < bytes.length; length += 1) {
      await expect(
        codeOf(bytes.subarray(0, length)),
        `${length} bytes`,
      ).resolves.toBe("archive_damaged");
    }
  });

  it.each(["signed", "plain"] as const)(
    "takes sizes that follow the data, %s, and refuses wrong ones",
    async (descriptor) => {
      const members = membersOf(good).map((member) => ({
        ...member,
        descriptor,
      }));

      const first = descriptor === "signed" ? 4 : 0;

      await expect(cellsOf(zip(members))).resolves.toEqual(goodCells);

      for (const at of [first, first + 4, first + 8]) {
        await expect(
          codeOf(zip(members, { descriptor: [[at, 4, 7]] })),
        ).resolves.toBe("archive_damaged");
      }

      await expect(codeOf(zip(members, { local: [[22, 4, 7]] }))).resolves.toBe(
        "archive_damaged",
      );
    },
  );

  it("reads members that are stored without compression", async () => {
    await expect(
      cellsOf(
        zip(membersOf(good).map((member) => ({ ...member, stored: true }))),
      ),
    ).resolves.toEqual(goodCells);
  });
});

describe("#2087 A3 unsafe archives", () => {
  it.each([
    "../x",
    "xl/../../x",
    "/x",
    "a\\b",
    "C:x",
    "a//b",
    "./x",
    "a\u0000b",
    "",
  ])("refuses the name %j", async (path) => {
    await expect(codeOf(withMember({ path, content: "x" }))).resolves.toBe(
      "archive_unsafe",
    );
  });

  it("refuses a name that is not UTF-8", async () => {
    await expect(
      codeOf(withMember({ path: Buffer.from([0xff]), content: "x" })),
    ).resolves.toBe("archive_unsafe");
  });

  it("refuses a second name for a member, and takes the same one", async () => {
    const field = (name: string) => {
      const start = Buffer.from([
        0x75,
        0x70,
        5 + name.length,
        0,
        1,
        0,
        0,
        0,
        0,
      ]);

      return Buffer.concat([start, Buffer.from(name)]);
    };

    const same = field("[Content_Types].xml");
    const other = field("xl/evil.xml");

    await expect(
      codeOf(workbook(good, { localExtra: same, directoryExtra: same })),
    ).resolves.toBe("read");
    await expect(
      codeOf(workbook(good, { directoryExtra: other })),
    ).resolves.toBe("archive_unsafe");
    await expect(codeOf(workbook(good, { localExtra: other }))).resolves.toBe(
      "archive_unsafe",
    );
  });

  it.each([
    ["the same name", ["a.bin", "a.bin"]],
    ["another case", ["XL/Workbook.xml"]],
    ["another way to write é", ["\u00E9.bin", "e\u0301.bin"]],
  ])("refuses two members with %s", async (_name, paths) => {
    await expect(
      codeOf(
        workbook({
          ...good,
          added: paths.map((path) => ({ path, content: "x" })),
        }),
      ),
    ).resolves.toBe("archive_unsafe");
  });

  it("refuses members that overlap", async () => {
    const members = membersOf(good);
    const inner = zip([{ path: "x.bin", content: "x", stored: true }]);
    const local = inner.subarray(0, 36);

    const bytes = zip([
      { path: "outer.bin", content: local, stored: true },
      { path: "x.bin", content: "x", stored: true },
      ...members,
    ]);

    const directory = bytes.readUInt32LE(directoryEnd(bytes) + 16);
    const second = directory + 46 + "outer.bin".length;

    bytes.writeUInt32LE(30 + "outer.bin".length, second + 42);

    await expect(codeOf(bytes)).resolves.toBe("archive_unsafe");
  });

  it.each([
    ["a symbolic link", 0o12],
    ["a device", 0o2],
  ])("refuses %s", async (_name, kind) => {
    await expect(
      codeOf(
        workbook(good, {
          directory: [
            [4, 2, 3 * 256 + 20],
            [40, 2, kind * 4096],
          ],
        }),
      ),
    ).resolves.toBe("archive_unsafe");
  });

  it("takes a plain file that Unix wrote, and an empty folder", async () => {
    const bytes = workbook(
      { ...good, added: [{ path: "xl/media/", content: "", stored: true }] },
      {
        directory: [
          [4, 2, 3 * 256 + 20],
          [40, 2, 0o10 * 4096 + 0o644],
        ],
      },
    );

    await expect(cellsOf(bytes)).resolves.toEqual(goodCells);
    await expect(
      codeOf(withMember({ path: "xl/media/", content: "x" })),
    ).resolves.toBe("archive_damaged");
  });

  it("never opens an archive inside the archive", async () => {
    const bytes = withMember({
      path: "xl/embeddings/book.xlsx",
      content: zip([{ path: "../../x", content: Buffer.alloc(9) }]),
    });

    await expect(cellsOf(bytes)).resolves.toEqual(goodCells);
  });
});

describe("#2087 workbook parts", () => {
  it.each([
    "_rels/.rels",
    "xl/_rels/workbook.xml.rels",
    "xl/workbook.xml",
    "xl/worksheets/sheet1.xml",
  ])("refuses a workbook without %s", async (path) => {
    await expect(
      codeOf(workbook({ ...good, replaced: { [path]: null } })),
    ).resolves.toMatch(/^(?:workbook_damaged|not_a_workbook)$/u);
  });

  it.each([
    [
      "a sheet that is somewhere else",
      '<Relationship Id="s1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://example.org/s.xml" TargetMode="External"/>',
    ],
    [
      "a sheet outside the archive",
      '<Relationship Id="s1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="../../sheet1.xml"/>',
    ],
    ["a sheet without a relation", ""],
  ])("refuses %s", async (_name, relation) => {
    await expect(
      codeOf(
        workbook({
          ...good,
          replaced: {
            "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relation}</Relationships>`,
          },
        }),
      ),
    ).resolves.toBe("workbook_damaged");
  });

  it("refuses two sheets that are one part, and a workbook without sheets", async () => {
    const list = (sheetList: string) =>
      workbook({
        ...good,
        replaced: {
          "xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetList}</sheets></workbook>`,
        },
      });

    await expect(codeOf(list('<sheet name="A" r:id="s1"/>'))).resolves.toBe(
      "read",
    );
    await expect(
      codeOf(list('<sheet name="A" r:id="s1"/><sheet name="B" r:id="s1"/>')),
    ).resolves.toBe("workbook_damaged");
    await expect(codeOf(list(""))).resolves.toBe("workbook_damaged");
  });
});
