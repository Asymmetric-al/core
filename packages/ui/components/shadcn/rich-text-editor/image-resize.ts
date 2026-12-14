import { isNumeric, isText } from "../../../lib/guards";

export const IMAGE_RESIZE_MIN_PX = 150;

export function resolveImageResizeAriaValues({
  currentWidthPx,
  maxWidthPx,
}: {
  currentWidthPx: number;
  maxWidthPx: number;
}) {
  const min = IMAGE_RESIZE_MIN_PX;

  const finiteMax =
    Number.isFinite(maxWidthPx) && maxWidthPx > 0
      ? maxWidthPx
      : Math.max(currentWidthPx, min);

  const max = Math.max(min, finiteMax);
  const now = Math.min(Math.max(currentWidthPx, min), max);

  return { min, max, now };
}

const SAFE_IMAGE_WIDTH = /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|%)?$/i;

type ImageWidthAttribute = number | string | null | undefined;

export function isImageWidthAttribute(
  value: unknown,
): value is ImageWidthAttribute {
  return (
    value === null || value === undefined || isNumeric(value) || isText(value)
  );
}

export function normalizeImageWidth(value: ImageWidthAttribute): string {
  if (isNumeric(value) && Number.isFinite(value) && value > 0) {
    return `${value}px`;
  }

  if (isText(value)) {
    const normalizedValue = value.trim();

    if (!normalizedValue || !SAFE_IMAGE_WIDTH.test(normalizedValue)) {
      return "100%";
    }

    const lower = normalizedValue.toLowerCase();
    const numeric = Number.parseFloat(lower);

    if (!Number.isFinite(numeric) || numeric <= 0) {
      return "100%";
    }

    if (lower.endsWith("%")) {
      return numeric <= 100 ? lower : "100%";
    }

    if (lower.endsWith("px")) {
      return lower;
    }

    return `${lower}px`;
  }

  return "100%";
}
