const REMOVED_RANGES: readonly (readonly [number, number])[] = [
  [0x00_01, 0x00_08],
  [0x00_0e, 0x00_1f],
  [0x00_7f, 0x00_84],
  [0x00_86, 0x00_9f],
  [0x00_ad, 0x00_ad],
  [0x03_4f, 0x03_4f],
  [0x06_1c, 0x06_1c],
  [0x07_0f, 0x07_0f],
  [0x11_5f, 0x11_60],
  [0x17_b4, 0x17_b5],
  [0x18_0b, 0x18_0f],
  [0x20_0b, 0x20_0f],
  [0x20_2a, 0x20_2e],
  [0x20_60, 0x20_6f],
  [0x28_00, 0x28_00],
  [0x31_64, 0x31_64],
  [0xfe_00, 0xfe_0f],
  [0xfe_ff, 0xfe_ff],
  [0xff_a0, 0xff_a0],
  [0xff_f0, 0xff_fb],
  [0x1_34_30, 0x1_34_3f],
  [0x1_34_41, 0x1_34_42],
  [0x1_bc_a0, 0x1_bc_a3],
  [0x1_d1_59, 0x1_d1_59],
  [0x1_d1_73, 0x1_d1_7a],
  [0xe_00_00, 0xe_0f_ff],
];

const WHITESPACE_RANGES: readonly (readonly [number, number])[] = [
  [0x00_09, 0x00_0d],
  [0x00_20, 0x00_20],
  [0x00_85, 0x00_85],
  [0x00_a0, 0x00_a0],
  [0x16_80, 0x16_80],
  [0x20_00, 0x20_0a],
  [0x20_28, 0x20_29],
  [0x20_2f, 0x20_2f],
  [0x20_5f, 0x20_5f],
  [0x30_00, 0x30_00],
];

function inRanges(
  codePoint: number,
  ranges: readonly (readonly [number, number])[],
): boolean {
  return ranges.some(([start, end]) => codePoint >= start && codePoint <= end);
}

export function normalizesToNothing(value: string): boolean {
  let kept = "";

  for (const char of value) {
    const codePoint = char.codePointAt(0);

    if (codePoint !== undefined && !inRanges(codePoint, REMOVED_RANGES)) {
      kept += char;
    }
  }

  for (const char of kept.normalize("NFC")) {
    const codePoint = char.codePointAt(0);

    if (codePoint === undefined || !inRanges(codePoint, WHITESPACE_RANGES)) {
      return false;
    }
  }

  return true;
}
