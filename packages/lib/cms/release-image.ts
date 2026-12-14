export type ReleaseImage = { assetId: string; alt: string };

const ASSET_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isReleaseAssetId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length === 36 && ASSET_ID.test(value)
  );
}

function isStringValue(value: unknown): value is string {
  return typeof value === "string";
}

export function readReleaseImage(
  assetId: unknown,
  alt: unknown,
): ReleaseImage | null {
  return isReleaseAssetId(assetId)
    ? { assetId, alt: isStringValue(alt) ? alt : "" }
    : null;
}
