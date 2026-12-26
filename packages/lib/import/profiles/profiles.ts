import { deepFreeze } from "../text/deep-freeze";
import type { ImportProfile, ImportProfiles } from "./types";

export function createImportProfiles(
  profiles: readonly ImportProfile[],
): ImportProfiles {
  const versions = deepFreeze(structuredClone(profiles));

  const newestById = new Map(versions.map((profile) => [profile.id, profile]));

  const current = (id: string) => {
    const newest = newestById.get(id);

    if (newest === undefined) {
      throw new TypeError("This import profile is not registered");
    }

    return newest;
  };

  const exact = (id: string, version: string) => {
    const { id: known } = current(id);

    const found = versions.find(
      (profile) => profile.id === known && profile.version === version,
    );

    if (found === undefined) {
      throw new TypeError("This import profile version is not registered");
    }

    return found;
  };

  return Object.freeze({ versions, current, exact });
}
