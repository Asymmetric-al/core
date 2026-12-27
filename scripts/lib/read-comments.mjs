import { parseSync } from "oxc-parser";

import { bannedIn, mayHoldComments, parseSource } from "./source-comments.mjs";

function language(file) {
  if (/\.d\.[cm]?ts$/.test(file)) {
    return "dts";
  }

  if (/\.[cm]?ts$/.test(file)) {
    return "ts";
  }

  return file.endsWith(".tsx") ? "tsx" : "jsx";
}

export function commentsIn(text, file) {
  if (!mayHoldComments(text)) {
    return [];
  }

  const { comments, errors } = parseSync(file, text, {
    lang: language(file),
    sourceType: file.endsWith(".cjs") ? "commonjs" : "unambiguous",
  });

  const hasHtmlComment = comments.some(
    ({ start }) =>
      text.startsWith("<!--", start) || text.startsWith("-->", start),
  );

  if (hasHtmlComment) {
    return bannedIn(parseSource(text, file), text, file);
  }

  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}: ${errors[0].message}`);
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
