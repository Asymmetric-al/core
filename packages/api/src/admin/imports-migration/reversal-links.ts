import type { AccessSubject } from "./access-subject";
import type { SeenLink } from "./import-owners";
import { readLinks } from "./record-sight";
import type { FamilyRoutes, OwnerPages } from "./reversal-families";
import type { RecordFamily } from "./reversal-groups";

export type OwnerSight = SeenLink | { readonly sight: "unknown" };

export interface OwnedItem {
  readonly family: RecordFamily;
  readonly reference: string;
}

const UNKNOWN: OwnerSight = { sight: "unknown" };

const placeOf = ({ family, reference }: OwnedItem) => `${family}/${reference}`;

async function linksOf(
  owner: OwnerPages | undefined,
  viewer: AccessSubject,
  references: readonly string[],
): Promise<readonly OwnerSight[] | undefined> {
  if (owner === undefined) {
    return undefined;
  }

  try {
    return await readLinks(
      references,
      async (ids) => await owner.linksTo(viewer, ids),
    );
  } catch {
    return undefined;
  }
}

function firstSeen(sights: readonly OwnerSight[]): OwnerSight {
  return (
    sights.find(({ sight }) => sight === "seen") ??
    sights.find(({ sight }) => sight === "unknown") ??
    sights[0] ??
    UNKNOWN
  );
}

export async function readOwnerSights(
  routes: FamilyRoutes,
  viewer: AccessSubject,
  items: readonly OwnedItem[],
): Promise<(item: OwnedItem) => OwnerSight> {
  const families = [...new Set(items.map(({ family }) => family))];

  const answers = await Promise.all(
    families.map(async (family) => {
      const route = routes.get(family);

      const references = [
        ...new Set(
          items.flatMap((item) =>
            item.family === family ? [item.reference] : [],
          ),
        ),
      ];

      const found =
        route?.path === "plan" || route?.path === "link"
          ? await Promise.all(
              [...route.owners.values()].map(
                async (owner) => await linksOf(owner, viewer, references),
              ),
            )
          : [];

      return references.map(
        (reference, index) =>
          [
            placeOf({ family, reference }),
            firstSeen(found.map((links) => links?.[index] ?? UNKNOWN)),
          ] as const,
      );
    }),
  );

  const known = new Map(answers.flat());

  return (item) => known.get(placeOf(item)) ?? UNKNOWN;
}
