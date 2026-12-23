import type { ImportProfileEntry, ImportProfiles } from "./types";

function deepFreeze<Value>(value: Value): Value {
  if (value instanceof Object) {
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }

    Object.freeze(value);
  }

  return value;
}

export function createImportProfiles(
  entries: readonly ImportProfileEntry[],
): ImportProfiles {
  const registered = deepFreeze(structuredClone(entries));

  const versionsOf = (id: string) => {
    const entry = registered.find((candidate) => candidate.id === id);

    if (entry === undefined) {
      throw new TypeError("This import profile is not registered");
    }

    return entry.versions;
  };

  return Object.freeze({
    versions: Object.freeze(registered.flatMap(({ versions }) => versions)),
    current: (id: string) => {
      const versions = versionsOf(id);

      return versions.at(-1) ?? versions[0];
    },
    exact: (id: string, version: string) => {
      const found = versionsOf(id).find(
        (candidate) => candidate.version === version,
      );

      if (found === undefined) {
        throw new TypeError("This import profile version is not registered");
      }

      return found;
    },
  });
}
