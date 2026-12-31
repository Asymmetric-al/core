import type { AccessSubject } from "./data-tools-access";
import type { SeenLink } from "./import-owners";
import { LIVE_PEOPLE_CORRECTION } from "./people-reversal";

export const RECORD_FAMILIES = [
  "people",
  "gift_batches",
  "website_content",
  "giving_history",
  "recurring_gifts",
  "notes_and_files",
  "switch_fields",
  "retired_designations",
  "protections",
] as const;

export type RecordFamily = (typeof RECORD_FAMILIES)[number];

export type ReversalBucket = "ready" | "owner" | "stays";

export const WEBSITE_BUCKETS = {
  trash: "ready",
  restoring_revision: "ready",
  edited: "stays",
  referenced: "stays",
  scheduled: "stays",
  released: "stays",
  owner_domain: "owner",
} as const satisfies Readonly<Record<string, ReversalBucket>>;

export interface FamilyScope {
  readonly tenantId: string;
}

export interface OwnerCorrection {
  readonly works: (scope: FamilyScope) => Promise<boolean>;
}

export interface OwnerPages extends OwnerCorrection {
  readonly linksTo: (
    viewer: AccessSubject,
    references: readonly string[],
  ) => Promise<readonly SeenLink[]>;
}

export type RecordKind =
  | "notes"
  | "interactions"
  | "files"
  | "applications"
  | "care";

type PageOwner =
  | RecordKind
  | "website_content"
  | "gift_batches"
  | "giving_history"
  | "recurring_gifts"
  | "switch_fields";

export type CorrectionOwners = {
  readonly people?: OwnerCorrection | undefined;
} & { readonly [Owner in PageOwner]?: OwnerPages | undefined };

export type FamilyRoute =
  | {
      readonly path: "command";
      readonly buckets: readonly ReversalBucket[];
      readonly owners: ReadonlyMap<"people", OwnerCorrection | undefined>;
    }
  | {
      readonly path: "plan" | "link";
      readonly buckets: readonly ReversalBucket[];
      readonly owners: ReadonlyMap<PageOwner, OwnerPages | undefined>;
    }
  | {
      readonly path: "none";
      readonly buckets: readonly ReversalBucket[];
      readonly reason: "kept_for_history" | "never_removed";
    };

export type FamilyRoutes = ReadonlyMap<RecordFamily, FamilyRoute>;

export type FamilyUse =
  | {
      readonly family: Exclude<RecordFamily, "notes_and_files">;
      readonly records?: undefined;
    }
  | {
      readonly family: "notes_and_files";
      readonly records?: RecordKind | undefined;
    };

export type FamilyAnswer =
  | { readonly ok: true }
  | (FamilyUse & {
      readonly ok: false;
      readonly code: "unpublished" | "not_working";
    });

export function createFamilyRoutes(connected: CorrectionOwners): FamilyRoutes {
  const linked = (...names: readonly PageOwner[]): FamilyRoute => ({
    path: "link",
    buckets: ["owner"],
    owners: new Map(names.map((name) => [name, connected[name]])),
  });

  const rows = {
    people: {
      path: "command",
      buckets: ["ready", "stays"],
      owners: new Map([["people", connected.people]]),
    },
    gift_batches: linked("gift_batches"),
    website_content: {
      path: "plan",
      buckets: ["ready", "owner", "stays"],
      owners: new Map([["website_content", connected.website_content]]),
    },
    giving_history: linked("giving_history"),
    recurring_gifts: linked("recurring_gifts"),
    notes_and_files: linked(
      "notes",
      "interactions",
      "files",
      "applications",
      "care",
    ),
    switch_fields: linked("switch_fields"),
    retired_designations: {
      path: "none",
      buckets: ["stays"],
      reason: "kept_for_history",
    },
    protections: { path: "none", buckets: ["stays"], reason: "never_removed" },
  } as const satisfies Readonly<Record<RecordFamily, FamilyRoute>>;

  return new Map(RECORD_FAMILIES.map((family) => [family, rows[family]]));
}

export const LIVE_FAMILY_ROUTES = createFamilyRoutes({
  people: LIVE_PEOPLE_CORRECTION,
});

async function isWorking(
  owner: OwnerCorrection | undefined,
  scope: FamilyScope,
): Promise<boolean> {
  try {
    return (await owner?.works(scope)) === true;
  } catch {
    return false;
  }
}

export async function familyImportable(
  routes: FamilyRoutes,
  scope: FamilyScope,
  use: FamilyUse,
): Promise<FamilyAnswer> {
  const route = routes.get(use.family);

  if (route === undefined) {
    return { ok: false, ...use, code: "unpublished" };
  }

  if (route.path === "none") {
    return { ok: true };
  }

  const answers = await Promise.all(
    [...route.owners].flatMap(([name, owner]) =>
      use.records === undefined || use.records === name
        ? [isWorking(owner, scope)]
        : [],
    ),
  );

  return answers.length > 0 && answers.every(Boolean)
    ? { ok: true }
    : { ok: false, ...use, code: "not_working" };
}

export async function familiesWithoutWay(
  routes: FamilyRoutes,
  scope: FamilyScope,
  uses: readonly FamilyUse[],
): Promise<readonly string[]> {
  const answers = await Promise.all(
    uses.map(async (use) => await familyImportable(routes, scope, use)),
  );

  return answers.flatMap((answer) =>
    answer.ok ? [] : [answer.records ?? answer.family],
  );
}
