export const NAME_LENGTH = 200;

const TURNS_TEXT = /[\p{Bidi_Control}\p{Surrogate}]/gu;
const GAPS = /[\s\p{Cc}]+/gu;

const UNSEEN_SIGNS = [
  String.raw`\u{0000}-\u{0020}`,
  String.raw`\u{007F}-\u{00A0}`,
  String.raw`\u{00AD}`,
  String.raw`\u{034F}`,
  String.raw`\u{061C}`,
  String.raw`\u{115F}\u{1160}`,
  String.raw`\u{1680}`,
  String.raw`\u{17B4}\u{17B5}`,
  String.raw`\u{180B}-\u{180F}`,
  String.raw`\u{2000}-\u{200F}`,
  String.raw`\u{2028}-\u{202F}`,
  String.raw`\u{205F}-\u{206F}`,
  String.raw`\u{2800}`,
  String.raw`\u{3000}`,
  String.raw`\u{3164}`,
  String.raw`\u{FE00}-\u{FE0F}`,
  String.raw`\u{FEFF}`,
  String.raw`\u{FFA0}`,
  String.raw`\u{FFF0}-\u{FFFB}`,
  String.raw`\u{1BCA0}-\u{1BCA3}`,
  String.raw`\u{1D173}-\u{1D17A}`,
  String.raw`\u{E0000}-\u{E0FFF}`,
];

const SHOWN = new RegExp(`[^${UNSEEN_SIGNS.join("")}]`, "u");

export function tidyName(given: string): string {
  const name = given.replaceAll(TURNS_TEXT, "").replaceAll(GAPS, " ").trim();

  return SHOWN.test(name) ? name : "";
}

const TOO_LONG = new RegExp(`.{${NAME_LENGTH + 1}}`, "su");

export const isTooLong = (name: string): boolean => TOO_LONG.test(name);
