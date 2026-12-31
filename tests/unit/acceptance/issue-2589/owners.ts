import { createFamilyRoutes } from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import { RECORD_FAMILIES } from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import type {
  CorrectionOwners,
  FamilyRoutes,
  OwnerPages,
} from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import type { RecordFamily } from "../../../../packages/api/src/admin/imports-migration/reversal-groups";

const works = async () => await Promise.resolve(true);

const pages = (tool: string): OwnerPages => ({
  works,
  linksTo: async (_viewer, references) =>
    await Promise.resolve(
      references.map((id) => ({ sight: "seen", path: `/${tool}/${id}` })),
    ),
});

export const WORKING_OWNERS = {
  people: { works },
  website: pages("web-studio"),
  gift_batches: pages("contributions/batches"),
  giving_history: pages("contributions/history"),
  recurring_tail: pages("recurring"),
  notes: pages("notes"),
  interactions: pages("interactions"),
  files: pages("files"),
  applications: pages("applications"),
  care: pages("care"),
  created_fields: pages("fields"),
} as const satisfies CorrectionOwners;

export type OwnerName = keyof typeof WORKING_OWNERS;

export const WORKING_ROUTES = createFamilyRoutes(WORKING_OWNERS);

export const routesWith = (owners: CorrectionOwners): FamilyRoutes =>
  createFamilyRoutes({ ...WORKING_OWNERS, ...owners });

export const routesWithout = (family: RecordFamily): FamilyRoutes =>
  new Map(
    RECORD_FAMILIES.flatMap((name) => {
      const route = WORKING_ROUTES.get(name);

      return name === family || route === undefined ? [] : [[name, route]];
    }),
  );
