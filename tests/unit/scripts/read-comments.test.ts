import { expect, test } from "vitest";

import { commentsIn } from "../../../scripts/lib/read-comments.mjs";
import { measureComments } from "../../../scripts/verify/comment-ratchet.mjs";

test("rejects a parse error even when the parser recovers comments", () => {
  expect(() =>
    measureComments("const missing; // still visible", "scripts/bad.ts"),
  ).toThrow(/Cannot parse scripts\/bad\.ts: .+/);
});

test("keeps a comparison and prefix decrement out of the comment", () => {
  expect(commentsIn("a<!--foo; // note", "scripts/a.ts")).toMatchObject([
    { type: "Line", value: " note", range: [10, 17] },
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
