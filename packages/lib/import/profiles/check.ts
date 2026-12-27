import type { ImportTargetField } from "../text";
import type {
  ImportFileCheck,
  ImportFileFacts,
  ImportFileTooLarge,
  ImportProfile,
} from "./types";

const GIGABYTE = 1_000_000_000;
const MEGABYTE = 1_000_000;

export function checkImportFile(
  profile: ImportProfile,
  { type, sizeBytes }: ImportFileFacts,
  fields: readonly ImportTargetField[],
): ImportFileCheck {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new TypeError("A file size must be a whole number of zero or more");
  }

  if (!Object.hasOwn(profile.maxFileBytes, type)) {
    throw new TypeError("This import file type is not known");
  }

  const { id, version, purpose, bounds, maxFileBytes } = profile;

  const facts = {
    profileId: id,
    profileVersion: version,
    type,
    sizeBytes,
    limitBytes: maxFileBytes[type],
  };

  if (sizeBytes > facts.limitBytes) {
    return { ok: false, code: "file_too_large", ...facts };
  }

  if (type === "xlsx") {
    return { ok: false, code: "format_not_readable", ...facts };
  }

  return {
    ok: true,
    ...facts,
    type,
    target: { id, version, purpose, fields, bounds },
  };
}

function inWords(bytes: number, round: (value: number) => number): string {
  const [unit, name] = bytes >= GIGABYTE ? [GIGABYTE, "GB"] : [MEGABYTE, "MB"];

  return `${round(bytes / (unit / 10)) / 10} ${name}`;
}

export function importFileTooLargeText({
  sizeBytes,
  limitBytes,
}: ImportFileTooLarge): string {
  const size = inWords(sizeBytes, Math.ceil);
  const limit = inWords(limitBytes, Math.floor);

  return `This file is ${size}. The limit is ${limit}. Export by year or split the file.`;
}
