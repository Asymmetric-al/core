export const BLANK_ALIASES = [
  [0x20_0b],
  [0x20_60],
  [0xfe_ff],
  [0x00_ad],
  [0x03_4f],
  [0x06_1c],
  [0x11_5f],
  [0x18_0e],
  [0x20_0e],
  [0x20_2e],
  [0x28_00],
  [0x31_64],
  [0xfe_0f],
  [0xff_a0],
  [0x1_d1_73],
  [0xe_00_41],
  [0x00_a0],
  [0x30_00],
  [0x20_28],
  [0x00_09],
  [0x00_20, 0x00_09, 0x20_0b, 0x00_a0, 0xfe_ff, 0x20_60, 0xe_00_41, 0x00_20],
].map((points) => String.fromCodePoint(...points));

export const REAL_ALIAS = `${String.fromCodePoint(0x20_0b)}Oak${String.fromCodePoint(0x00_a0)}Two${String.fromCodePoint(0x20_60, 0x00_09)}`;

export function codePoints(text: string) {
  return Array.from(text, (c) => {
    const point = c.codePointAt(0);

    if (point === undefined) {
      throw new TypeError("Expected a Unicode character");
    }

    return `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;
  }).join(" ");
}
