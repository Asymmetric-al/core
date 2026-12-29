import { describe, expect, it } from "vitest";

import {
  copyProblems,
  GLOSSARY,
  ratifiedCopy,
  readGlossary,
  scopeOf,
} from "./copy-rules";
import { DATA_TOOLS_STRINGS } from "./data-tools-strings";
import { read } from "./harness";

const NOTHING_POSTED =
  "Nothing is posted and no receipts are sent until someone posts these batches in Contributions.";

const problems = (text: string, about?: string) =>
  copyProblems([about === undefined ? { text } : { text, about }]);

describe("#2545 Data Tools copy check", () => {
  it("passes every registered string", () => {
    expect(DATA_TOOLS_STRINGS.length).toBeGreaterThan(0);
    expect(copyProblems(DATA_TOOLS_STRINGS)).toEqual([]);
  });

  it("loads each Avoid entry with its term and its qualifier", () => {
    const { headwords, avoid } = readGlossary();

    const lines = read(GLOSSARY).split("\n");
    const terms = lines.filter((line) => line.startsWith("**")).length;
    const avoided = lines.filter((line) => line.startsWith("_Avoid_")).length;
    const owners = new Set(avoid.map(({ headword }) => headword)).size;

    expect(terms, "the glossary has no terms").toBeGreaterThan(0);
    expect(avoided, "the glossary has no Avoid lines").toBeGreaterThan(0);
    expect(headwords, "a term line was not read").toHaveLength(terms);
    expect(owners, "an Avoid line was not read").toBe(avoided);
    expect(avoid).toEqual(
      expect.arrayContaining([
        {
          words: "deadline",
          headword: "End date",
          qualifier: "in donor copy without a date",
        },
        {
          words: "failed",
          headword: "Needs attention",
          qualifier: "for partial writes",
        },
        {
          words: "quarantine",
          headword: "Waiting row",
          qualifier: "a Phase 13 money-matching term",
        },
        { words: "reversal", headword: "Import reversal" },
        { words: "Undo import", headword: "Prepare reversal" },
      ]),
    );
  });

  it("passes every ratified string", () => {
    const { headwords } = readGlossary();

    expect(
      copyProblems(ratifiedCopy(headwords).map((text) => ({ text }))),
    ).toEqual([]);
  });

  it.each([
    "Done",
    "Failed",
    "Reversal prepared",
    "Entered in error",
    "readiness census",
    "Source Snapshot Manifest",
    "reversal deadline",
    "Each phone column has a default country.",
    "You can ask for one 14-day extension.",
    "Your Practice runs stay on the Switch tab.",
    "People imports and Gift files are listed here.",
    "2 Waiting rows",
    "Prepare reversal is the way to take them back.",
    "Open Data Tools.",
    "Remembered mappings",
  ])("passes %j", (text) => {
    expect(problems(text)).toEqual([]);
  });

  it.each([
    "Undo import",
    "undo  import",
    "import wizard",
    "completed with errors",
    "dry run",
    "Start a dry-run",
    "import center",
    "data management",
    "migration hub",
    "Data tools",
    "Open Data tools to start.",
    "The run finished.",
    "Two batches are waiting.",
    "Error",
    "3 errors in this file",
    "Map your columns",
    "We mapped 4 columns",
    "Dedupe people",
    "Upsert people",
  ])("refuses %j anywhere", (text) => {
    expect(problems(text)).not.toEqual([]);
  });

  it.each([
    "Start a people import",
    "People Import",
    "PEOPLE IMPORTS",
    "People-import",
    "people\u2010import",
    "people\u2011import",
    "People\u2013import",
    "peo\u00ADple import",
    "Upload a gift file",
    "Gift-file",
    "Gift Files",
    "Start a practice run",
    "Practice-runs",
    "3 waiting rows",
    "Waiting Row",
    "prepare reversal",
    "Prepare Reversal",
    "Prepare-reversal",
  ])("refuses %j, which spells a fixed term another way", (text) => {
    expect(problems(text).join("\n")).toContain("instead of");
  });

  it.each([
    "This gift is in a Gift batch.",
    "3 draft gift batches",
    "Gift batch",
    "Draft gift batch",
    "Create 3 draft gift batches: 214 gifts, $18,440.00",
    `Create 1 draft gift batch: 2 gifts, $40.00. ${NOTHING_POSTED}`,
    NOTHING_POSTED,
  ])("keeps %j to the texts of a Gift file", (text) => {
    expect(problems(text, "Gift file")).toEqual([]);
    expect(problems(text)).not.toEqual([]);
    expect(problems(text, "People import")).not.toEqual([]);
  });

  it.each([
    "This Gift file is a gift batch.",
    "This Gift file is 1 gift batch.",
    "Each row is a draft gift batch.",
    "Rename this Gift batch",
    "Upload a gift batch",
    "This import is in a Gift batch.",
    "This batch is ready.",
    "Nothing is posted until someone posts these batches in Contributions.",
    "Nothing is posted and no receipts are sent until someone posts these batches.",
    NOTHING_POSTED.toLowerCase(),
  ])("refuses %j in the texts of a Gift file too", (text) => {
    expect(problems(text, "Gift file").join("\n")).toContain("batch");
  });

  it.each([
    "done",
    "failed",
    "error",
    "default",
    "defaults",
    "deadline",
    "quarantine",
    "extension",
    "census",
    "preview",
    "snapshot",
    "staging",
    "transfer",
    "alias",
    "ended",
    "blocked",
    "reversal",
  ])("refuses the one-concept word %j outside the allowlist", (word) => {
    expect(problems(`This import has a ${word} here.`)).not.toEqual([]);
  });

  it("keeps a qualified alternative to the term it belongs to", () => {
    const text = "Ask someone with permission.";

    expect(problems(text)).toEqual([]);
    expect(problems(text, "Adopted email permission")).toEqual([
      `${JSON.stringify(text)} uses "permission" (bare; collides with root \`Permission\`), avoided for Adopted email permission`,
    ]);
    expect(problems(text, "Not a term")).toEqual([
      `${JSON.stringify(text)} names Not a term, which is not a glossary term`,
    ]);
  });

  it("refuses every unqualified multi-word alternative anywhere", () => {
    const entries = readGlossary().avoid.filter(
      ({ words, qualifier }) => words.includes(" ") && qualifier === undefined,
    );

    expect(entries.length).toBeGreaterThan(100);
    expect(
      entries.filter(
        (entry) =>
          scopeOf(entry) !== "anywhere" ||
          problems(`Now: ${entry.words}.`).length === 0,
      ),
    ).toEqual([]);
  });
});
