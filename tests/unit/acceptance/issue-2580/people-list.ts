import { importAddress } from "../../../../apps/admin/features/data-tools/tabs";
import { createImportPeople } from "../../../../packages/api/src/admin/imports-migration/import-people";
import type { Stage } from "../issue-2557/harness";

export interface PeopleDirectory {
  readonly survivorOf: (personId: string) => string;
  readonly isErased: (personId: string) => boolean;
}

export interface PeopleList {
  readonly filter:
    | { readonly label: string; readonly back: string }
    | undefined;
  readonly people: readonly string[];
}

const NO_FILTER: PeopleList = { filter: undefined, people: [] };

export async function openPeopleList(
  { caller, owners, ports, queries }: Stage,
  { survivorOf, isErased }: PeopleDirectory,
  importId: string,
  tenantId?: string,
): Promise<PeopleList> {
  const viewer = caller(tenantId);
  const source = createImportPeople(ports);
  const found = new Set<string>();
  let after: string | undefined;

  do {
    const page = await source.read(viewer, importId, after);

    if (page.outcome === "refused") {
      return NO_FILTER;
    }

    for (const person of page.people) {
      const survivor = survivorOf(person);

      if (!isErased(survivor)) {
        found.add(survivor);
      }
    }

    after = page.nextAfter;
  } while (after !== undefined);

  const view = await queries.readImport(viewer, importId);

  if (view.outcome === "refused") {
    return NO_FILTER;
  }

  const sights = await owners.sightOf(viewer.subject, [...found]);

  return {
    filter: {
      label: `Added or changed by ${view.name}`,
      back: importAddress(importId),
    },
    people: sights
      .flatMap((sight) => (sight.sight === "seen" ? [sight.label] : []))
      .toSorted((one, other) => one.localeCompare(other)),
  };
}
