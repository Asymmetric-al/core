import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";

import { git } from "./quality-base.mjs";
import { bannedIn, mayHoldComments, parseSource } from "./source-comments.mjs";

function language(file) {
  if (/\.d\.(?:[cm]?ts|[^/\\]*\.ts)$/.test(file)) {
    return "dts";
  }

  if (/\.[cm]?ts$/.test(file)) {
    return "ts";
  }

  return file.endsWith(".tsx") ? "tsx" : "jsx";
}

function canRetryAsCommonJs(file, result, { root = process.cwd(), base } = {}) {
  if (file.endsWith(".cts")) {
    return true;
  }

  if (!file.endsWith(".js") || result.module.hasModuleSyntax) {
    return false;
  }

  const parts = file.split("/");

  const manifests = parts.map((_, index) =>
    path.posix.join(...parts.slice(0, index), "package.json"),
  );

  const list = ["ls-tree", "--name-only", "-z", base, "--", ...manifests];
  const tracked = base ? git(root, list).split("\0") : null;

  const manifest = manifests.findLast((name) =>
    tracked ? tracked.includes(name) : existsSync(path.join(root, name)),
  );

  if (!manifest) {
    return true;
  }

  const contents = base
    ? git(root, ["show", `${base}:${manifest}`])
    : readFileSync(path.join(root, manifest), "utf-8");

  return JSON.parse(contents).type !== "module";
}

function separateComparisons(text, ast) {
  const starts = new Set(
    ast.tokens
      .filter((token) => token.value === "<")
      .map((token) => token.range[0]),
  );

  return text.replaceAll("<!--", (match, offset) =>
    starts.has(offset) ? "< !--" : match,
  );
}

export function commentsIn(text, file, options) {
  if (!mayHoldComments(text)) {
    return [];
  }

  const lang = language(file);
  let sourceType = file.endsWith(".cjs") ? "commonjs" : "unambiguous";
  let result = parseSync(file, text, { lang, sourceType });

  if (result.errors.length > 0 && canRetryAsCommonJs(file, result, options)) {
    sourceType = "commonjs";
    result = parseSync(file, text, { lang, sourceType });
  }

  const { comments } = result;

  const hasHtmlComment = comments.some(
    ({ start }) =>
      text.startsWith("<!--", start) || text.startsWith("-->", start),
  );

  const ctsComparison = hasHtmlComment && file.endsWith(".cts");

  let errors =
    hasHtmlComment && (sourceType !== "commonjs" || ctsComparison)
      ? parseSync(file, text, { lang, sourceType: "module" }).errors
      : result.errors;

  let ast;

  if (ctsComparison && errors.length > 0) {
    ast = parseSource(text, file);
    errors = parseSync(file, separateComparisons(text, ast), {
      lang,
      sourceType: "commonjs",
    }).errors;
  }

  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}: ${errors[0].message}`);
  }

  if (hasHtmlComment) {
    return bannedIn(ast ?? parseSource(text, file), text, file);
  }

  let line = 1;
  let cursor = 0;

  function position(offset) {
    const segment = text.slice(cursor, offset);
    line += segment.match(/\r\n|[\n\r\u2028\u2029]/gu)?.length ?? 0;
    cursor = offset;

    return { line };
  }

  const located = comments.map(({ type, value, start, end }) => ({
    type,
    value,
    range: [start, end],
    loc: { start: position(start), end: position(end) },
  }));

  return bannedIn({ comments: located }, text, file);
}
