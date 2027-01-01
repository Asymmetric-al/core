export const LOCKED_ROOM_FIELDS = [
  "legal_name",
  "real_country",
  "precise_location",
  "real_photo_ref",
] as const;

export const LOCKED_ROOM_TABLE = "party_restricted";

const TAX_ENTITY_NAMES = [
  "donor_legal_name",
  "donor_legal_name_missing",
  "issuer_legal_name",
  "needs_legal_name",
] as const;

function foldName(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

const FIELD_NAMES = LOCKED_ROOM_FIELDS.map(foldName);
const TABLE_NAME = foldName(LOCKED_ROOM_TABLE);
const TAX_NAMES: ReadonlySet<string> = new Set(TAX_ENTITY_NAMES.map(foldName));

export function isLockedRoomFieldName(name: string): boolean {
  const folded = foldName(name.replace(/^p_/i, ""));

  return (
    !TAX_NAMES.has(folded) &&
    FIELD_NAMES.some((field) => folded.includes(field))
  );
}

export function isLockedRoomKey(key: string): boolean {
  return key
    .split(/[.:[\]/]+/)
    .some(
      (name) =>
        isLockedRoomFieldName(name) || foldName(name).includes(TABLE_NAME),
    );
}
