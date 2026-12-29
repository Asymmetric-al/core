export const NAME_LENGTH = 200;

const TURNS_TEXT = /[\p{Bidi_Control}\p{Surrogate}]/gu;
const GAPS = /[\s\p{Cc}]+/gu;
const SHOWN = /[^\s\p{Default_Ignorable_Code_Point}]/u;

export function tidyName(given: string): string {
  const name = given.replaceAll(TURNS_TEXT, "").replaceAll(GAPS, " ").trim();

  return SHOWN.test(name) ? name : "";
}

const TOO_LONG = new RegExp(`.{${NAME_LENGTH + 1}}`, "su");

export const isTooLong = (name: string): boolean => TOO_LONG.test(name);
