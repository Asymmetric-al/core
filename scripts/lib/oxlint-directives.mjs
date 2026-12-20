import path from "node:path";

import { parseSource } from "./source-comments.mjs";

const directive = /^\s*oxlint-disable(?:-next-line|-line)?\b/u;
const namedRules = /^(?:@?\w[\w-]*\/)*\w[\w-]*$/u;
const issue = /\bAL-\d+\b/u;

const mockEvasionRules = new Set([
  "no-mock-evasion",
  "no-restricted-vi-methods",
]);

const format =
  "Name the rule and state the invariant and AL issue after --. Oracle suppressions are restricted to the reviewed boxed-string law.";

const mockEvasion =
  "No directive may switch off core-testing/no-mock-evasion or vitest/no-restricted-vi-methods, whatever its reason. Design section 4.5: a way around mock detection is never a repair.";

function switchesOffMockEvasion(text) {
  const [names] = text.split("--");

  return names
    .split(/[\s,]+/u)
    .some((name) => mockEvasionRules.has(name.split("/").at(-1)));
}

function justified(text) {
  const match = /^(.+?)\s+--\s+(.+)$/u.exec(text);

  if (!match) {
    return false;
  }

  const [, names, reason] = match;

  if (!names.split(",").every((name) => namedRules.test(name.trim()))) {
    return false;
  }

  if (!issue.test(reason)) {
    return false;
  }

  const invariant = reason
    .replaceAll(/\bAL-\d+\b/gu, "")
    .replaceAll(/\bTODO\b/giu, "")
    .trim();

  const words = invariant.match(/\p{L}+/gu) ?? [];

  return (
    words.length >= 2 &&
    !/^(?:fix later|fix me|add reason|explain later)$/iu.test(words.join(" "))
  );
}

export function invalidOxlintDirectives(text, file) {
  if (!text.includes("oxlint-disable")) {
    return [];
  }

  const { comments } = parseSource(text, file);
  const oracle = path.matchesGlob(file, "**/tests/oracles/**/*.oracle.ts");

  return comments.flatMap(({ value, loc, range }) => {
    const match = directive.exec(value);

    if (!match) {
      return [];
    }

    const [line] = value.slice(match[0].length).split(/[\r\n\u2028\u2029]/u);

    if (switchesOffMockEvasion(line)) {
      return [{ line: loc.start.line, message: mockEvasion }];
    }

    if (!justified(line.trim())) {
      return [{ line: loc.start.line, message: format }];
    }

    if (!oracle) {
      return [];
    }

    const boxedSubrole =
      file === "packages/auth/tests/oracles/capability-grants.oracle.ts" &&
      match[0].trim() === "oxlint-disable-next-line" &&
      line.trim().startsWith("no-new-wrappers, unicorn/new-for-builtins -- ") &&
      /^\r?\n[ \t]*return unknownRow\("staff", new String\(entry\.value\)\);[ \t]*(?:\r?\n|$)/u.test(
        text.slice(range[1]),
      );

    return boxedSubrole ? [] : [{ line: loc.start.line, message: format }];
  });
}
