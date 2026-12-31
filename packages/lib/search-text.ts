const PLAIN_LETTERS = new Map([
  ["ø", "o"],
  ["ł", "l"],
  ["đ", "d"],
  ["ð", "d"],
  ["ħ", "h"],
  ["ŧ", "t"],
  ["ı", "i"],
  ["ɓ", "b"],
  ["ɗ", "d"],
  ["ƙ", "k"],
  ["ƴ", "y"],
  ["ŋ", "n"],
  ["ɛ", "e"],
  ["ɔ", "o"],
  ["ς", "σ"],
]);

export function foldForSearch(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(
      /[øłđðħŧıɓɗƙƴŋɛɔς]/gu,
      (letter) => PLAIN_LETTERS.get(letter) ?? letter,
    )
    .replaceAll(/([a-z])[\u0300-\u036F]+/gu, "$1")
    .normalize("NFC")
    .replaceAll(/[\u200C\u200D]/gu, "")
    .replaceAll(/([a-z])[\u0300-\u036F]+/gu, "$1");
}

const STRIPPED =
  /[\u007F-\u0084\u0086-\u009F\u00AD\u061C\u070F\u115F\u1160\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{13430}-\u{1343F}\u{13441}-\u{13442}\u{1BCA0}-\u{1BCA3}\u{1D159}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|[\u034F\u17B4\u17B5\u180B-\u180F\uFE00-\uFE0F]/gu;

const SPACES =
  /[\t\n\v\f\r\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/gu;

function stripAsciiControls(value: string) {
  let result = "";

  for (const char of value) {
    const code = char.codePointAt(0);

    if (
      code !== undefined &&
      ((code >= 0x01 && code <= 0x08) || (code >= 0x0e && code <= 0x1f))
    ) {
      continue;
    }

    result += char;
  }

  return result;
}

export function normalizeSafetyText(value: string) {
  return stripAsciiControls(value)
    .replaceAll(STRIPPED, "")
    .normalize("NFC")
    .replaceAll(SPACES, " ")
    .trim();
}
