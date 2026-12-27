import { expect, test } from "vitest";

import { commentsIn } from "../../../scripts/lib/read-comments.mjs";
import { measureComments } from "../../../scripts/verify/comment-ratchet.mjs";

test("rejects a parse error even when the parser recovers comments", () => {
  expect(() =>
    measureComments("const missing; // still visible", "scripts/bad.ts"),
  ).toThrow(/Cannot parse scripts\/bad\.ts: .+/);
});

test.each([
  "types.d.ts",
  "types.d.mts",
  "types.d.cts",
  "theme.d.css.ts",
  ".d.ts",
  ".d.mts",
  ".d.cts",
  ".d.css.ts",
])(
  "accepts an uninitialized constant with a URL literal type in %s",
  (name) => {
    const file = `scripts/${name}`;
    const text = 'export const endpoint: "https://example.org";';

    expect(commentsIn(text, file)).toEqual([]);
    expect(commentsIn(`${text} // note`, file)).toMatchObject([
      { type: "Line", value: " note" },
    ]);
  },
);

test.each([
  "scripts/theme.ts",
  "scripts/theme.css.ts",
  "scripts/a.d.css/theme.ts",
])("requires an initializer outside a declaration file in %s", (file) => {
  const text = 'export const endpoint: "https://example.org"; // note';

  expect(() => measureComments(text, file)).toThrow(`Cannot parse ${file}:`);
});

test.each(["cjs", "js", "cts"])(
  "accepts a top-level return in CommonJS .%s",
  (extension) => {
    const file = `scripts/main.${extension}`;

    const text =
      'if (!module.parent) return; exports.url = "https://example.org";';

    expect(commentsIn(text, file)).toEqual([]);
    expect(commentsIn(`${text} // note`, file)).toMatchObject([
      { type: "Line", value: " note" },
    ]);
  },
);

test.each(["mjs", "mts"])("rejects a top-level return in .%s", (extension) => {
  const file = `scripts/main.${extension}`;

  expect(() => measureComments("return; // note", file)).toThrow(
    `Cannot parse ${file}:`,
  );
});

test("rejects a top-level return in a .js file with module syntax", () => {
  expect(() =>
    measureComments("return; export const x = 1; // note", "scripts/main.js"),
  ).toThrow("Cannot parse scripts/main.js:");
});

test("keeps reporting malformed JavaScript after a CommonJS return", () => {
  expect(() =>
    measureComments("return; const missing; // note", "scripts/main.js"),
  ).toThrow("Cannot parse scripts/main.js:");
});

test("respects package-level module mode without an explicit export", () => {
  expect(() =>
    measureComments("return; // note", "apps/admin/example.js"),
  ).toThrow("Cannot parse apps/admin/example.js:");
});

test("preserves module expressions already accepted in .cts", () => {
  const text = 'const url = new URL("https://example.org", import.meta.url);';

  expect(commentsIn(text, "scripts/main.cts")).toEqual([]);
});

test.each([
  ["scripts/bad.ts", "const missing; a<!--b; // note"],
  ["scripts/bad.cts", "a<!--b; const missing; // note"],
  ["scripts/bad.cts", "return; a<!--b; const missing; // note"],
  ["scripts/bad.cts", "if (a<!--b) {} const missing; // note"],
  ["scripts/bad.cjs", "if (a<!--b) {} // note"],
  ["scripts/bad.js", "if (a<!--b) {} // note"],
  ["scripts/bad.mjs", "export const value = a<!--b; return; // note"],
])(
  "does not hide a syntax error behind an HTML-like token in %s",
  (file, text) => {
    expect(() => measureComments(text, file)).toThrow(`Cannot parse ${file}:`);
  },
);

test.each([
  "if (a<!--b) {} // note",
  "if (a<!--b) { return; } // note",
  "a<!--b; return; // note",
  "if (a<!--b && c<!--d) return /(?<!--x)/; // note",
  "if (a<!--b) use(import.meta.url); // note",
])("preserves the trailing comment in CommonJS TypeScript: %s", (text) => {
  expect(commentsIn(text, "scripts/a.cts")).toMatchObject([
    { type: "Line", value: " note", range: [text.indexOf("//"), text.length] },
  ]);
});

test("keeps a comparison and prefix decrement out of the comment", () => {
  expect(commentsIn("a<!--foo; // note", "scripts/a.ts")).toMatchObject([
    { type: "Line", value: " note", range: [10, 17] },
  ]);
});

test("keeps the real comment after a comparison and prefix decrement in an ES module", () => {
  const text = "export const value = a<!--foo; // note";

  expect(commentsIn(text, "scripts/a.ts")).toMatchObject([
    { type: "Line", value: " note", range: [31, 38] },
  ]);
});

test.each(["js", "jsx", "mjs", "cjs", "tsx"])(
  "keeps UTF-16 offsets and line numbers across JSX and mixed line endings in .%s",
  (extension) => {
    const text =
      "#!/usr/bin/env node\r\nconst x = <p>😀 // text{/* first\r\nsecond */}</p>;\r// last\u2028// end";

    expect(commentsIn(text, `scripts/view.${extension}`)).toMatchObject([
      {
        type: "Block",
        value: " first\r\nsecond ",
        range: [45, 64],
        loc: { start: { line: 2 }, end: { line: 3 } },
      },
      { type: "Line", value: " last", loc: { start: { line: 4 } } },
      { type: "Line", value: " end", loc: { start: { line: 5 } } },
    ]);
  },
);

test.each(["ts", "mts", "cts"])(
  "ignores comment delimiters in literals alongside a type assertion in .%s",
  (extension) => {
    const text =
      'const x = <string>"//"; const y = `/*`; const z = /[//]/; // real';

    expect(commentsIn(text, `scripts/a.${extension}`)).toMatchObject([
      { type: "Line", value: " real" },
    ]);
  },
);
