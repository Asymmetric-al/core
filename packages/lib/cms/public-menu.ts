export const MAX_LABEL = 60;
export const MAX_MENU_ITEMS = 12;
export const UNSHOWABLE = /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u;

export function codePointCount(value: string): number {
  let count = 0;

  for (
    let index = 0;
    index < value.length;
    index += (value.codePointAt(index) ?? 0) > 65_535 ? 2 : 1
  ) {
    count += 1;
  }

  return count;
}

export function shownText(
  value: string | null,
  maxLength: number,
): string | null {
  const trimmed = value?.trim() ?? "";

  if (trimmed === "") {
    return null;
  }

  if (codePointCount(trimmed) > maxLength || UNSHOWABLE.test(trimmed)) {
    return null;
  }

  return trimmed;
}
