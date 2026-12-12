import { parseSource } from "./source-comments.mjs";

const directive = /^\s*oxlint-disable(?:-next-line|-line)?\b/u;
const namedRules = /^(?:@?[\w-]+\/)*[\w-]+$/u;
const issue = /\bAL-\d+\b/u;

function justified(text) {
  const match = /^(.+?)\s+--\s+(.+)$/u.exec(text);
  if (!match) return false;
  const [, names, reason] = match;
  if (!names.split(",").every((name) => namedRules.test(name.trim())))
    return false;
  if (!issue.test(reason)) return false;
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
  if (!text.includes("oxlint-disable")) return [];
  const { comments } = parseSource(text, file);
  return comments.flatMap(({ value, loc }) => {
    const match = directive.exec(value);
    if (!match) return [];
    const [line] = value.slice(match[0].length).split(/[\r\n\u2028\u2029]/u);
    return justified(line.trim()) ? [] : [loc.start.line];
  });
}
