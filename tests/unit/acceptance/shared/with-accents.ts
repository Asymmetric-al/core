export const withAccents = (text: string) =>
  text.replaceAll(/[aeiou]/gi, (vowel) => `${vowel}\u0301`.normalize("NFC"));
