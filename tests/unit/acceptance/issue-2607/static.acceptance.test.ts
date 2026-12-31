import { describe, expect, it } from "vitest";

import { DATA_TOOLS_STRINGS } from "../issue-2545/data-tools-strings";
import {
  importsOf,
  inPhase30Folder,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";

const MOVES_MONEY =
  /\b(?:refund|void)(?:s|ed|ing)?\b|\b(?:reverse|undo)\b[^.]*\b(?:gift|payment|donation|charge)s?\b/i;

const MONEY_FOLDERS =
  /^packages\/api\/src\/(?:admin\/contribution-operations|donate|donations|giving|stripe)\//;

const MONEY_ADDRESS = /contribution-operations|\/(?:refund|void)s?\b/;

const sources = repositorySources();

const dataTools = [...sources].filter(([file]) => inPhase30Folder(file));

describe("#2607 money and an Import reversal", () => {
  it("no words of Data Tools offer to refund, void or reverse a gift", () => {
    expect(
      DATA_TOOLS_STRINGS.flatMap(({ text }) =>
        MOVES_MONEY.test(text) ? [text] : [],
      ),
    ).toEqual([]);
  });

  it.each([
    "Refund these gifts",
    "Void this payment",
    "Reverse this gift",
    "Undo the donations of this import",
    "3 gifts were refunded.",
  ])("would find “%s”", (text) => {
    expect(text).toMatch(MOVES_MONEY);
  });

  it.each([
    "Prepare reversal",
    "You can reverse this import until 31 March 2027.",
    "These gifts are corrected in Contributions.",
  ])("allows “%s”", (text) => {
    expect(text).not.toMatch(MOVES_MONEY);
  });

  it("no part of Data Tools reaches what charges, refunds or voids", () => {
    expect(dataTools.length).toBeGreaterThan(100);
    expect(
      dataTools.flatMap(([file, text]) =>
        importsOf(text).flatMap((specifier) => {
          const imported = resolve(sources, file, specifier) ?? specifier;

          return MONEY_FOLDERS.test(imported) ? [`${file}: ${specifier}`] : [];
        }),
      ),
    ).toEqual([]);
  });

  it("no part of Data Tools names an address that refunds or voids", () => {
    expect(
      dataTools.flatMap(([file, text]) =>
        MONEY_ADDRESS.test(text) ? [file] : [],
      ),
    ).toEqual([]);
  });
});
