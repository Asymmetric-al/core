import ts from "typescript";
import { describe, expect, it } from "vitest";

import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { LIVE_PEOPLE_CORRECTION } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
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

describe("#2586 preparing an Import reversal", () => {
  const reading = (pattern: RegExp) =>
    [...sources]
      .flatMap(([file, text]) => (pattern.test(text) ? [file] : []))
      .toSorted();

  it.each([
    { button: "prepare", pattern: /\bprepareReversal\b/ },
    { button: "confirm", pattern: /\bconfirmReversal\b/ },
    { button: "stop", pattern: /\bstopReversal\b/ },
    { button: "resume", pattern: /\bresumeReversal\b/ },
  ])("is reached from Mission Control only: $button", ({ button, pattern }) => {
    expect(reading(pattern)).toEqual([
      `apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/${button}/route.ts`,
      "apps/admin/features/data-tools/import-page/import-api.ts",
      "apps/admin/features/data-tools/import-page/reversal-press.tsx",
      `${DOMAIN}import-handlers.ts`,
      `${DOMAIN}import-routes.ts`,
    ]);
  });

  it("has its commands made in one place", () => {
    expect(reading(/\bcreateReversalCommands\b/)).toEqual([
      `${DOMAIN}import-handlers.ts`,
      `${DOMAIN}reversal-commands.ts`,
    ]);
  });

  it("reaches the database through one guarded opening", () => {
    expect(reading(/\bprepare_import_reversal\b/)).toEqual([
      "packages/api/src/identity/tenant-guard.ts",
    ]);
    expect(reading(/\bopenImportReversal\b/)).toEqual([
      `${DOMAIN}reversal-commands.ts`,
      `${DOMAIN}reversal-queries.ts`,
      "packages/api/src/identity/index.ts",
      "packages/api/src/identity/tenant-guard.ts",
    ]);
  });

  it("has no live part of People yet, so nobody can prepare one", () => {
    expect(LIVE_PEOPLE_CORRECTION).toBeUndefined();
    expect(reading(/\bLIVE_PEOPLE_CORRECTION\b/)).toEqual([
      `${DOMAIN}people-reversal.ts`,
      `${DOMAIN}reversal-commands.ts`,
      `${DOMAIN}reversal-families.ts`,
      `${DOMAIN}reversal-job.ts`,
      `${DOMAIN}reversal-queries.ts`,
    ]);
  });
});
