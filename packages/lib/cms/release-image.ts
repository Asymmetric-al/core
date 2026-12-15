export type ReleaseImage = { assetId: string; alt: string };

const ASSET_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isReleaseAssetId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length === 36 && ASSET_ID.test(value)
  );
}

type ReleaseImageAlt = string | number | null | undefined;

function isStringValue(value: ReleaseImageAlt): value is string {
  return typeof value === "string";
}

function isReleaseAssetText(value: string | null | undefined): value is string {
  return (
    typeof value === "string" && value.length === 36 && ASSET_ID.test(value)
  );
}

export function readReleaseImage(
  assetId: string | null | undefined,
  alt: ReleaseImageAlt,
): ReleaseImage | null {
  return isReleaseAssetText(assetId)
    ? { assetId, alt: isStringValue(alt) ? alt : "" }
    : null;
}
