const REMOVED =
  /[\u0001-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F\u00AD\u061C\u070F\u115F\u1160\u200B-\u200F\u202A-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF0-\uFFFB\u{13430}-\u{1343F}\u{13441}-\u{13442}\u{1BCA0}-\u{1BCA3}\u{1D159}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|[\u034F\u17B4\u17B5\u180B-\u180F\uFE00-\uFE0F]/gu;

const WHITESPACE_ONLY =
  /^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]*$/u;

export function normalizesToNothing(value: string): boolean {
  return WHITESPACE_ONLY.test(value.replaceAll(REMOVED, "").normalize("NFC"));
}
