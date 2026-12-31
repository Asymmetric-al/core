import type { AccessSubject } from "./access-subject";
import type { SeenLink } from "./import-owners";
import { LIVE_PEOPLE_CORRECTION, STAY_CODES } from "./people-reversal";

export const RECORD_FAMILIES = [
  "people",
  "gift_batches",
  "website",
  "giving_history",
  "recurring_tail",
  "records",
  "created_fields",
  "retired_designations",
  "protections",
] as const;

export type RecordFamily = (typeof RECORD_FAMILIES)[number];

export const REVERSAL_BUCKETS = ["now", "owner", "stays"] as const;

export type ReversalBucket = (typeof REVERSAL_BUCKETS)[number];

export const FAMILY_REASONS = {
  people: {
    now: ["last_write", "unused", "untouched"],
    owner: [],
    stays: STAY_CODES,
  },
  gift_batches: { now: [], owner: ["batch"], stays: [] },
  website: {
    now: ["trash", "private_revision"],
    owner: ["owner_correction"],
    stays: ["edited", "referenced", "scheduled_or_candidate", "released"],
  },
  giving_history: { now: [], owner: ["history"], stays: [] },
  recurring_tail: { now: [], owner: ["recurring"], stays: [] },
  records: { now: [], owner: ["correction_run"], stays: [] },
  created_fields: { now: [], owner: ["created_by_switch"], stays: [] },
  retired_designations: { now: [], owner: [], stays: ["kept_for_history"] },
  protections: {
    now: [],
    owner: [],
    stays: ["never_removed", "evidence_kept"],
  },
} as const satisfies Readonly<
  Record<RecordFamily, Readonly<Record<ReversalBucket, readonly string[]>>>
>;

type FamilyReasons = (typeof FAMILY_REASONS)[RecordFamily];

export type ReversalReason = {
  [Bucket in ReversalBucket]: FamilyReasons[Bucket][number];
}[ReversalBucket];

export const REVERSAL_REASONS: ReadonlySet<ReversalReason> = new Set(
  RECORD_FAMILIES.flatMap((family) =>
    REVERSAL_BUCKETS.flatMap((bucket): readonly ReversalReason[] => [
      ...FAMILY_REASONS[family][bucket],
    ]),
  ),
);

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
  | "website"
  | "gift_batches"
  | "giving_history"
  | "recurring_tail"
  | "created_fields";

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
      readonly family: Exclude<RecordFamily, "records">;
      readonly records?: undefined;
    }
  | {
      readonly family: "records";
      readonly records?: RecordKind | undefined;
    };

export type FamilyAnswer =
  | { readonly ok: true }
  | (FamilyUse & {
      readonly ok: false;
      readonly code: "unpublished" | "not_working";
    });

const bucketsOf = (family: RecordFamily): readonly ReversalBucket[] =>
  REVERSAL_BUCKETS.filter(
    (bucket) => FAMILY_REASONS[family][bucket].length > 0,
  );

export function createFamilyRoutes(connected: CorrectionOwners): FamilyRoutes {
  const ownersNamed = (...names: readonly PageOwner[]) =>
    new Map(names.map((name) => [name, connected[name]]));

  const linkedTo = (...names: readonly PageOwner[]) =>
    ({ path: "link", owners: ownersNamed(...names) }) as const;

  const rows = {
    people: {
      path: "command",
      owners: new Map([["people", connected.people] as const]),
    },
    gift_batches: linkedTo("gift_batches"),
    website: {
      path: "plan",
      owners: ownersNamed("website"),
    },
    giving_history: linkedTo("giving_history"),
    recurring_tail: linkedTo("recurring_tail"),
    records: linkedTo("notes", "interactions", "files", "applications", "care"),
    created_fields: linkedTo("created_fields"),
    retired_designations: {
      path: "none",
      reason: "kept_for_history",
    },
    protections: { path: "none", reason: "never_removed" },
  } as const;

  return new Map(
    RECORD_FAMILIES.map((family) => [
      family,
      { ...rows[family], buckets: bucketsOf(family) },
    ]),
  );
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
