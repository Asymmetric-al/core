const ESCAPED =
  /[&<>"]|(?![\t\n\u007F-\u009F])[\p{Cc}\uFFFE\uFFFF]|_(?=x[0-9A-Fa-f]{4}(?:_|(?![\t\n\u007F-\u009F])[\p{Cc}\uFFFE\uFFFF]))/gu;

const MARKUP = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
]);

function escapeCharacter(character: string): string {
  const code = character.codePointAt(0)?.toString(16).toUpperCase() ?? "";

  return MARKUP.get(character) ?? `_x${code.padStart(4, "0")}_`;
}

const HALF_CHARACTER = /\p{Cs}/u;

export const holdsHalfCharacter = (text: string) => HALF_CHARACTER.test(text);

export function escapeText(text: string): string {
  return text.replaceAll(ESCAPED, escapeCharacter);
}
