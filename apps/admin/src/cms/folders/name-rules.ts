import { budgetLimit } from "@asym/lib/cms/capacity-profile";

export const MAX_FOLDER_DEPTH = budgetLimit("folder.depth");
export const MAX_FOLDER_NAME_LENGTH = budgetLimit("folder.nameCharacters");
export const MAX_BULK_MOVE_ITEMS = budgetLimit("folder.moveItems");

export const FOLDER_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FolderNameValidation =
  | { ok: true; displayName: string; normalizedName: string }
  | { ok: false; error: string };

const CONTROL_CHARS = /[\p{Cc}\u2028\u2029]/u;
const FORBIDDEN_PATH_OR_MARKUP = /[\\/<>]/;
const INVISIBLE_CHARS = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;

export function normalizeFolderName(raw: string): string {
  return raw
    .normalize("NFKC")
    .replaceAll(INVISIBLE_CHARS, "")
    .trim()
    .replaceAll(/\s+/g, " ")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC");
}

export function validateFolderName(raw: string): FolderNameValidation {
  if (CONTROL_CHARS.test(raw)) {
    return {
      ok: false,
      error: "Folder names can’t contain line breaks or control characters.",
    };
  }

  if (FORBIDDEN_PATH_OR_MARKUP.test(raw)) {
    return {
      ok: false,
      error: "Folder names can’t contain slashes or angle brackets.",
    };
  }

  const displayName = raw.normalize("NFKC").trim().replaceAll(/\s+/g, " ");
  const normalizedName = normalizeFolderName(displayName);

  if (normalizedName.length === 0) {
    return { ok: false, error: "Enter a folder name." };
  }

  if (normalizedName === "." || normalizedName === "..") {
    return { ok: false, error: "Choose a descriptive folder name." };
  }

  if (displayName.length > MAX_FOLDER_NAME_LENGTH) {
    return {
      ok: false,
      error: `Use at most ${MAX_FOLDER_NAME_LENGTH} characters for a folder name.`,
    };
  }

  return { ok: true, displayName, normalizedName };
}
