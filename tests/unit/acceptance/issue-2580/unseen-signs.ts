const SHOWS_NOTHING = /[\s\p{Cc}\p{Default_Ignorable_Code_Point}]/u;
const ALSO_EMPTY = new Set([0x28_00, 0xff_f9, 0xff_fa, 0xff_fb]);
const LAST = 0x10_ff_ff;

const isUnseen = (sign: number): boolean =>
  ALSO_EMPTY.has(sign) || SHOWS_NOTHING.test(String.fromCodePoint(sign));

const signs = Array.from({ length: LAST }, (_none, index) => index + 1);
const unseen = signs.filter((sign) => isUnseen(sign));
const beside = new Set(unseen.flatMap((sign) => [sign - 1, sign + 1]));

export const EVERY_UNSEEN_SIGN = Array.from(unseen, (sign) =>
  String.fromCodePoint(sign),
).join("");

export const SEEN_BESIDE_THEM: readonly string[] = [...beside].flatMap((sign) =>
  sign > 0 && !isUnseen(sign) ? [String.fromCodePoint(sign)] : [],
);
