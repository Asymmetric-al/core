export const LOCKED_ROOM_FIELDS = [
  "legal_name",
  "real_country",
  "precise_location",
  "real_photo_ref",
] as const;

export const LOCKED_ROOM_TABLE = "party_restricted";

function foldKey(key: string): string {
  return key.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

const LOCKED_ROOM_KEYS: ReadonlySet<string> = new Set(
  [...LOCKED_ROOM_FIELDS, LOCKED_ROOM_TABLE].map(foldKey),
);

export function isLockedRoomKey(key: string): boolean {
  const field = key.split(/[.:[/]/).at(-1) ?? "";

  return LOCKED_ROOM_KEYS.has(foldKey(field.replace(/^p_/i, "")));
}
