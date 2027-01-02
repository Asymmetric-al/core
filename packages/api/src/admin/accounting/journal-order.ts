export const compareText = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

export const compareTexts = (
  left: readonly string[],
  right: readonly string[],
): number => {
  const place = left.findIndex((text, index) => text !== right[index]);

  return place === -1
    ? left.length - right.length
    : compareText(left[place] ?? "", right[place] ?? "");
};

export const isSameCurrency = (left: string, right: string): boolean =>
  left.toUpperCase() === right.toUpperCase();
