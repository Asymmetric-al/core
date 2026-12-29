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
