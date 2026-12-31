import ts from "typescript";
import { describe, expect, it } from "vitest";

import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  DOMAIN,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";

const sources = repositorySources();

const namesByFile = new Map(
  [...phase30Files(sources).modules].map((file) => {
    const names = new Set<string>();

    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
        names.add(node.text);
      }

      ts.forEachChild(node, visit);
    };

    visit(parse(file, sources.get(file) ?? ""));

    return [file, names];
  }),
);

const naming = (name: string) =>
  [...namesByFile]
    .flatMap(([file, names]) => (names.has(name) ? [file] : []))
    .toSorted();

describe("#2586 one step writes a row and keeps what it changed", () => {
  it.each([
    "addPerson",
    "fillInPerson",
    "replacePersonFields",
    "clearPersonField",
    "restrictPerson",
    "addToHousehold",
    "keepOptInEvidence",
  ])("names %s nowhere else", (port) => {
    expect(naming(port)).toEqual([
      `${DOMAIN}import-owners.ts`,
      `${DOMAIN}row-writer.ts`,
    ]);
  });

  it("is taken by the import and by the review of a held row", () => {
    expect(naming("applyImportRow")).toEqual([
      `${DOMAIN}held-review-job.ts`,
      `${DOMAIN}people-import-job.ts`,
      `${DOMAIN}row-writer.ts`,
    ]);
  });

  it("has no live owner yet, so no real person is written", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });
});
